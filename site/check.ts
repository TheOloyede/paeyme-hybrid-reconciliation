/// <reference lib="dom" />
/**
 * The check page. It runs the library itself in the browser: SolanaUsdcLookup
 * reads each payment from Devnet and HybridReconciler rebuilds the invoice.
 * The build adds the saved quotes and simulated bank deposits as SAVED_CASES.
 */
import { HybridReconciler } from "../src/reconciler.ts";
import { SolanaUsdcLookup } from "../src/solana/lookup.ts";
import { HttpSolanaNode } from "../src/solana/rpc.ts";
import type { InvoiceView, SolanaUsdcEvent } from "../src/types.ts";
import type { EvidenceCase } from "../scripts/evidence.ts";

declare const SAVED_CASES: string;
type Case = Omit<EvidenceCase, "transaction">;

const cases = JSON.parse(SAVED_CASES, (key, value) =>
  ["usdcBaseUnits", "ngnKobo", "amountKobo"].includes(key) ? BigInt(value) : value,
) as Case[];
const nodes = [
  new HttpSolanaNode({ label: "Solana public node", url: "https://api.devnet.solana.com" }),
  new HttpSolanaNode({ label: "Triton public node", url: "https://devnet.rpcpool.com" }),
];
/** Kept between checks, so a node is asked which network it is on only once. */
const lookups = new Map<string, SolanaUsdcLookup>();
function lookupFor(node: HttpSolanaNode, merchant: Case["merchant"]): SolanaUsdcLookup {
  const key = `${node.label} ${merchant.usdcTokenAccount}`;
  const lookup = lookups.get(key) ?? new SolanaUsdcLookup({ cluster: "devnet", nodes: [node], merchant });
  lookups.set(key, lookup);
  return lookup;
}
/** Public nodes refuse people who ask too fast, so a node that gives no answer is asked again after these waits. */
const RETRY_AFTER_MS = [3000, 7000];

const about: Record<string, [title: string, text: string]> = {
  "TEST-WALLET": ["Paid from a Phantom wallet", "One of us approved this USDC payment in the Phantom browser extension. It completed an invoice that was part-paid by a simulated bank deposit."],
  "TEST-SPLIT": ["One invoice, two kinds of payment", "Our script sent the USDC. Together with the bank deposit it pays the invoice exactly."],
  "TEST-OVERPAID": ["Paid twice, settled once", "The bank deposit had already paid this invoice in full. The extra USDC is flagged for the business to review."],
};
const statusText: Record<InvoiceView["status"], string> = {
  unpaid: "Unpaid", partial: "Part-paid", pending: "Waiting for Solana", paid: "Paid, settled once", overpaid: "Overpaid, settled once",
};

const naira = (kobo: bigint) => `NGN ${(Number(kobo) / 100).toLocaleString("en-GB")}`;
const usdc = (units: bigint) => `${(Number(units) / 1e6).toLocaleString("en-GB", { maximumFractionDigits: 6 })} USDC`;
function add<K extends keyof HTMLElementTagNameMap>(parent: Element, tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  parent.append(element);
  return element;
}

