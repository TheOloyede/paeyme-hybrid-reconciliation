# Paeyme: Open-Source Hybrid Payment Reconciliation for Nigerian Bank Transfers and Solana Stablecoins

A TypeScript library that keeps one balance for an invoice paid partly by Nigerian bank transfer and partly in USDC on Solana.

**Proof of concept. Test networks only, not independently audited.** Don't use it with real money.

## Why

A Nigerian business can be paid into a virtual bank account or in USDC. The bank reports with webhooks, which can be late or repeated. Solana has to be asked, and a node can be behind or offline. Tools exist for each side, but we found none that adds both up on one invoice ([comparison](docs/COMPARISON.md)).

## What it does and does not do

**It cannot stop a customer from paying twice across the two networks.** It makes sure that:

- each payment counts once, however often it is reported
- an invoice settles once, and the merchant is credited no more than the amount due
- anything above the amount due is flagged for the merchant to review

It never holds funds, converts currency or sends payouts. It has no private keys and only reads from Solana. Exchange rates come from you, as recorded quotes.

## Status

| Feature | Implemented | Tested |
|---|---|---|
| One payment event format for both rails | Yes | Yes |
| Bank webhooks, in the format of [Anchor's public docs](https://docs.getanchor.co/docs/receiving-payment-to-reserved-account) | Yes | Synthetic webhooks only, not a live bank |
| Solana Devnet USDC lookup across several nodes | Yes | Yes: simulated nodes, plus three Devnet test payments of our own, one from the Phantom browser extension ([evidence](docs/EVIDENCE.md)) |
| Unpaid, partial, paid, overpaid and pending states | Yes | Yes. Pending was tested with simulated nodes only |
| Late webhooks and late blockchain discovery | Yes | Yes |
| Duplicate webhooks and replayed signatures | Yes | Yes |
| Partial payments across both rails | Yes | Yes |
| Whole-number accounting with recorded FX quotes | Yes | Yes |
| Safe use by several servers at once | Planned | No |
| Receipts, exception reports, dashboard demo | Planned | No |

Planned work is in [docs/PHASE-2.md](docs/PHASE-2.md). Also untested: load, wallets other than the Phantom extension, and any use by real customers. Paying by phone scan did not work when we tried it.

## Run the tests

You need Node 22.19 or later. The tests need no network, wallet or account.

```sh
npm ci
npm run check
```

To check our Devnet test payments, [open the check page](https://theoloyede.github.io/paeyme-hybrid-reconciliation/check/) in a browser, or run `npm run devnet:verify`. The page's source is in [site](site/check.ts); `npm run build:check` rebuilds it.

## Use

```ts
import { HttpSolanaNode, HybridReconciler, SolanaUsdcLookup, readAnchorWebhook } from "paeyme-hybrid-reconciliation";

const book = new HybridReconciler();
book.addInvoice({ invoiceId: "INV-1", amountDueKobo: 5_000_000n, virtualAccountRefs: ["your-virtual-account-id"] });
book.recordQuote(quote); // your agreed USDC price, with its own Solana Pay reference

// When a bank webhook arrives
const webhook = readAnchorWebhook({ rawBody, signature, secret });
if (webhook.kind === "payment") book.ingest(webhook.event);

// When you check Solana
const lookup = new SolanaUsdcLookup({ cluster: "devnet", nodes: [nodeA, nodeB], merchant });
book.applyLookup(await lookup.find(quote, book.pendingSignatures(quote.quoteId)));

book.view("INV-1").status; // "unpaid" | "partial" | "paid" | "overpaid" | "pending"
```

The package is not on npm. The full interface is in [docs/API.md](docs/API.md), and a one-page summary is in [docs/REPORT.md](docs/REPORT.md).

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Anchor, PayOps, Circle and Solana are not affiliated with this project and have not endorsed it.
