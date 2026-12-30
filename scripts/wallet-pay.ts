/**
 * A page on this computer for paying a test invoice from a real wallet app.
 *
 * Solana Devnet only. The bank part is synthetic and the rate is made up. The
 * page never asks for a key. The wallet pays by scanning a Solana Pay code, or its
 * browser extension signs a payment made here. Either way the chain is what counts.
 * A payment from our own script accounts is not saved as a wallet payment.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  AccountRole, address, appendTransactionMessageInstructions, compileTransaction, createNoopSigner,
  createTransactionMessage, generateKeyPairSigner, getBase64EncodedWireTransaction, getTransactionDecoder,
  getSignatureFromTransaction, lamports, pipe, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, type Address, type Base64EncodedWireTransaction, type Instruction,
} from "@solana/kit";
import { getCreateAssociatedTokenIdempotentInstructionAsync, getTransferCheckedInstruction } from "@solana-program/token";
import { getTransferSolInstruction } from "@solana-program/system";
import qrcode from "qrcode-generator";
import { HybridReconciler, type FxQuote } from "../src/index.ts";
import {
  customer, lookup, merchant, mint, pause, rpc, send, syntheticDeposit, to, usdcAccountOf, usdcTransfer, waitUntilFinal,
} from "./devnet.ts";
import { devnetNodes } from "./nodes.ts";

const PORT = 4173;
const ORIGIN = `http://localhost:${PORT}`;
const INVOICE = "TEST-WALLET";
const DUE_KOBO = 500_000n;
const BANK_KOBO = 345_000;
const USDC = 1_000_000n;
const USDC_KOBO = 155_000n;
const OUTPUT = "evidence/wallet-run.json";
/** The open quote, so a restart keeps the same code. Holds nothing secret. */
const STATE = join(homedir(), ".paeyme", "wallet-test-quote.json");

const toJson = (value: unknown, indent?: number) =>
  JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? item.toString() : item), indent);

if (existsSync(OUTPUT)) {
  console.log(`${OUTPUT} already holds a wallet payment. Move it away to run the test again.`);
  process.exit(1);
}

async function openQuote(): Promise<FxQuote> {
  const now = Math.floor(Date.now() / 1000);
  if (existsSync(STATE)) {
    const saved = JSON.parse(readFileSync(STATE, "utf8"));
    if (saved.expiresAt > now + 600) return { ...saved, usdcBaseUnits: BigInt(saved.usdcBaseUnits), ngnKobo: BigInt(saved.ngnKobo) };
  }
  const quote: FxQuote = {
    quoteId: "Q-WALLET", invoiceId: INVOICE, reference: (await generateKeyPairSigner()).address,
    usdcBaseUnits: USDC, ngnKobo: USDC_KOBO, source: "made-up test rate of NGN 1,550 per USDC",
    issuedAt: now - 60, expiresAt: now + 24 * 3600,
  };
  writeFileSync(STATE, toJson(quote));
  return quote;
}

const quote = await openQuote();
const deposit = syntheticDeposit("synthetic-va-WALLET", BANK_KOBO, "synthetic-session-WALLET");
const book = new HybridReconciler();
book.addInvoice({ invoiceId: INVOICE, amountDueKobo: DUE_KOBO, virtualAccountRefs: ["synthetic-va-WALLET"] });
book.recordQuote(quote);
const steps = [{ step: "invoice created", status: String(book.view(INVOICE).status), detail: "" }];
const note = (step: string, detail: string) => {
  const last = steps.at(-1);
  const { status } = book.view(INVOICE);
  if (last?.step === step && last.detail === detail && last.status === status) return;
  steps.push({ step, status, detail });
  console.log(`${step} -> ${status} ${detail}`);
};
note("synthetic bank webhook", book.ingest(deposit).effects.map((e) => e.type).join(", "));

const payUrl = `solana:${merchant.address}?${new URLSearchParams({
  amount: "1", "spl-token": mint, reference: quote.reference, label: "Paeyme test", message: "Devnet test invoice",
}).toString().replaceAll("+", "%20")}`;
const qr = qrcode(0, "M");
qr.addData(payUrl);
qr.make();

