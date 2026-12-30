import {
  parseTransactionTransfers,
  RpcTransactionEnvelopeSchema,
  UnsupportedTransferEvidenceError,
  type ParsedTransfer,
} from "@payops/core";
import type { FxQuote, InconclusiveReason, RejectionReason, SolanaCluster, SolanaUsdcEvent } from "../types.ts";

export const LEGACY_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** Circle's test USDC on Solana Devnet. It has no value. */
export const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

export interface MerchantAccount {
  readonly owner: string;
  readonly usdcTokenAccount: string;
}

export type TransactionVerdict =
  | { readonly kind: "payments"; readonly payments: readonly SolanaUsdcEvent[] }
  | { readonly kind: "inconclusive"; readonly reason: InconclusiveReason }
  | { readonly kind: "rejected"; readonly reason: RejectionReason };

/**
 * Decides what one finalized transaction means for one quote. No network calls,
 * so saved transactions give the same answer again.
 *
 * Parsing is done by @payops/core. The checks follow its verifyPayment, which
 * cannot be used here because it accepts mainnet tokens and exact amounts only.
 */
export function verifyTransaction(input: {
  readonly transaction: unknown;
  readonly signature: string;
  readonly node: string;
  readonly cluster: SolanaCluster;
  readonly usdcMint: string;
  readonly merchant: MerchantAccount;
  readonly quote: Pick<FxQuote, "reference">;
}): TransactionVerdict {
  const { merchant, quote, usdcMint } = input;
  const envelope = RpcTransactionEnvelopeSchema.safeParse({
    ...(input.transaction as object),
    cluster: input.cluster,
    commitment: "finalized",
    signature: input.signature,
  });
  // The schema also checks that the node returned the transaction we asked for.
  if (!envelope.success) return { kind: "inconclusive", reason: "unsupported_evidence" };
  const transaction = envelope.data;
  if (transaction.meta.err !== null) return { kind: "rejected", reason: "failed_on_chain" };

  let transfers: readonly ParsedTransfer[];
  try {
    transfers = parseTransactionTransfers(transaction, { watchedAddress: merchant.usdcTokenAccount });
  } catch (error) {
    if (error instanceof UnsupportedTransferEvidenceError) return { kind: "inconclusive", reason: "unsupported_evidence" };
    throw error;
  }
  if (transfers.length === 0) return { kind: "rejected", reason: "no_token_transfer" };

  const balance = (list: typeof transaction.meta.postTokenBalances, index: number) =>
    list.find((item) => item.accountIndex === index);

  const reject = (transfer: ParsedTransfer): RejectionReason | null => {
    const after = balance(transaction.meta.postTokenBalances, transfer.destinationAccountIndex);
    if (!transfer.references.includes(quote.reference)) return "wrong_reference";
    if (transfer.references.length !== 1 || transfer.unsupportedExtraAccounts.length > 0) return "ambiguous_reference";
    if (transfer.destinationTokenAccount !== merchant.usdcTokenAccount || after?.owner !== merchant.owner) {
      return "wrong_destination";
    }
    if (transfer.programId !== LEGACY_TOKEN_PROGRAM || after.programId !== LEGACY_TOKEN_PROGRAM) return "wrong_token_program";
    if (transfer.mint !== usdcMint || after.mint !== usdcMint || transfer.decimals !== 6) return "wrong_token";
    if (transfer.sourceAccountIndex === transfer.destinationAccountIndex) return "self_transfer";
    if (BigInt(transfer.amountBaseUnits) === 0n) return "zero_amount";

    // The merchant's balance must have moved by exactly what the instructions say.
    const before = balance(transaction.meta.preTokenBalances, transfer.destinationAccountIndex);
    const moved = BigInt(after.uiTokenAmount.amount) - BigInt(before?.uiTokenAmount.amount ?? "0");
    const stated = transfers.reduce((net, other) => {
      if (other.mint !== transfer.mint) return net;
      const amount = BigInt(other.amountBaseUnits);
      if (other.destinationAccountIndex === transfer.destinationAccountIndex) net += amount;
      if (other.sourceAccountIndex === transfer.destinationAccountIndex) net -= amount;
      return net;
    }, 0n);
    // Money sent on in the same transaction would make "received" untrue.
    const sentOn = transfers.some((other) => other.sourceAccountIndex === transfer.destinationAccountIndex);
    return moved === stated && !sentOn ? null : "balance_mismatch";
  };

  const checked = transfers.map((transfer) => ({ transfer, reason: reject(transfer) }));
  const good = checked.filter((item) => item.reason === null);
  if (good.length === 0) {
    // Prefer the reason from a transfer that at least named this quote.
    const reason = checked.find((item) => item.reason !== "wrong_reference")?.reason ?? "wrong_reference";
    return { kind: "rejected", reason };
  }
  return {
    kind: "payments",
    payments: good.map(({ transfer }) => ({
      schemaVersion: "0.1",
      eventId: `solana:${transfer.eventId}`,
      rail: "solana",
      asset: "USDC",
      amountBaseUnits: BigInt(transfer.amountBaseUnits),
      reference: quote.reference,
      blockTime: transaction.blockTime,
      evidence: {
        cluster: input.cluster,
        signature: transfer.signature,
        slot: transfer.slot,
        instruction: `${transfer.outerInstructionIndex}:${transfer.innerInstructionIndex ?? "outer"}`,
        mint: transfer.mint,
        destinationTokenAccount: transfer.destinationTokenAccount,
        payer: transfer.authority,
        node: input.node,
      },
    })),
  };
}
