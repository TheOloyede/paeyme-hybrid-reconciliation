import assert from "node:assert/strict";
import { test } from "node:test";
import { HybridReconciler, SolanaUsdcLookup, readAnchorWebhook, type PaymentEvent, type SolanaUsdcEvent } from "../src/index.ts";
import {
  FakeNode, MERCHANT, NOW, REFERENCE, bankWebhook, fakeAddress, fakeSignature, naira, quoteFor, solanaTransaction,
} from "./helpers.ts";

function setup() {
  const book = new HybridReconciler();
  book.addInvoice({ invoiceId: "INV-1", amountDueKobo: naira(50_000), virtualAccountRefs: ["VA-1"] });
  book.recordQuote(quoteFor());
  const node = new FakeNode("a");
  const lookup = new SolanaUsdcLookup({ cluster: "devnet", nodes: [node], merchant: MERCHANT });
  const check = async () => book.applyLookup(await lookup.find(quoteFor(), book.pendingSignatures("Q-1")));
  return { book, node, check };
}
function bank(changes: Parameters<typeof bankWebhook>[0] = {}): PaymentEvent {
  const result = readAnchorWebhook(bankWebhook(changes));
  assert.ok(result.kind === "payment");
  return result.event;
}
function usdc(amountBaseUnits: bigint, n = 1, changes: Partial<SolanaUsdcEvent> = {}): SolanaUsdcEvent {
  const signature = fakeSignature(n);
  return {
    schemaVersion: "0.1", eventId: `solana:devnet:${signature}:0:outer`, rail: "solana", asset: "USDC",
    amountBaseUnits, reference: REFERENCE, blockTime: NOW + 60,
    evidence: {
      cluster: "devnet", signature, slot: 1, instruction: "0:outer", mint: "m", destinationTokenAccount: "d", payer: "p", node: "a",
    },
    ...changes,
  };
}
const FULL_QUOTE = 12_903_226n;
const effectTypes = (result: { effects: readonly { type: string }[] }) => result.effects.map((e) => e.type);

test("NGN 50,000 invoice: NGN 30,000 by bank plus NGN 20,000 in USDC is paid exactly", async () => {
  const { book, node, check } = setup();
  assert.equal(book.view("INV-1").status, "unpaid");

  assert.deepEqual(effectTypes(book.ingest(bank())), ["merchant_credit"]);
  assert.equal(book.view("INV-1").status, "partial");
  assert.equal(book.view("INV-1").outstandingKobo, naira(20_000));

  const signature = fakeSignature(1);
  node.add(signature, solanaTransaction({ signature, transfers: [{ amount: FULL_QUOTE }] }));
  const [result] = await check();
  assert.ok(result);
  assert.deepEqual(effectTypes(result), ["merchant_credit", "invoice_settled"]);

  const view = book.view("INV-1");
  assert.equal(view.status, "paid");
  assert.equal(view.receivedKobo, naira(50_000));
  assert.deepEqual([view.outstandingKobo, view.excessKobo, view.review.length], [0n, 0n, 0]);
});

test("duplicate webhook: the same deposit counts once, even under a new webhook id", () => {
  const { book } = setup();
  book.ingest(bank());
  const before = book.snapshot();
  for (const webhookId of ["synthetic-event-1", "synthetic-event-2"]) {
    const again = book.ingest(bank({ webhookId }));
    assert.deepEqual([again.outcome, again.effects], ["duplicate", []]);
  }
  assert.equal(book.snapshot(), before);
});

test("replayed signature: the same transfer counts once, including after a restart", async () => {
  const { book, node, check } = setup();
  const signature = fakeSignature(1);
  node.add(signature, solanaTransaction({ signature, transfers: [{ amount: FULL_QUOTE }] }));
  await check();
  assert.deepEqual((await check()).map((r) => [r.outcome, r.effects.length]), [["duplicate", 0]]);

  const restarted = HybridReconciler.fromSnapshot(book.snapshot());
  assert.equal(restarted.ingest(usdc(FULL_QUOTE)).outcome, "duplicate");
  assert.deepEqual(restarted.view("INV-1"), book.view("INV-1"));
});

test("delayed bank webhook: arrives after the USDC payment and settles the invoice once", () => {
  const { book } = setup();
  assert.deepEqual(effectTypes(book.ingest(usdc(FULL_QUOTE))), ["merchant_credit"]);
  assert.equal(book.view("INV-1").status, "partial");
  const late = book.ingest(bank());
  assert.deepEqual(effectTypes(late), ["merchant_credit", "invoice_settled"]);
  assert.equal(book.view("INV-1").status, "paid");
  assert.deepEqual(effectTypes(book.ingest(bank())), []);
});