let saved = false;
/** Signature to the name the browser extension gave itself. */
const extensions = new Map<string, string>();
let outcome = "";
async function check(): Promise<void> {
  const report = await lookup.find(quote, book.pendingSignatures(quote.quoteId));
  const results = book.applyLookup(report);
  const found = [
    ...report.inconclusive.map((i) => i.reason), ...report.rejected.map((r) => r.reason),
    ...results.flatMap((r) => (r.outcome === "duplicate" ? ["duplicate"] : r.effects.map((e) => e.type))),
  ];
  if (found.length > 0) note("Solana lookup", found.join(", "));
  const view = book.view(INVOICE);
  const payment = view.payments.find((p) => p.event.rail === "solana")?.event;
  if (saved || payment?.rail !== "solana" || view.confirmedStatus !== "paid") return;

  const { payer, signature } = payment.evidence;
  if (payer === customer.address || payer === merchant.address) {
    outcome = "Paid from our own script account, so this was not saved as a wallet payment.";
    return;
  }
  const replay = book.applyLookup(await lookup.find(quote, [signature]));
  if (replay.length === 0) return;
  note("same signature again", replay.map((r) => r.outcome).join(", "));
  let transaction: unknown = null;
  for (const node of devnetNodes) transaction ??= await node.getFinalizedTransaction(signature).catch(() => null);
  if (transaction === null) return;
  mkdirSync("evidence", { recursive: true });
  writeFileSync(OUTPUT, `${toJson({
    note: "Internal test on Solana Devnet by the authors, paid from a wallet app. Not customer activity. Bank side is synthetic.",
    // The chain does not record which app signed. An extension names itself; after a scan the tester fills this in.
    walletApp: extensions.get(signature) ?? null,
    paidBy: extensions.has(signature) ? "browser extension" : "scanned Solana Pay code",
    ranAt: new Date().toISOString(),
    cases: [{
      quote, merchant: { owner: merchant.address, usdcTokenAccount: to }, bank: deposit, signature, steps, final: view, transaction,
    }],
  }, 2)}\n`);
  saved = true;
  outcome = `Saved. Transaction ${signature}`;
}

/** Gives a tester's wallet 1 test USDC and a little test SOL for fees, unless it already has enough. */
async function fund(owner: Address): Promise<string> {
  const account = await usdcAccountOf(owner);
  const usdc = await rpc.getTokenAccountBalance(account).send().then((r) => BigInt(r.value.amount), () => 0n);
  const sol = (await rpc.getBalance(owner).send()).value;
  if (usdc >= USDC && sol >= 1_000_000n) return "This wallet already has enough test money.";
  const signature = await send([
    getTransferSolInstruction({ source: customer, destination: owner, amount: lamports(10_000_000n) }),
    await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: customer, owner, mint }),
    usdcTransfer(account, USDC),
  ]);
  await waitUntilFinal(signature);
  return "Sent 1 test USDC and 0.01 test SOL.";
}

/** The same payment the code asks for, unsigned, for a browser extension to sign. */
async function unsignedPayment(payer: Address): Promise<string> {
  const transfer = getTransferCheckedInstruction({
    source: await usdcAccountOf(payer), mint, destination: to, authority: createNoopSigner(payer), amount: USDC, decimals: 6,
  });
  const accounts = [...transfer.accounts, { address: address(quote.reference), role: AccountRole.READONLY }];
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions([{ ...transfer, accounts } as Instruction], m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message) as Parameters<typeof getBase64EncodedWireTransaction>[0]);
}

