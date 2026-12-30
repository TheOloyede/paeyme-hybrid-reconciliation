import assert from "node:assert/strict";
import { test } from "node:test";
import { SolanaUsdcLookup } from "../src/index.ts";
import {
  FakeNode, MAINNET_GENESIS, MERCHANT, REFERENCE, fakeAddress, fakeSignature, quoteFor, solanaTransaction, type FakeTransfer,
} from "./helpers.ts";

const SIG = fakeSignature(1);
const paid = (signature = SIG, transfers: FakeTransfer[] = [{ amount: 12_903_226n }]) => solanaTransaction({ signature, transfers });
const lookup = (...nodes: FakeNode[]) => new SolanaUsdcLookup({ cluster: "devnet", nodes, merchant: MERCHANT });

test("a finalized transfer with the right details is confirmed", async () => {
  const node = new FakeNode("a");
  node.add(SIG, paid());
  const report = await lookup(node).find(quoteFor());
  assert.equal(report.payments.length, 1);
  assert.equal(report.payments[0]?.amountBaseUnits, 12_903_226n);
  assert.equal(report.payments[0]?.eventId, `solana:devnet:${SIG}:0:outer`);
  assert.deepEqual([report.inconclusive, report.rejected], [[], []]);
});

const rejections: [string, ReturnType<typeof solanaTransaction>][] = [
  ["failed_on_chain", solanaTransaction({ signature: SIG, transfers: [{ amount: 5n }], err: { InstructionError: [0, "x"] } })],
  ["wrong_token", paid(SIG, [{ amount: 5n, mint: fakeAddress(40) }])],
  ["wrong_destination", paid(SIG, [{ amount: 5n, destination: fakeAddress(41) }])],
  ["wrong_destination", paid(SIG, [{ amount: 5n, owner: fakeAddress(42) }])],
  ["wrong_reference", paid(SIG, [{ amount: 5n, references: [fakeAddress(43)] }])],
  ["ambiguous_reference", paid(SIG, [{ amount: 5n, references: [REFERENCE, fakeAddress(44)] }])],
  ["zero_amount", paid(SIG, [{ amount: 0n }])],
  ["balance_mismatch", solanaTransaction({ signature: SIG, transfers: [{ amount: 5n }], balanceError: -1n })],
  ["no_token_transfer", solanaTransaction({ signature: SIG, transfers: [] })],
];
for (const [index, [reason, transaction]] of rejections.entries()) {
  test(`a transaction is not a payment: ${reason} (case ${index + 1})`, async () => {
    const node = new FakeNode("a");
    node.add(SIG, transaction);
    const report = await lookup(node).find(quoteFor());
    assert.deepEqual(report.payments, []);
    assert.deepEqual(report.rejected, [{ signature: SIG, reason }]);
  });
}

test("two transfers in one transaction are two payments", async () => {
  const node = new FakeNode("a");
  node.add(SIG, paid(SIG, [{ amount: 7n }, { amount: 8n }]));
  const { payments } = await lookup(node).find(quoteFor());
  assert.deepEqual(payments.map((p) => p.amountBaseUnits), [7n, 8n]);
  assert.equal(new Set(payments.map((p) => p.eventId)).size, 2);
});

test("a transfer that is not finalized yet is inconclusive", async () => {
  const node = new FakeNode("a");
  node.add(SIG, null, "confirmed");
  const report = await lookup(node).find(quoteFor());
  assert.deepEqual(report.inconclusive, [{ key: SIG, reason: "awaiting_finality" }]);
  assert.deepEqual(report.payments, []);
});

test("a known signature that no node has is inconclusive, not failed", async () => {
  const report = await lookup(new FakeNode("a"), new FakeNode("b")).find(quoteFor(), [SIG]);
  assert.deepEqual(report.inconclusive, [{ key: SIG, reason: "transaction_not_available" }]);
  assert.deepEqual(report.rejected, []);
});

test("the second node answers when the first is down", async () => {
  const [a, b] = [new FakeNode("a"), new FakeNode("b")];
  a.down = true;
  b.add(SIG, paid());
  const report = await lookup(a, b).find(quoteFor());
  assert.equal(report.payments[0]?.evidence.node, "b");
});

test("the second node answers when the first has not indexed the payment", async () => {
  const [a, b] = [new FakeNode("a"), new FakeNode("b")];
  b.add(SIG, paid());
  assert.equal((await lookup(a, b).find(quoteFor())).payments.length, 1);
});

test("no usable node is inconclusive: all down, or on another network", async () => {
  const down = new FakeNode("a");
  down.down = true;
  const mainnet = new FakeNode("b");
  mainnet.genesis = MAINNET_GENESIS;
  mainnet.add(SIG, paid());
  const report = await lookup(down, mainnet).find(quoteFor());
  assert.deepEqual(report.inconclusive, [{ key: "lookup", reason: "nodes_unavailable" }]);
  assert.deepEqual(report.payments, []);
});

test("a lagging node is not believed when it says nothing is there", async () => {
  const [behind, broken] = [new FakeNode("behind"), new FakeNode("broken")];
  behind.slot = 1;
  broken.getSignaturesForAddress = () => Promise.reject(new Error("index offline"));
  const report = await lookup(behind, broken).find(quoteFor());
  assert.deepEqual(report.inconclusive, [{ key: "lookup", reason: "nodes_unavailable" }]);
});

test("a node that returns a different transaction is not believed", async () => {
  const node = new FakeNode("a");
  node.add(SIG, paid(fakeSignature(2)));
  const report = await lookup(node).find(quoteFor());
  assert.deepEqual(report.inconclusive, [{ key: SIG, reason: "unsupported_evidence" }]);
});

test("mainnet and unknown tokens cannot be configured", () => {
  const node = new FakeNode("a");
  assert.throws(() => new SolanaUsdcLookup({ cluster: "mainnet-beta" as never, nodes: [node], merchant: MERCHANT }));
  assert.throws(() => new SolanaUsdcLookup({ cluster: "devnet", nodes: [node], merchant: MERCHANT, usdcMint: fakeAddress(9) }));
});

test("text that is not a signature is refused", async () => {
  await assert.rejects(lookup(new FakeNode("a")).find(quoteFor(), ["hello"]));
});

test("money sent back out in the same transaction is not counted as received", async () => {
  const transaction = paid(SIG, [{ amount: 9n }, { amount: 4n }]);
  const [, out] = transaction.transaction.message.instructions;
  assert.ok(out);
  const [source, mint, destination, ...rest] = out.accounts as [number, number, number, ...number[]];
  out.accounts = [destination, mint, source, ...rest];
  // The merchant's balance now agrees with the instructions: 5 + 9 - 4.
  const after = transaction.meta.postTokenBalances[1];
  assert.ok(after);
  after.uiTokenAmount.amount = "10";
  const node = new FakeNode("a");
  node.add(SIG, transaction);
  const report = await lookup(node).find(quoteFor());
  assert.deepEqual([report.payments, report.rejected], [[], [{ signature: SIG, reason: "balance_mismatch" }]]);
});

test("a reference flooded with signatures is inconclusive, not empty", async () => {
  const node = new FakeNode("a");
  const list = node.getSignaturesForAddress.bind(node);
  let pages = 0;
  node.getSignaturesForAddress = async (address, options) => {
    pages += 1;
    await list(address, options);
    return Array.from({ length: options.limit }, () => ({ signature: SIG, err: null, confirmationStatus: "finalized" as const }));
  };
  const report = await lookup(node).find(quoteFor());
  assert.equal(pages, 3);
  assert.deepEqual(report.inconclusive[0], { key: "lookup", reason: "too_many_signatures" });
});
