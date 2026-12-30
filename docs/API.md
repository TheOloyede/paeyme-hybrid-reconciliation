# Proposed SDK interface

Version 0.0.1. Everything here is implemented and may change. Types are in [src/types.ts](../src/types.ts).

## Money

All amounts are `bigint`: kobo for naira, base units (0.000001) for USDC. There is no floating point in any money calculation.

An `FxQuote` says "this much USDC counts as this much naira". You supply it, with its source and time window. The library values payments from it and never fetches or changes a rate.

- Each quote has its own Solana Pay reference, so a payment always points to one quote.
- The block time decides whether the payment was inside the window, not the time we noticed it.
- Part of a quote is worth its share, rounded down to a whole kobo on the running total. Splitting a quote therefore loses nothing.

## `HybridReconciler`

| Method | What it does |
|---|---|
| `addInvoice(invoice)` | Adds an invoice with its amount due and virtual accounts. An account can belong to one invoice only. |
| `recordQuote(quote)` | Records an FX quote. It can't be changed afterwards. |
| `ingest(event)` | Applies one payment event. Returns `credited`, `duplicate` or `held`, plus any new effects. |
| `applyLookup(report)` | Applies a Solana lookup: counts confirmed payments and remembers unconfirmed ones. |
| `pendingSignatures(quoteId)` | Signatures to ask about again next time. |
| `dismissPending(quoteId, signature)` | Drops a pending signature. It is still counted if it turns up later. |
| `view(invoiceId)` | Status, totals, payments, pending items and review items for one invoice. |
| `reviewQueue()` | Everything a person needs to look at, including payments that match no invoice. |
| `snapshot()` / `fromSnapshot(text)` | Saves and restores the full state as JSON. |

**Effects** tell you what to act on: `merchant_credit`, `invoice_settled` and `review_required`. Each has a fixed `effectId`. Save the snapshot and the effects in one database transaction, with `effectId` unique, and issue any receipt from `invoice_settled`. That is what prevents a second receipt or credit.

**Held payments** are never counted automatically. Reasons: outside the quote window, no block time, no matching invoice, or the same payment id with different details. A payment that matched no invoice is counted if you ingest it again once the invoice exists.

## Invoice status

| Status | Meaning |
|---|---|
| `unpaid` | No confirmed money. Not proof that the customer didn't pay. |
| `partial` | Some confirmed money, less than the amount due |
| `pending` | A Solana payment may exist but isn't confirmed. `confirmedStatus` still shows `unpaid` or `partial`. |
| `paid` | Exactly the amount due |
| `overpaid` | More than the amount due. The excess is in the review list. |

There is no "failed" status.

## `readAnchorWebhook({ rawBody, signature, secret })`

Checks the signature first, then returns one of `payment`, `details_needed`, `ignored`, `bad_signature` or `malformed`. The bank session id identifies the deposit, so a repeat under a new webhook id is still a duplicate. Another provider needs only a function that returns a `BankDepositEvent`.

## `SolanaUsdcLookup({ cluster, nodes, merchant })`

`find(quote, knownSignatures)` asks every node and returns three lists:

- **`payments`**: finalized, and matching on network, token, token program, recipient account and owner, reference and balance change
- **`inconclusive`**: not finalized yet, not available, unreadable, or no node could answer
- **`rejected`**: finalized, but definitely not a payment for this quote, with the reason

If all three are empty, nothing was seen. Nodes on the wrong network are skipped, and so are nodes more than 150 slots behind the best one. Mainnet can't be configured.

## Limits to know about

- One process at a time. Two servers sharing a snapshot need a lock around load, ingest and save.
- A payment is accepted from the first node that returns it finalized. The library does not require two nodes to agree, so use nodes you trust.
- Token-2022 tokens are not supported. A transaction that also creates the merchant's token account may be reported as unreadable, so create that account beforehand.
- Bank reversals, refunds and cancelled invoices are not handled.
- `@payops/core` 0.1.1 asks for a version of `zod` with a [known memory-use weakness](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). This repository overrides it to a fixed version. An npm override doesn't pass to projects that install this one, so they need the same override.
