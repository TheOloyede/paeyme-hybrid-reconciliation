import { existsSync, readFileSync } from "node:fs";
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

/** Reads the saved runs, where bigints are saved as text. wallet-run.json exists once a wallet app has paid. */
export function savedCases(): EvidenceCase[] {
  return ["devnet-run.json", "wallet-run.json"]
    .map((name) => new URL(`../evidence/${name}`, import.meta.url))
    .filter((file) => existsSync(file))
    .flatMap((file) => JSON.parse(readFileSync(file, "utf8")).cases)
    .map((item: any) => ({
      ...item,
      quote: { ...item.quote, usdcBaseUnits: BigInt(item.quote.usdcBaseUnits), ngnKobo: BigInt(item.quote.ngnKobo) },
      bank: { ...item.bank, amountKobo: BigInt(item.bank.amountKobo) },
    }));
}
