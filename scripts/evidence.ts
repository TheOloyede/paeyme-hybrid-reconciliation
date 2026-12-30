import { readFileSync } from "node:fs";
import type { BankDepositEvent, FxQuote, MerchantAccount } from "../src/index.ts";

export interface EvidenceCase {
  quote: FxQuote;
  merchant: MerchantAccount;
  bank: BankDepositEvent;
  signature: string;
  final: { invoiceId: string; status: string; amountDueKobo: string; receivedKobo: string; excessKobo: string };
  /** The raw answer from a Devnet node. */
  transaction: unknown;
}

/** Reads evidence/devnet-run.json, where bigints are saved as text. */
export function savedCases(): EvidenceCase[] {
  const file = new URL("../evidence/devnet-run.json", import.meta.url);
  return JSON.parse(readFileSync(file, "utf8")).cases.map((item: any) => ({
    ...item,
    quote: { ...item.quote, usdcBaseUnits: BigInt(item.quote.usdcBaseUnits), ngnKobo: BigInt(item.quote.ngnKobo) },
    bank: { ...item.bank, amountKobo: BigInt(item.bank.amountKobo) },
  }));
}