test("late blockchain discovery: block time decides the quote, not when we noticed", () => {
  const { book } = setup();
  // Found long after the quote expired, but paid inside its window.
  assert.equal(book.ingest(usdc(FULL_QUOTE, 1, { blockTime: NOW + 900 })).outcome, "credited");
});

test("inconclusive lookup stays pending, survives an empty answer, then confirms", async () => {
  const { book, node, check } = setup();
  book.ingest(bank());
  const signature = fakeSignature(1);

  node.down = true;
  await check();
  assert.equal(book.view("INV-1").status, "pending");
  assert.equal(book.view("INV-1").confirmedStatus, "partial");

  node.down = false;
  node.add(signature, null, "confirmed");
  await check();
  assert.deepEqual(book.view("INV-1").pending, [{ key: signature, quoteId: "Q-1", reason: "awaiting_finality" }]);

  node.signatures = []; // the node forgets it: still not a failure
  await check();
  assert.equal(book.view("INV-1").status, "pending");
  assert.equal(book.view("INV-1").pending[0]?.reason, "transaction_not_available");

  node.add(signature, solanaTransaction({ signature, transfers: [{ amount: FULL_QUOTE }] }));
  await check();
  assert.equal(book.view("INV-1").status, "paid");
  assert.deepEqual(book.view("INV-1").pending, []);
});

test("an older lookup that finishes late cannot reopen a counted payment", () => {
  const { book } = setup();
  book.ingest(usdc(FULL_QUOTE));
  const key = fakeSignature(1);
  book.applyLookup({ quoteId: "Q-1", payments: [], rejected: [], inconclusive: [{ key, reason: "awaiting_finality" }] });
  assert.deepEqual(book.view("INV-1").pending, []);
});

test("a finalized transaction that failed on chain clears pending without marking the invoice failed", () => {
  const { book } = setup();
  const key = fakeSignature(1);
  book.applyLookup({ quoteId: "Q-1", payments: [], rejected: [], inconclusive: [{ key, reason: "awaiting_finality" }] });
  assert.equal(book.view("INV-1").status, "pending");
  book.applyLookup({ quoteId: "Q-1", payments: [], inconclusive: [], rejected: [{ signature: key, reason: "failed_on_chain" }] });
  assert.equal(book.view("INV-1").status, "unpaid");
});

test("a dismissed signature is still counted if it turns up later", () => {
  const { book } = setup();
  const key = fakeSignature(1);
  book.applyLookup({
    quoteId: "Q-1", payments: [], rejected: [], inconclusive: [{ key, reason: "transaction_not_available" }],
  });
  assert.equal(book.dismissPending("Q-1", key), true);
  assert.equal(book.view("INV-1").status, "unpaid");
  assert.equal(book.ingest(usdc(FULL_QUOTE)).outcome, "credited");
});

test("overpayment across both rails: settles once, credits only the amount due, flags the excess", () => {
  const { book } = setup();
  book.ingest(bank({ kobo: 5_000_000 }));
  assert.equal(book.view("INV-1").status, "paid");

  // The customer also pays in USDC. The library cannot stop this; it must not settle again.
  const second = book.ingest(usdc(FULL_QUOTE));
  assert.deepEqual(effectTypes(second), ["review_required"]);
  const view = book.view("INV-1");
  assert.equal(view.status, "overpaid");
  assert.equal(view.excessKobo, naira(20_000));
  assert.deepEqual(view.review.map((r) => [r.reason, r.rail, r.excessKobo]), [["excess_payment", "solana", naira(20_000)]]);
  assert.equal(view.payments.reduce((sum, p) => sum + p.appliedKobo, 0n), naira(50_000));
});

test("a payment that crosses the amount due is split into applied and excess", () => {
  const { book } = setup();
  book.ingest(usdc(FULL_QUOTE));
  const result = book.ingest(bank({ kobo: 4_000_000 }));
  assert.deepEqual(effectTypes(result), ["merchant_credit", "invoice_settled", "review_required"]);
  assert.equal(book.view("INV-1").excessKobo, naira(10_000));
});

test("splitting a quote into parts loses no kobo", () => {
  const { book } = setup();
  book.ingest(bank());
  book.ingest(usdc(4_301_075n, 1));
  book.ingest(usdc(4_301_075n, 2));
  book.ingest(usdc(FULL_QUOTE - 2n * 4_301_075n, 3));
  assert.equal(book.view("INV-1").status, "paid");
  assert.equal(book.view("INV-1").receivedKobo, naira(50_000));
});

