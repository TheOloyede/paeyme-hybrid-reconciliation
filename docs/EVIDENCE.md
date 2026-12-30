# Devnet evidence

Two test payments made by the authors on 30 December 2026. They are **internal tests, not customer activity**. The USDC is Circle's test token on Solana Devnet and has no value. The exchange rate (NGN 1,550 per USDC) is made up.

**Only the Solana side is real network activity.** The bank deposits are synthetic webhooks created by the script. No bank was involved.

| | Split payment | Overpayment across both rails |
|---|---|---|
| Invoice | NGN 50,000 | NGN 50,000 |
| Bank deposit (synthetic) | NGN 30,000 | NGN 50,000 |
| USDC payment (Devnet) | 12.903226 USDC, quoted as NGN 20,000 | 1 USDC, quoted as NGN 1,550 |
| Result | **Paid**, settled once | **Overpaid**, settled once, NGN 1,550 flagged for review |
| Webhook and signature sent again | Both ignored as duplicates | Both ignored as duplicates |
| Transaction | [`5mh18X2U…LVDnV`](https://explorer.solana.com/tx/5mh18X2UVc1npgQSXSQutWAwoymVTunfDKF51w4F6gWYVL3CoHiemtnLFaRDjSKQirrckksjpW6NWnPoviPLVDnV?cluster=devnet) | [`2ncH3tuL…CWnU2`](https://explorer.solana.com/tx/2ncH3tuLuwDtHSfZ47uNfcEYBvbiNZQYcZ4YibXesvvjhcTupAxo3SKYJXti1RYSt7sgYTHNiko9UjoVeN2CWnU2?cluster=devnet) |
| Slot | 538898254 | 538898261 |

Full signatures:

```text
5mh18X2UVc1npgQSXSQutWAwoymVTunfDKF51w4F6gWYVL3CoHiemtnLFaRDjSKQirrckksjpW6NWnPoviPLVDnV
2ncH3tuLuwDtHSfZ47uNfcEYBvbiNZQYcZ4YibXesvvjhcTupAxo3SKYJXti1RYSt7sgYTHNiko9UjoVeN2CWnU2
```

| Account | Address |
|---|---|
| Test customer | `7memKW7XAeM8EsHNmQ3iMVsq6TKW2KEBwG6C3ZXGNunC` |
| Test merchant | `FycJEJ5ssfn6mvzcLEACYm26ix6jwznY2SiiX6VK8Fhu` |
| Merchant's USDC account | `FyhzACUsnYYV8R5LJfhSx57KavQgvR6FKRgH7m5zY3EQ` |
| Test USDC | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Both accounts belong to the authors. The payments were sent by a script, not from a wallet app.

## Check it yourself

- **On the explorer:** open the links. Each shows one USDC transfer to the merchant's account, with the quote's reference as an extra account.
- **From Devnet:** `npm run devnet:verify` reads both payments again from public nodes. It needs no key and sends nothing. On 30 December 2026, the Solana and Triton nodes each confirmed both. The third node, OnFinality, limits how fast it can be asked and gave no usable answer in that run.
- **Offline:** `npm test` checks the saved transactions in [devnet-run.json](../evidence/devnet-run.json) again and rebuilds both results.

Devnet can be reset, so the explorer links may stop working one day. The saved copies will still pass the offline check.

## What this run did not show

Both payments were already final at the first lookup, so the "pending" state did not appear on Devnet. It is tested with simulated nodes only.
