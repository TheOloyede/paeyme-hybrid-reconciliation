# Technical report

**Status: proof of concept, 30 December 2026.** Test networks only. Not independently audited. Written by the authors.

## Problem

A Nigerian merchant can be paid by bank transfer or in USDC. Each side reports differently: banks send webhooks that can be late or repeated, and Solana nodes can be behind, offline or missing history. If each side is handled alone, an invoice paid from both can be settled twice, or shown as unpaid when it isn't.

## What was built

A TypeScript library of about 1,000 lines. Its one runtime dependency is `@payops/core`, which parses Solana transactions. Three parts:

1. **Bank reader.** Checks a webhook's signature and turns a completed deposit into a payment event. It follows Anchor's public documentation.
2. **Solana reader.** Asks several nodes, then checks network, finality, token, recipient, reference and the actual balance change before producing a payment event.
3. **Reconciler.** Applies events from both to one invoice balance in kobo.

## How it stays correct

- **Counted once.** A deposit is identified by its bank session id, and a transfer by its signature and position in the transaction. A repeat changes nothing.
- **Order doesn't matter.** A test runs 300 different arrival orders, with every event sent twice, and gets the same totals and one settlement each time.
- **Unknown is not failed.** An unconfirmed Solana payment shows as pending until it is found, ruled out on chain, or dismissed by the merchant.
- **No conversion.** USDC is valued only from a recorded quote. A payment outside the quote's time window is held for review.
- **Excess is visible.** The merchant is credited up to the amount due, and the rest is flagged.

The library cannot stop a customer from paying twice across the two networks. It prevents duplicate settlement, credits and receipts, and flags the excess. Preventing duplicates across a restart relies on the caller saving state as [API.md](API.md) describes.

## Test results

49 automated tests pass (`npm run check`). They cover the six required cases: a NGN 50,000 invoice paid NGN 30,000 by bank and NGN 20,000 in USDC, a duplicate webhook, a replayed signature, a delayed webhook, an inconclusive lookup that later confirms, and overpayment across both rails. We also broke 21 safety checks one at a time, and the tests caught every one.

## Devnet results

Three internal test payments with synthetic bank webhooks. Our script sent the first two:

- **Split payment:** NGN 30,000 by bank and 12.903226 test USDC settled a NGN 50,000 invoice once ([transaction](https://explorer.solana.com/tx/5mh18X2UVc1npgQSXSQutWAwoymVTunfDKF51w4F6gWYVL3CoHiemtnLFaRDjSKQirrckksjpW6NWnPoviPLVDnV?cluster=devnet)).
- **Overpayment:** 1 test USDC sent to an invoice already paid by bank was flagged as excess, with no second settlement ([transaction](https://explorer.solana.com/tx/2ncH3tuLuwDtHSfZ47uNfcEYBvbiNZQYcZ4YibXesvvjhcTupAxo3SKYJXti1RYSt7sgYTHNiko9UjoVeN2CWnU2?cluster=devnet)).
- **Payment from a wallet:** one of the authors paid 1 test USDC from the Phantom browser extension, completing a NGN 5,000 invoice part-paid by bank ([transaction](https://explorer.solana.com/tx/2gaXSQUNGaphUcuKDQgaArrfEpgn1bAzwW2CieS6a5XCKxjkhBWKSMUebT3rw7jSMMbvN5wsQxEV2wvLFKCxSHAE?cluster=devnet)).

Two independent public nodes confirmed all three. Scanning the Solana Pay code with a phone wallet failed, and we don't know why yet. The pending state did not occur on Devnet, so it is tested with simulated nodes only. Details and ways to check are in [EVIDENCE.md](EVIDENCE.md).

## Not tested or not built

- No live or sandbox bank connection. Every webhook is synthetic.
- No customers, no real money, no load test, no independent audit. One wallet app tried (Phantom extension); no working phone payment.
- Several servers working at once, receipts, reports and a dashboard are [planned](PHASE-2.md).
- Only one bank format and one token are supported.
