# Devnet evidence

Three test payments made by the authors on 30 December 2026. They are **internal tests, not customer activity**. The USDC is Circle's test token on Solana Devnet and has no value. The exchange rate (NGN 1,550 per USDC) is made up.

**Only the Solana side is real network activity.** The bank deposits are synthetic webhooks created by our scripts. No bank was involved.

## Paid by our script

| | Split payment | Overpayment across both rails |
|---|---|---|
| Invoice | NGN 50,000 | NGN 50,000 |
| Bank deposit (synthetic) | NGN 30,000 | NGN 50,000 |
| USDC payment (Devnet) | 12.903226 USDC, quoted as NGN 20,000 | 1 USDC, quoted as NGN 1,550 |
| Result | **Paid**, settled once | **Overpaid**, settled once, NGN 1,550 flagged for review |
| Webhook and signature sent again | Both ignored as duplicates | Both ignored as duplicates |
| Transaction | [`5mh18X2U…LVDnV`](https://explorer.solana.com/tx/5mh18X2UVc1npgQSXSQutWAwoymVTunfDKF51w4F6gWYVL3CoHiemtnLFaRDjSKQirrckksjpW6NWnPoviPLVDnV?cluster=devnet) | [`2ncH3tuL…CWnU2`](https://explorer.solana.com/tx/2ncH3tuLuwDtHSfZ47uNfcEYBvbiNZQYcZ4YibXesvvjhcTupAxo3SKYJXti1RYSt7sgYTHNiko9UjoVeN2CWnU2?cluster=devnet) |
| Slot | 538898254 | 538898261 |

## Paid from a wallet app

One of the authors paid this one from the **Phantom browser extension**, with a new wallet.

| | Split payment from a wallet |
|---|---|
| Invoice | NGN 5,000 |
| Bank deposit (synthetic) | NGN 3,450 |
| USDC payment (Devnet) | 1 USDC, quoted as NGN 1,550 |
| Result | **Paid**, settled once. The same signature again was ignored |
| Transaction | [`2gaXSQUN…xSHAE`](https://explorer.solana.com/tx/2gaXSQUNGaphUcuKDQgaArrfEpgn1bAzwW2CieS6a5XCKxjkhBWKSMUebT3rw7jSMMbvN5wsQxEV2wvLFKCxSHAE?cluster=devnet) |
| Slot | 538914520 |
| Paying wallet | `2uYEXUJdUcWYoLEfHju5tztyLz7dZJR87jk7sgS7TzwL` |

Our test page ([wallet-pay.ts](../scripts/wallet-pay.ts)) prepared the payment, Phantom signed it, and the page sent it to Devnet. We gave the wallet its test money first. The chain does not record which app signed: "Phantom" is the name the extension gave the page.

**Scanning the Solana Pay code with a phone did not work.** The phone wallet reported "not enough SOL", although it held 0.1 test SOL on Devnet. We don't know the cause yet, so payment by phone scan is not shown to work.

## Signatures and accounts

```text
5mh18X2UVc1npgQSXSQutWAwoymVTunfDKF51w4F6gWYVL3CoHiemtnLFaRDjSKQirrckksjpW6NWnPoviPLVDnV
2ncH3tuLuwDtHSfZ47uNfcEYBvbiNZQYcZ4YibXesvvjhcTupAxo3SKYJXti1RYSt7sgYTHNiko9UjoVeN2CWnU2
2gaXSQUNGaphUcuKDQgaArrfEpgn1bAzwW2CieS6a5XCKxjkhBWKSMUebT3rw7jSMMbvN5wsQxEV2wvLFKCxSHAE
```

| Account | Address |
|---|---|
| Test customer | `7memKW7XAeM8EsHNmQ3iMVsq6TKW2KEBwG6C3ZXGNunC` |
| Test merchant | `FycJEJ5ssfn6mvzcLEACYm26ix6jwznY2SiiX6VK8Fhu` |
| Merchant's USDC account | `FyhzACUsnYYV8R5LJfhSx57KavQgvR6FKRgH7m5zY3EQ` |
| Test USDC | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

All the accounts belong to the authors.

## Check it yourself

- **In your browser:** [open the check page](https://theoloyede.github.io/paeyme-hybrid-reconciliation/check/). It runs this library in the browser and reads all three payments live from two Devnet nodes.
- **On the explorer:** open the links. Each shows one USDC transfer to the merchant's account, with the quote's reference as an extra account.
- **From Devnet:** `npm run devnet:verify` reads all three payments again from public nodes. It needs no key and sends nothing. On 30 December 2026, the Solana and Triton nodes each confirmed all three. The third node, OnFinality, limits how fast it can be asked and gave no usable answer in that run.
- **Offline:** `npm test` checks the saved transactions in [devnet-run.json](../evidence/devnet-run.json) and [wallet-run.json](../evidence/wallet-run.json) again and rebuilds the results.
- **With your own wallet:** the `npm run devnet:wallet` page needs funded test accounts of your own, and `evidence/wallet-run.json` moved away first.

Devnet can be reset, so the explorer links may stop working one day. The saved copies will still pass the offline check.

## What these runs did not show

Each payment was already final when first seen, so the "pending" state did not appear on Devnet. It is tested with simulated nodes only.
