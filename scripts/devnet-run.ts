/**
 * Makes the test payments behind docs/EVIDENCE.md and saves the public results.
 *
 * Solana Devnet only. The USDC has no value, the bank webhooks are synthetic,
 * and the exchange rate is made up. Each run spends about 14 test USDC.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { generateKeyPairSigner } from "@solana/kit";
import { getCreateAssociatedTokenIdempotentInstructionAsync } from "@solana-program/token";
import { HybridReconciler, type FxQuote } from "../src/index.ts";
import {
  customer, lookup, merchant, mint, pause, send, syntheticDeposit, to, usdcTransfer, waitUntilFinal,
} from "./devnet.ts";
import { devnetNodes } from "./nodes.ts";

interface Case { name: string; dueKobo: bigint; bankKobo: number; usdcBaseUnits: bigint; quoteKobo: bigint }

async function run({ name, dueKobo, bankKobo, usdcBaseUnits, quoteKobo }: Case) {
  const book = new HybridReconciler();
  const invoiceId = `TEST-${name}`;
  book.addInvoice({ invoiceId, amountDueKobo: dueKobo, virtualAccountRefs: [`synthetic-va-${name}`] });
  const reference = (await generateKeyPairSigner()).address;
  const now = Math.floor(Date.now() / 1000);
  const quote: FxQuote = {
    quoteId: `Q-${name}`, invoiceId, reference, usdcBaseUnits, ngnKobo: quoteKobo,
    source: "made-up test rate of NGN 1,550 per USDC", issuedAt: now - 60, expiresAt: now + 900,
  };
  book.recordQuote(quote);
  const steps: { step: string; status: string; receivedKobo: string; detail: string }[] = [];
  const note = (step: string, detail = "") => {
    const { status, receivedKobo } = book.view(invoiceId);
    steps.push({ step, status, receivedKobo: receivedKobo.toString(), detail });
    console.log(`${name}: ${step} -> ${status} ${detail}`);
  };

  note("invoice created");
  const deposit = syntheticDeposit(`synthetic-va-${name}`, bankKobo, `synthetic-session-${name}`);
  note("synthetic bank webhook", book.ingest(deposit).effects.map((e) => e.type).join(", "));
  note("same webhook again", book.ingest(deposit).outcome);

  const signature = await send([usdcTransfer(to, usdcBaseUnits, reference)]);

  let last = "";
  for (let tries = 0; tries < 45 && book.view(invoiceId).payments.length < 2; tries += 1) {
    const report = await lookup.find(quote, [signature]);
    const effects = book.applyLookup(report).flatMap((r) => r.effects.map((e) => e.type));
    const detail = [...report.inconclusive.map((i) => i.reason), ...report.rejected.map((r) => r.reason), ...effects].join(", ");
    if (detail !== last) note("Solana lookup", detail);
    last = detail;
    if (book.view(invoiceId).payments.length < 2) await pause(1500);
  }
  const replay = book.applyLookup(await lookup.find(quote, [signature]));
  note("same signature again", replay.map((r) => r.outcome).join(", "));

  const view = book.view(invoiceId);
  const payment = view.payments.find((p) => p.event.rail === "solana");
  if (payment?.event.rail !== "solana") throw new Error(`Not confirmed yet: ${signature}`);
  let transaction: unknown = null;
  for (const node of devnetNodes) transaction ??= await node.getFinalizedTransaction(signature).catch(() => null);
  return { quote, merchant: { owner: merchant.address, usdcTokenAccount: to }, bank: deposit, signature, steps, final: view, transaction };
}

console.log("Preparing the merchant's token account");
await waitUntilFinal(
  await send([await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: customer, owner: merchant.address, mint })]),
);
const cases = [
  await run({ name: "SPLIT", dueKobo: 5_000_000n, bankKobo: 3_000_000, usdcBaseUnits: 12_903_226n, quoteKobo: 2_000_000n }),
  await run({ name: "OVERPAID", dueKobo: 5_000_000n, bankKobo: 5_000_000, usdcBaseUnits: 1_000_000n, quoteKobo: 155_000n }),
];
mkdirSync("evidence", { recursive: true });
writeFileSync(
  "evidence/devnet-run.json",
  `${JSON.stringify(
    { note: "Internal test on Solana Devnet by the authors. Not customer activity. Bank side is synthetic.", ranAt: new Date().toISOString(), cases },
    (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
    2,
  )}\n`,
);
for (const { signature } of cases) console.log(`https://explorer.solana.com/tx/${signature}?cluster=devnet`);
