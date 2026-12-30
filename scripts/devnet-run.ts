/**
 * Makes the test payments behind docs/EVIDENCE.md and saves the public results.
 *
 * Solana Devnet only. The USDC has no value, the bank webhooks are synthetic,
 * and the exchange rate is made up. Each run spends about 14 test USDC.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import {
  AccountRole, address, appendTransactionMessageInstructions, createSolanaRpc, createTransactionMessage,
  generateKeyPairSigner, getBase64EncodedWireTransaction, getSignatureFromTransaction, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
  type Instruction,
} from "@solana/kit";
import {
  findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstructionAsync, getTransferCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
  DEVNET_USDC_MINT, HybridReconciler, SolanaUsdcLookup, readAnchorWebhook, signAnchorBody, type FxQuote,
} from "../src/index.ts";
import { testAccounts } from "./devnet-keys.ts";
import { devnetNodes } from "./nodes.ts";

const mint = address(DEVNET_USDC_MINT);
const rpc = createSolanaRpc("https://api.devnet.solana.com");
const { customer, merchant } = await testAccounts();
const [from] = await findAssociatedTokenPda({ owner: customer.address, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
const [to] = await findAssociatedTokenPda({ owner: merchant.address, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
const lookup = new SolanaUsdcLookup({
  cluster: "devnet",
  nodes: devnetNodes,
  merchant: { owner: merchant.address, usdcTokenAccount: to },
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function send(instructions: Instruction[]): Promise<string> {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(customer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();
  return getSignatureFromTransaction(signed);
}

async function waitUntilFinal(signature: string): Promise<void> {
  for (let tries = 0; tries < 40; tries += 1) {
    const { value } = await rpc.getSignatureStatuses([signature as never]).send();
    if (value[0]?.err) throw new Error(`Failed on chain: ${signature}`);
    if (value[0]?.confirmationStatus === "finalized") return;
    await pause(2000);
  }
  throw new Error(`Not final after 80 seconds: ${signature}`);
}

function syntheticDeposit(account: string, kobo: number, sessionId: string) {
  const secret = "synthetic-webhook-secret";
  const rawBody = JSON.stringify({
    data: { id: `synthetic-${sessionId}`, type: "payin.received" },
    included: [{
      id: `synthetic-payin-${sessionId}`,
      type: "PayIn",
      attributes: { amount: kobo, currency: "NGN", sessionId, status: "COMPLETED" },
      relationships: { reservedAccount: { data: { id: account, type: "ReservedAccount" } } },
    }],
  });
  const result = readAnchorWebhook({ rawBody, signature: signAnchorBody(rawBody, secret), secret });
  if (result.kind !== "payment") throw new Error(result.kind);
  return result.event;
}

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

  const transfer = getTransferCheckedInstruction({
    source: from, mint, destination: to, authority: customer, amount: usdcBaseUnits, decimals: 6,
  });
  const signature = await send([
    { ...transfer, accounts: [...transfer.accounts, { address: reference, role: AccountRole.READONLY }] } as Instruction,
  ]);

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
