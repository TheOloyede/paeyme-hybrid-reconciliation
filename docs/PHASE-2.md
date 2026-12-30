# Phase 2 plan

Planned only. None of this is built.

| Work | What it means | Done when |
|---|---|---|
| **Concurrent payments** | A PostgreSQL store that locks each invoice while it changes, with unique keys on payment ids and effect ids. | Tests with many workers sending the same and different payments at once settle each invoice once, on a real database. |
| **Unified receipts** | One receipt per settled invoice, listing each bank and USDC payment, the quote used and the evidence for each. | A settled invoice has exactly one receipt, and replays never create another. |
| **Audit and exception reports** | Export of payments, holds, conflicts and excess. A recorded way for a merchant to resolve each one. | Every held or excess payment can be traced from arrival to decision. |
| **Dashboard demo** | A small Devnet page showing one invoice paid from both sides. | A reviewer can follow a test invoice from unpaid to paid. |

Order: concurrent payments first, because the others rely on its storage. Also worth doing: requiring two nodes to agree before a large payment counts, bank reversals, and a second bank provider.

Out of scope: holding funds, converting currency, payouts, and mainnet use.
