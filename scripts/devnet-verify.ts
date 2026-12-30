/** Reads the test payments again from public Devnet nodes. Needs no key and sends nothing. */
import { SolanaUsdcLookup } from "../src/index.ts";
import { savedCases } from "./evidence.ts";
import { devnetNodes } from "./nodes.ts";

for (const { quote, merchant, signature, final } of savedCases()) {
  // Each node is asked alone, so one node's answer cannot hide another's.
  for (const node of devnetNodes) {
    const lookup = new SolanaUsdcLookup({ cluster: "devnet", nodes: [node], merchant });
    const { payments, inconclusive, rejected } = await lookup.find(quote);
    const payment = payments.find((item) => item.evidence.signature === signature);
    const other = [...inconclusive, ...rejected].map((item) => item.reason).join(", ") || "nothing seen";
    console.log(
      `${final.invoiceId} | ${node.label} | ${payment ? `confirmed ${payment.amountBaseUnits} base units, slot ${payment.evidence.slot}` : other}`,
    );
  }
}