test("arrival order never changes the totals or the number of settlements", () => {
  const events = [bank(), bank({ sessionId: "2", kobo: 700_001 }), usdc(1_234_567n, 1), usdc(7_654_321n, 2), usdc(5_000_000n, 3)];
  // A fixed generator, so every run tests the same 300 orders.
  let seed = 7;
  const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  const outcomes = new Set<string>();
  for (let run = 0; run < 300; run += 1) {
    const { book } = setup();
    const order = [...events, ...events].map((e) => [random(), e] as const).sort((a, b) => a[0] - b[0]);
    const effects = order.flatMap(([, event]) => book.ingest(event).effects);
    const view = book.view("INV-1");
    const credited = effects.reduce((sum, e) => sum + (e.type === "merchant_credit" ? e.appliedKobo : 0n), 0n);
    assert.equal(new Set(effects.map((e) => e.effectId)).size, effects.length);
    outcomes.add([
      view.status, view.receivedKobo, view.excessKobo, credited, effects.filter((e) => e.type === "invoice_settled").length,
    ].join());
  }
  assert.equal(outcomes.size, 1);
  assert.match([...outcomes][0] ?? "", /^overpaid,\d+,\d+,5000000,1$/);
});

test("a USDC payment outside the quote window is held, not counted at an old rate", () => {
  const { book } = setup();
  for (const [n, blockTime] of [[1, NOW + 901], [2, NOW - 1]] as const) {
    assert.equal(book.ingest(usdc(FULL_QUOTE, n, { blockTime })).outcome, "held");
  }
  assert.equal(book.ingest(usdc(FULL_QUOTE, 3, { blockTime: null })).outcome, "held");
  const view = book.view("INV-1");
  assert.equal(view.receivedKobo, 0n);
  assert.deepEqual(view.review.map((r) => r.reason), ["outside_quote_window", "outside_quote_window", "missing_block_time"]);
});

test("the same event id with a different amount is held as a conflict", () => {
  const { book } = setup();
  book.ingest(bank());
  assert.equal(book.ingest(bank({ kobo: 9_999_999 })).outcome, "held");
  assert.equal(book.view("INV-1").receivedKobo, naira(30_000));
  assert.equal(book.view("INV-1").review[0]?.reason, "conflicting_event");
});

test("a deposit for an unknown account is held, then counted once its invoice exists", () => {
  const { book } = setup();
  const stray = bank({ account: "VA-2" });
  const event = { ...stray, virtualAccountRefs: ["VA-2"] } as PaymentEvent;
  assert.equal(book.ingest(event).outcome, "held");
  assert.equal(book.reviewQueue()[0]?.reason, "no_matching_invoice");
  book.addInvoice({ invoiceId: "INV-2", amountDueKobo: naira(30_000), virtualAccountRefs: ["VA-2"] });
  assert.equal(book.ingest(event).outcome, "credited");
  assert.deepEqual(book.reviewQueue(), []);
});

test("invoices and quotes cannot be changed or share accounts and references", () => {
  const { book } = setup();
  book.recordQuote(quoteFor()); // repeating the same quote is harmless
  assert.throws(() => book.recordQuote(quoteFor({ ngnKobo: 1n })), /different details/);
  assert.throws(() => book.recordQuote(quoteFor({ quoteId: "Q-2" })), /own reference/);
  assert.throws(() => book.recordQuote(quoteFor({ quoteId: "Q-3", reference: fakeAddress(3), invoiceId: "NOPE" })), /Unknown/);
  assert.throws(() => book.addInvoice({ invoiceId: "INV-1", amountDueKobo: 1n, virtualAccountRefs: ["VA-1"] }), /different/);
  assert.throws(() => book.addInvoice({ invoiceId: "INV-9", amountDueKobo: 1n, virtualAccountRefs: ["VA-1"] }), /already belongs/);
});

test("a deposit whose identifiers point at two invoices is held, not guessed", () => {
  const { book } = setup();
  book.addInvoice({ invoiceId: "INV-2", amountDueKobo: naira(1), virtualAccountRefs: ["synthetic-va-ref"] });
  assert.equal(book.ingest(bank()).outcome, "held");
  assert.equal(book.view("INV-1").receivedKobo, 0n);
  assert.equal(book.view("INV-2").receivedKobo, 0n);
});