/** Sends what the extension signed, to Devnet and nowhere else. */
async function submit(signed: string, wallet: string): Promise<string> {
  const signature = getSignatureFromTransaction(getTransactionDecoder().decode(Buffer.from(signed, "base64")));
  await rpc.sendTransaction(signed as Base64EncodedWireTransaction, { encoding: "base64" }).send();
  extensions.set(signature, wallet.slice(0, 40));
  return signature;
}

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Paeyme wallet test</title><style>
body{font:16px/1.5 system-ui;max-width:560px;margin:32px auto;padding:0 16px;color:#1a1a1a;background:#fff}
input{font:inherit;width:100%;box-sizing:border-box;padding:10px;margin:6px 0}button{font:inherit;padding:10px 18px}
svg{width:280px;height:280px;display:block}#status{font-size:22px;font-weight:600}code{overflow-wrap:anywhere;font-size:12px}
</style><h1>Pay a test invoice from your wallet</h1>
<p><b>Solana Devnet only. Never send real money.</b> Test invoice NGN 5,000: NGN 3,450 came from a simulated bank deposit, and 1 test USDC is left to pay (made-up rate).</p>
<h2>1. Switch your wallet to Devnet</h2><p>Look for "Testnet mode" or "Network" in the wallet's settings.</p>
<h2>2. Get test money</h2><form id="f"><label for="a">Your wallet's Solana address (never your secret phrase)</label>
<input id="a" autocomplete="off" required><button>Send me test money</button></form><p id="m" role="status"></p>
<h2>3. Scan this in the wallet app</h2>${qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true })}<p><code>${payUrl.replaceAll("&", "&amp;")}</code></p>
<h2>Or pay with a browser extension</h2><p>Open this page in the browser that has your wallet extension.</p>
<div id="w">No wallet extension found in this browser.</div><p id="n" role="status"></p>
<h2>4. Result</h2><p id="status" role="status">Loading</p><ol id="steps"></ol><p id="outcome"></p>
<script>
const $=(i)=>document.getElementById(i);
$("f").onsubmit=async(e)=>{e.preventDefault();$("m").textContent="Sending, about 20 seconds";
try{const r=await fetch("/fund",{method:"POST",body:$("a").value.trim()});$("m").textContent=await r.text()}catch{$("m").textContent="No answer. Try again."}};
const post=async(path,body)=>{const r=await fetch(path,{method:"POST",body:JSON.stringify(body)});const t=await r.text();if(!r.ok)throw new Error(t);return t};
const wallets=new Set();
function register(...list){for(const w of list){if(wallets.has(w)||!w.features["solana:signTransaction"])continue;
if(!wallets.size)$("w").replaceChildren();wallets.add(w);const b=document.createElement("button");b.textContent="Pay 1 test USDC with "+w.name;b.onclick=()=>pay(w);$("w").append(b)}}
addEventListener("wallet-standard:register-wallet",(e)=>e.detail({register}));
dispatchEvent(new CustomEvent("wallet-standard:app-ready",{detail:{register}}));
async function pay(w){try{$("n").textContent="Approve the connection in "+w.name;
const {accounts}=await w.features["standard:connect"].connect();const account=accounts[0];
$("n").textContent="Getting test money if this wallet needs it";const f=await fetch("/fund",{method:"POST",body:account.address});if(!f.ok)throw new Error(await f.text());
const bytes=Uint8Array.from(atob(await post("/build",{payer:account.address})),(c)=>c.charCodeAt(0));
$("n").textContent="Approve the payment in "+w.name+". It is for Devnet.";
const [out]=await w.features["solana:signTransaction"].signTransaction({account,transaction:bytes,chain:"solana:devnet"});
await post("/submit",{signed:btoa(String.fromCharCode(...out.signedTransaction)),wallet:w.name});
$("n").textContent="Sent to Devnet. Waiting for it to be final."}catch(e){$("n").textContent="Not paid: "+(e&&e.message||e)}}
async function tick(){try{const s=await(await fetch("/status")).json();$("status").textContent="Invoice: "+s.status;
$("steps").replaceChildren(...s.steps.map((x)=>{const l=document.createElement("li");l.textContent=x.step+": "+x.status+(x.detail?" ("+x.detail+")":"");return l}));
$("outcome").textContent=s.outcome}catch{$("status").textContent="The test page has stopped running"}setTimeout(tick,2000)}tick();
</script></html>`;

let funding = false;
createServer(async (request, response) => {
  const reply = (code: number, body: string, type = "text/plain") =>
    void response.writeHead(code, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }).end(body);
  // Only this page may use the server, not other sites open in the same browser.
  if (request.headers.host !== `localhost:${PORT}`) return reply(403, "Open the page at localhost");
  if (request.method === "GET" && request.url === "/") return reply(200, page, "text/html");
  if (request.method === "GET" && request.url === "/status") {
    return reply(200, toJson({ status: book.view(INVOICE).status, steps, outcome }), "application/json");
  }
  const path = request.url ?? "";
  if (request.method !== "POST" || !["/fund", "/build", "/submit"].includes(path)) return reply(404, "Not found");
  if (request.headers.origin !== ORIGIN) return reply(403, "Not allowed");
  let body = "";
  for await (const chunk of request) if ((body += chunk).length > 4000) return reply(400, "Too long");
  if (path === "/submit" || path === "/build") {
    try {
      const { payer, signed, wallet } = JSON.parse(body);
      return reply(200, path === "/build" ? await unsignedPayment(address(payer)) : await submit(signed, String(wallet)));
    } catch (error) {
      console.error(error);
      return reply(502, error instanceof Error ? error.message : "Failed");
    }
  }
  if (funding) return reply(429, "Already sending. Wait a moment.");
  let owner: Address;
  try {
    owner = address(body);
  } catch {
    return reply(400, "That is not a Solana address.");
  }
  funding = true;
  try {
    reply(200, await fund(owner));
  } catch (error) {
    console.error(error);
    reply(502, "Could not confirm it. Check the wallet before trying again.");
  } finally {
    funding = false;
  }
}).listen(PORT, "localhost", () => console.log(`Open ${ORIGIN}`));

while (!saved) {
  await check().catch((error: unknown) => console.error("check failed:", error instanceof Error ? error.message : error));
  await pause(4000);
}
