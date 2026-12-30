import assert from "node:assert/strict";
import { test } from "node:test";
import { DEVNET_USDC_MINT, HybridReconciler, verifyTransaction } from "../src/index.ts";
import { savedCases } from "../scripts/evidence.ts";

for (const { quote, merchant, bank, signature, final, transaction } of savedCases()) {
  test(`saved Devnet transaction gives the same result again: ${final.invoiceId} is ${final.status}`, () => {
    const verdict = verifyTransaction({
      transaction, signature, node: "saved copy", cluster: "devnet", usdcMint: DEVNET_USDC_MINT, merchant, quote,
    });
    assert.ok(verdict.kind === "payments");
    assert.deepEqual(verdict.payments.map((p) => p.amountBaseUnits), [quote.usdcBaseUnits]);

    const book = new HybridReconciler();
    book.addInvoice({
      invoiceId: final.invoiceId, amountDueKobo: BigInt(final.amountDueKobo), virtualAccountRefs: bank.virtualAccountRefs,
    });
    book.recordQuote(quote);
    book.ingest(bank);
    for (const payment of [...verdict.payments, ...verdict.payments]) book.ingest(payment);
    const view = book.view(final.invoiceId);
    assert.deepEqual(
      [view.status, String(view.receivedKobo), String(view.excessKobo)],
      [final.status, final.receivedKobo, final.excessKobo],
    );
  });
}