function draw(item: Case) {
  const [title, text] = about[item.final.invoiceId] ?? [item.final.invoiceId, ""];
  const section = add(document.querySelector("#cases")!, "section", "case");
  add(section, "h2", "", title);
  add(section, "p", "", text);
  const bar = add(section, "div", "bar");
  bar.setAttribute("aria-hidden", "true");
  const parts = { bank: add(bar, "span", "bank"), usdc: add(bar, "span", "usdc"), excess: add(bar, "span", "excess") };
  const amounts = add(section, "div", "amounts");
  const state = add(amounts, "span", "state");
  const total = add(amounts, "span");
  const table = add(section, "table", "nodes");
  const rows = nodes.map((node) => {
    const row = add(table, "tr");
    add(row, "th", "", node.label).scope = "row";
    return add(row, "td");
  });
  const link = add(section, "a", "", "See the transaction on Solana Explorer");
  link.href = `https://explorer.solana.com/tx/${item.signature}?cluster=devnet`;

  const show = (view: InvoiceView) => {
    const bank = view.payments.filter((p) => p.event.rail === "ng_bank").reduce((sum, p) => sum + p.appliedKobo, 0n);
    const applied = view.receivedKobo - view.excessKobo;
    const scale = Number(view.amountDueKobo + view.excessKobo);
    parts.bank.style.width = `${(Number(bank) / scale) * 100}%`;
    parts.usdc.style.width = `${(Number(applied - bank) / scale) * 100}%`;
    parts.excess.style.width = `${(Number(view.excessKobo) / scale) * 100}%`;
    state.textContent = statusText[view.status];
    total.textContent = `${naira(applied)} of ${naira(view.amountDueKobo)}${view.excessKobo > 0n ? `, plus ${naira(view.excessKobo)} extra` : ""}`;
  };

  /** Checks one payment and says how many nodes confirmed it. */
  return async function check(): Promise<number> {
    const book = new HybridReconciler();
    const { invoiceId, amountDueKobo } = item.final;
    book.addInvoice({ invoiceId, amountDueKobo: BigInt(amountDueKobo), virtualAccountRefs: item.bank.virtualAccountRefs });
    book.recordQuote(item.quote);
    book.ingest(item.bank);
    show(book.view(invoiceId));
    state.textContent = "Checking Solana";
    // Each node is asked alone, so one node's answer cannot hide another's.
    const confirmed = await Promise.all(nodes.map(async (node, index) => {
      const cell = rows[index]!;
      cell.className = "";
      cell.textContent = "Asking";
      const ask = () => lookupFor(node, item.merchant).find(item.quote, [item.signature]);
      let report = await ask();
      for (const wait of RETRY_AFTER_MS) {
        if (report.payments.length > 0 || report.rejected.length > 0) break;
        cell.textContent = "Busy. Asking again";
        await new Promise((resolve) => setTimeout(resolve, wait));
        report = await ask();
      }
      book.applyLookup(report);
      const payment = report.payments.find((p) => p.evidence.signature === item.signature);
      cell.className = payment ? "yes" : "unknown";
      const wrong = report.rejected.some((r) => r.signature === item.signature);
      cell.textContent = payment ? confirmedText(payment)
        : wrong ? "This node's answer does not match the payment" : "No clear answer. Try again in a minute.";
      return payment !== undefined;
    }));
    const view = book.view(invoiceId);
    show(view);
    if (!view.payments.some((p) => p.event.rail === "solana")) state.textContent = "USDC not confirmed yet";
    return confirmed.filter(Boolean).length;
  };
}

function confirmedText({ amountBaseUnits, blockTime }: SolanaUsdcEvent): string {
  const when = blockTime === null ? "" : `, ${new Date(blockTime * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
  return `Confirmed ${usdc(amountBaseUnits)}${when}`;
}

const order = Object.keys(about);
const checks = [...cases].sort((a, b) => order.indexOf(a.final.invoiceId) - order.indexOf(b.final.invoiceId)).map(draw);
const summary = document.querySelector<HTMLElement>("#summary")!;
const again = document.querySelector<HTMLButtonElement>("#again")!;

async function run(): Promise<void> {
  again.disabled = true;
  summary.textContent = "Checking Solana Devnet";
  const confirmedBy: number[] = [];
  // One payment at a time: public nodes refuse fast requests.
  for (const check of checks) confirmedBy.push(await check());
  summary.textContent = confirmedBy.every((count) => count === nodes.length)
    ? `All ${checks.length} payments confirmed by both nodes`
    : `${confirmedBy.filter((count) => count > 0).length} of ${checks.length} payments confirmed. Not every node could confirm them all.`;
  again.disabled = false;
}
again.onclick = () => void run();
void run();
