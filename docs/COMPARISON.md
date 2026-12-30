# Comparison with existing work

Checked at source on 30 December 2026. "We add" means the piece this repository contributes.

| Project (what was read) | What it covers | What it does not cover |
|---|---|---|
| **PayOps** `@payops/reconciliation` 0.1.1, Apache-2.0 ([source](https://github.com/payops-labs/solana-payment-ops/tree/4d9029873544540d2ae911c5ccab33af287afa8c)) | Matches finalized Solana USDC/USDT transfers to invoices, using exact mint, destination, amount, reference and deadline. Idempotent storage in PostgreSQL. | Bank transfers. Partial and excess payments become exceptions and are not added up. `verifyPayment` accepts mainnet tokens only. |
| **Ledger-OS** `ledger-core`, Apache-2.0 ([source](https://github.com/Ledger-OS-Infra/ledger-core/tree/f220d5e9941ab1995885733f0107668e26564156)) | Matches Nigerian virtual-account deposits to invoices, with partial payment, overpayment and duplicate-webhook handling. | Any blockchain. It is a full application, not a library, and uses JavaScript `Number` for amounts. |
| **LuminPay** ([docs](https://docs.luminpay.co)) | Hosted service. Customer pays an invoice in crypto, including Solana USDC; merchant is settled in naira. Handles part-payments and retries. | Its docs describe no way for a customer to pay an invoice by bank transfer. The service is not open source; its public [Python SDK repo](https://github.com/LuminPay/luminpay-python-sdk) holds only a README and licence. |
| **Solana Developer Platform** payment docs, MIT ([source](https://github.com/solana-foundation/solana-developer-platform/tree/d947d86700a768f971aa8fc95cf85e34114481a7/apps/sdp-docs/content/docs/payments)) | Send, accept and list Solana payments; a guide for matching transfers to your own order records. Ramps between fiat and crypto. | Matching is left to the developer. Nothing in the payment docs adds a bank deposit and a Solana payment together on one invoice. |
| **solana-foundation/pay** [issue 456](https://github.com/solana-foundation/pay/issues/456), [PR 457](https://github.com/solana-foundation/pay/pull/457) (both open) | Reports that "not found" hides three cases (unpaid, not indexed yet, aged out). The PR adds an `inconclusive` code to the error. | What an invoice should do with that answer. |

A wider search also found [solpay-reconcile](https://github.com/vigohan95/solpay-reconcile), which already adds up split Solana payments and flags overpayment, and [reconcile-ng](https://github.com/d4mie/reconcile-ng), which compares Nigerian bank and processor files. Each covers one side only.

**We add:** one invoice balance, in kobo, fed by both a Nigerian bank deposit and a Solana USDC transfer. Partial payments add up across the two, each payment counts once, an unconfirmed Solana lookup is held as pending, and any excess is flagged for the merchant.

**We reuse:** the transaction parser and schema from `@payops/core`. We do not use `@payops/reconciliation` itself, because it rejects partial payments and needs PostgreSQL.

We found no comparable cross-rail module. A search cannot prove that none exists.
