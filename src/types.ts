/** All money is integer: kobo for NGN, base units (1e-6) for USDC. */

export type Rail = "ng_bank" | "solana";

/** Mainnet is left out on purpose: this version is for test networks only. */
export type SolanaCluster = "devnet" | "localnet";

interface PaymentEventBase {
  readonly schemaVersion: "0.1";
  /**
   * Names one movement of money, not one message about it. A resent webhook or
   * a second lookup of the same transfer must produce the same eventId.
   */
  readonly eventId: string;
}

/** A completed deposit into a Nigerian virtual account. */
export interface BankDepositEvent extends PaymentEventBase {
  readonly rail: "ng_bank";
  readonly asset: "NGN";
  readonly amountKobo: bigint;
  /** Any of the provider's identifiers for the virtual account that was paid. */
  readonly virtualAccountRefs: readonly string[];
  readonly evidence: {
    readonly provider: string;
    readonly sessionId: string;
    readonly providerPaymentId: string;
    /** Copied as sent. Not used in any decision: the provider gives no time zone. */
    readonly paidAt: string | null;
  };
}

/** A finalized USDC transfer that passed every on-chain check. */
export interface SolanaUsdcEvent extends PaymentEventBase {
  readonly rail: "solana";
  readonly asset: "USDC";
  readonly amountBaseUnits: bigint;
  /** The Solana Pay reference, which is unique to one FX quote. */
  readonly reference: string;
  /** Unix seconds from the chain, or null if the node did not have it. */
  readonly blockTime: number | null;
  readonly evidence: {
    readonly cluster: SolanaCluster;
    readonly signature: string;
    readonly slot: number;
    readonly instruction: string;
    readonly mint: string;
    readonly destinationTokenAccount: string;
    readonly payer: string;
    /** Label of the node the transaction was read from. */
    readonly node: string;
  };
}

export type PaymentEvent = BankDepositEvent | SolanaUsdcEvent;

export interface InvoiceInput {
  readonly invoiceId: string;
  readonly amountDueKobo: bigint;
  /** Virtual accounts that take deposits for this invoice and no other. */
  readonly virtualAccountRefs: readonly string[];
}

/**
 * An agreed price for paying some or all of an invoice in USDC. The caller
 * supplies it. This library never fetches a rate and never converts money.
 */
export interface FxQuote {
  readonly quoteId: string;
  readonly invoiceId: string;
  /** Solana Pay reference address, unique to this quote. */
  readonly reference: string;
  /** Paying exactly this much USDC... */
  readonly usdcBaseUnits: bigint;
  /** ...counts as exactly this much naira. */
  readonly ngnKobo: bigint;
  /** Where the rate came from, for the record. */
  readonly source: string;
  /** Unix seconds. Compared with the time of the block that holds the payment. */
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** What is confirmed so far. */
export type ConfirmedStatus = "unpaid" | "partial" | "paid" | "overpaid";
/** "pending" means a Solana payment may exist but is not confirmed yet. It never means failed. */
export type InvoiceStatus = ConfirmedStatus | "pending";

export type ReviewReason =
  | "excess_payment"
  | "outside_quote_window"
  | "missing_block_time"
  | "conflicting_event"
  | "no_matching_invoice";

export interface ReviewItem {
  readonly reviewId: string;
  readonly reason: ReviewReason;
  readonly eventId: string;
  readonly rail: Rail;
  readonly invoiceId: string | null;
  /** For excess_payment only: how much of this payment was above the amount due. */
  readonly excessKobo: bigint | null;
}

export interface CreditedPayment {
  readonly event: PaymentEvent;
  readonly invoiceId: string;
  /** Naira value of this payment. */
  readonly valueKobo: bigint;
  /** The part that went towards the amount due. */
  readonly appliedKobo: bigint;
  /** The part above the amount due. */
  readonly excessKobo: bigint;
  readonly quoteId: string | null;
}

/**
 * Something the caller should act on. Ids are fixed by the payment or invoice,
 * so a caller that stores them under a unique key can act once only.
 */
export type Effect =
  | {
      readonly type: "merchant_credit";
      readonly effectId: string;
      readonly invoiceId: string;
      readonly eventId: string;
      readonly appliedKobo: bigint;
    }
  | { readonly type: "invoice_settled"; readonly effectId: string; readonly invoiceId: string }
  | { readonly type: "review_required"; readonly effectId: string; readonly item: ReviewItem };

export interface PendingItem {
  /** A transaction signature, or "lookup" when the lookup itself could not finish. */
  readonly key: string;
  readonly quoteId: string;
  readonly reason: InconclusiveReason;
}

export interface InvoiceView {
  readonly invoiceId: string;
  readonly status: InvoiceStatus;
  readonly confirmedStatus: ConfirmedStatus;
  readonly amountDueKobo: bigint;
  /** Everything confirmed, including any excess. */
  readonly receivedKobo: bigint;
  readonly outstandingKobo: bigint;
  readonly excessKobo: bigint;
  readonly payments: readonly CreditedPayment[];
  readonly pending: readonly PendingItem[];
  readonly review: readonly ReviewItem[];
}

export type InconclusiveReason =
  /** No node gave a usable answer. */
  | "nodes_unavailable"
  /** Seen on chain, but not finalized yet. */
  | "awaiting_finality"
  /** A signature is known, but no node returned the transaction. */
  | "transaction_not_available"
  /** The transaction touches the merchant's account in a way the parser cannot prove. */
  | "unsupported_evidence"
  /** More signatures use this reference than the lookup will read. */
  | "too_many_signatures";

export type RejectionReason =
  | "failed_on_chain"
  | "no_token_transfer"
  | "wrong_token"
  | "wrong_token_program"
  | "wrong_destination"
  | "wrong_reference"
  | "ambiguous_reference"
  | "self_transfer"
  | "zero_amount"
  | "balance_mismatch";

/**
 * Result of one Solana lookup. If all three lists are empty, nothing was seen,
 * which is not proof that the customer did not pay.
 */
export interface LookupReport {
  readonly quoteId: string;
  readonly payments: readonly SolanaUsdcEvent[];
  readonly inconclusive: readonly { readonly key: string; readonly reason: InconclusiveReason }[];
  /** Finalized transactions that are definitely not payments for this quote. */
  readonly rejected: readonly { readonly signature: string; readonly reason: RejectionReason }[];
}
