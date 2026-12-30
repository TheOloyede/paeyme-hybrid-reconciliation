import type {
  ConfirmedStatus,
  CreditedPayment,
  Effect,
  FxQuote,
  InvoiceInput,
  InvoiceView,
  LookupReport,
  PaymentEvent,
  PendingItem,
  ReviewItem,
  ReviewReason,
} from "./types.ts";

export type IngestOutcome =
  /** Counted towards the invoice. */
  | "credited"
  /** Already counted. Nothing changed. */
  | "duplicate"
  /** Not counted. A person needs to look at it. */
  | "held";

export interface IngestResult {
  readonly outcome: IngestOutcome;
  readonly invoiceId: string | null;
  /** New effects only. Replays return none. */
  readonly effects: readonly Effect[];
}

export class ReconcilerError extends Error {
  override name = "ReconcilerError";
}

interface State {
  invoices: Map<string, InvoiceInput>;
  quotes: Map<string, FxQuote>;
  /** Credited payments by eventId, in the order they were counted. */
  payments: Map<string, CreditedPayment>;
  pending: Map<string, PendingItem>;
  review: Map<string, ReviewItem>;
}

const SNAPSHOT_VERSION = 1;

/**
 * Keeps one balance per invoice from both rails.
 *
 * Holds records, never money. Every method is synchronous, so calls within one
 * process cannot interleave. Two processes sharing one saved snapshot are NOT
 * protected from each other: the caller must lock around load, ingest and save.
 */
export class HybridReconciler {
  #state: State = {
    invoices: new Map(),
    quotes: new Map(),
    payments: new Map(),
    pending: new Map(),
    review: new Map(),
  };

  addInvoice(input: InvoiceInput): void {
    requireId(input.invoiceId, "invoiceId");
    requirePositive(input.amountDueKobo, "amountDueKobo");
    const existing = this.#state.invoices.get(input.invoiceId);
    if (existing !== undefined) {
      if (sameValue(existing, input)) return;
      throw new ReconcilerError(`Invoice ${input.invoiceId} already exists with different details`);
    }
    for (const ref of input.virtualAccountRefs) {
      requireId(ref, "virtualAccountRef");
      if (this.#invoiceForAccounts([ref]) !== undefined) {
        throw new ReconcilerError(`Virtual account ${ref} already belongs to another invoice`);
      }
    }
    this.#state.invoices.set(input.invoiceId, structuredClone(input));
  }

  recordQuote(quote: FxQuote): void {
    requireId(quote.quoteId, "quoteId");
    requireId(quote.reference, "reference");
    requirePositive(quote.usdcBaseUnits, "usdcBaseUnits");
    requirePositive(quote.ngnKobo, "ngnKobo");
    if (!Number.isSafeInteger(quote.issuedAt) || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= quote.issuedAt) {
      throw new ReconcilerError("Quote needs whole-second times, with expiresAt after issuedAt");
    }
    const existing = this.#state.quotes.get(quote.quoteId);
    if (existing !== undefined) {
      if (sameValue(existing, quote)) return;
      throw new ReconcilerError(`Quote ${quote.quoteId} already exists with different details`);
    }
    if (!this.#state.invoices.has(quote.invoiceId)) {
      throw new ReconcilerError(`Unknown invoice ${quote.invoiceId}`);
    }
    if (this.#quoteForReference(quote.reference) !== undefined) {
      throw new ReconcilerError("Each quote needs its own reference");
    }
    this.#state.quotes.set(quote.quoteId, structuredClone(quote));
  }

  /** Counts a payment once, however many times or however late it is reported. */
  ingest(event: PaymentEvent): IngestResult {
    requireId(event.eventId, "eventId");
    requirePositive(event.rail === "ng_bank" ? event.amountKobo : event.amountBaseUnits, "amount");

    const counted = this.#state.payments.get(event.eventId);
    if (counted !== undefined) {
      if (sameMovement(counted.event, event)) {
        return { outcome: "duplicate", invoiceId: counted.invoiceId, effects: [] };
      }
      return this.#hold(event, "conflicting_event", counted.invoiceId);
    }

    let invoiceId: string;
    let quote: FxQuote | undefined;
    let valueKobo: bigint;
    if (event.rail === "ng_bank") {
      const invoice = this.#invoiceForAccounts(event.virtualAccountRefs);
      if (invoice === undefined) return this.#hold(event, "no_matching_invoice", null);
      invoiceId = invoice.invoiceId;
      valueKobo = event.amountKobo;
    } else {
      quote = this.#quoteForReference(event.reference);
      if (quote === undefined) return this.#hold(event, "no_matching_invoice", null);
      invoiceId = quote.invoiceId;
      if (event.blockTime === null) return this.#hold(event, "missing_block_time", invoiceId);
      if (event.blockTime < quote.issuedAt || event.blockTime > quote.expiresAt) {
        return this.#hold(event, "outside_quote_window", invoiceId);
      }
      valueKobo = this.#valueAtQuote(quote, event.amountBaseUnits);
    }

    const before = this.#totals(invoiceId);
    const appliedKobo = valueKobo < before.outstandingKobo ? valueKobo : before.outstandingKobo;
    const excessKobo = valueKobo - appliedKobo;
    const effects: Effect[] = [];

    this.#state.payments.set(event.eventId, {
      event: structuredClone(event),
      invoiceId,
      valueKobo,
      appliedKobo,
      excessKobo,
      quoteId: quote?.quoteId ?? null,
    });
    this.#clearHolds(event.eventId);
    if (event.rail === "solana" && quote !== undefined) {
      this.#state.pending.delete(pendingKey(quote.quoteId, event.evidence.signature));
    }

    if (appliedKobo > 0n) {
      effects.push({
        type: "merchant_credit",
        effectId: `credit:${event.eventId}`,
        invoiceId,
        eventId: event.eventId,
        appliedKobo,
      });
    }
    if (before.outstandingKobo > 0n && appliedKobo === before.outstandingKobo) {
      effects.push({ type: "invoice_settled", effectId: `settled:${invoiceId}`, invoiceId });
    }
    if (excessKobo > 0n) {
      effects.push(...this.#flag(event, "excess_payment", invoiceId, excessKobo));
    }
    return { outcome: "credited", invoiceId, effects };
  }

  /** Applies a Solana lookup: counts what it confirmed and remembers what it could not. */
  applyLookup(report: LookupReport): readonly IngestResult[] {
    const quote = this.#state.quotes.get(report.quoteId);
    if (quote === undefined) throw new ReconcilerError(`Unknown quote ${report.quoteId}`);
    if (report.payments.some((payment) => payment.reference !== quote.reference)) {
      throw new ReconcilerError("Lookup report contains a payment for another quote");
    }

    const results = report.payments.map((payment) => this.ingest(payment));
    // A confirmed or rejected signature is settled knowledge. A signature that
    // this lookup simply did not mention stays pending.
    for (const { evidence } of report.payments) {
      this.#state.pending.delete(pendingKey(quote.quoteId, evidence.signature));
    }
    for (const { signature } of report.rejected) {
      this.#state.pending.delete(pendingKey(quote.quoteId, signature));
    }
    this.#state.pending.delete(pendingKey(quote.quoteId, "lookup"));
    for (const { key, reason } of report.inconclusive) {
      // A slow, older lookup must not reopen a payment that is already counted.
      if (this.#hasCounted(quote.quoteId, key)) continue;
      this.#state.pending.set(pendingKey(quote.quoteId, key), { key, quoteId: quote.quoteId, reason });
    }
    return results;
  }

  /** Signatures to ask about again on the next lookup for this quote. */
  pendingSignatures(quoteId: string): readonly string[] {
    return [...this.#state.pending.values()]
      .filter((item) => item.quoteId === quoteId && item.key !== "lookup")
      .map((item) => item.key);
  }

  /**
   * Drops a pending signature, for example one a customer made up. This is not a
   * verdict: if the payment is found later it is still counted.
   */
  dismissPending(quoteId: string, signature: string): boolean {
    return this.#state.pending.delete(pendingKey(quoteId, signature));
  }

  view(invoiceId: string): InvoiceView {
    const invoice = this.#state.invoices.get(invoiceId);
    if (invoice === undefined) throw new ReconcilerError(`Unknown invoice ${invoiceId}`);
    const { receivedKobo, outstandingKobo, excessKobo } = this.#totals(invoiceId);
    const pending = [...this.#state.pending.values()].filter(
      (item) => this.#state.quotes.get(item.quoteId)?.invoiceId === invoiceId,
    );
    const confirmedStatus: ConfirmedStatus =
      excessKobo > 0n ? "overpaid" : outstandingKobo === 0n ? "paid" : receivedKobo > 0n ? "partial" : "unpaid";
    return structuredClone({
      invoiceId,
      // Once the amount due is confirmed, an unfinished lookup cannot undo it.
      status: outstandingKobo > 0n && pending.length > 0 ? "pending" : confirmedStatus,
      confirmedStatus,
      amountDueKobo: invoice.amountDueKobo,
      receivedKobo,
      outstandingKobo,
      excessKobo,
      payments: this.#paymentsFor(invoiceId),
      pending,
      review: [...this.#state.review.values()].filter((item) => item.invoiceId === invoiceId),
    });
  }

  /** Every item waiting for a person, including payments that match no invoice. */
  reviewQueue(): readonly ReviewItem[] {
    return structuredClone([...this.#state.review.values()]);
  }

  /** The full state as JSON text. Contains payment records, so store it privately. */
  snapshot(): string {
    const { invoices, quotes, payments, pending, review } = this.#state;
    return JSON.stringify(
      {
        version: SNAPSHOT_VERSION,
        invoices: [...invoices.values()],
        quotes: [...quotes.values()],
        payments: [...payments.values()],
        pending: [...pending.values()],
        review: [...review.values()],
      },
      (_key, value: unknown) => (typeof value === "bigint" ? { $int: value.toString() } : value),
    );
  }

  static fromSnapshot(text: string): HybridReconciler {
    const data = JSON.parse(text, (_key, value: unknown) =>
      typeof value === "object" && value !== null && "$int" in value ? BigInt(String(value.$int)) : value,
    );
    if (data?.version !== SNAPSHOT_VERSION) throw new ReconcilerError("Unsupported snapshot version");
    const reconciler = new HybridReconciler();
    reconciler.#state = {
      invoices: new Map(data.invoices.map((item: InvoiceInput) => [item.invoiceId, item])),
      quotes: new Map(data.quotes.map((item: FxQuote) => [item.quoteId, item])),
      payments: new Map(data.payments.map((item: CreditedPayment) => [item.event.eventId, item])),
      pending: new Map(data.pending.map((item: PendingItem) => [pendingKey(item.quoteId, item.key), item])),
      review: new Map(data.review.map((item: ReviewItem) => [item.reviewId, item])),
    };
    return reconciler;
  }

  #paymentsFor(invoiceId: string): CreditedPayment[] {
    return [...this.#state.payments.values()].filter((payment) => payment.invoiceId === invoiceId);
  }

  #hasCounted(quoteId: string, signature: string): boolean {
    return [...this.#state.payments.values()].some(
      (payment) =>
        payment.quoteId === quoteId && payment.event.rail === "solana" && payment.event.evidence.signature === signature,
    );
  }

  #totals(invoiceId: string) {
    const due = this.#state.invoices.get(invoiceId)?.amountDueKobo ?? 0n;
    const receivedKobo = this.#paymentsFor(invoiceId).reduce((sum, payment) => sum + payment.valueKobo, 0n);
    const over = receivedKobo > due;
    return {
      receivedKobo,
      outstandingKobo: over ? 0n : due - receivedKobo,
      excessKobo: over ? receivedKobo - due : 0n,
    };
  }

  /**
   * Values a payment by the running total paid on its quote, rounded down to a
   * whole kobo. Rounding each payment on its own would lose a kobo when a
   * customer splits a quote, and would make the total depend on arrival order.
   */
  #valueAtQuote(quote: FxQuote, amountBaseUnits: bigint): bigint {
    let paidBefore = 0n;
    for (const { event, quoteId } of this.#state.payments.values()) {
      if (quoteId === quote.quoteId && event.rail === "solana") paidBefore += event.amountBaseUnits;
    }
    const worth = (units: bigint) => (units * quote.ngnKobo) / quote.usdcBaseUnits;
    return worth(paidBefore + amountBaseUnits) - worth(paidBefore);
  }

  #invoiceForAccounts(refs: readonly string[]): InvoiceInput | undefined {
    const matches = [...this.#state.invoices.values()].filter((invoice) =>
      refs.some((ref) => invoice.virtualAccountRefs.includes(ref)),
    );
    // Identifiers that point at two invoices are left for a person to decide.
    return matches.length === 1 ? matches[0] : undefined;
  }

  #quoteForReference(reference: string): FxQuote | undefined {
    for (const quote of this.#state.quotes.values()) {
      if (quote.reference === reference) return quote;
    }
    return undefined;
  }

  /** Records a payment that is not counted. It is checked afresh if reported again. */
  #hold(event: PaymentEvent, reason: ReviewReason, invoiceId: string | null): IngestResult {
    return { outcome: "held", invoiceId, effects: this.#flag(event, reason, invoiceId, null) };
  }

  #flag(event: PaymentEvent, reason: ReviewReason, invoiceId: string | null, excessKobo: bigint | null): Effect[] {
    const reviewId = `review:${reason}:${event.eventId}`;
    if (this.#state.review.has(reviewId)) return [];
    const item: ReviewItem = { reviewId, reason, eventId: event.eventId, rail: event.rail, invoiceId, excessKobo };
    this.#state.review.set(reviewId, item);
    return [{ type: "review_required", effectId: reviewId, item }];
  }

  /** A payment held earlier (say, before its invoice existed) no longer needs review once counted. */
  #clearHolds(eventId: string): void {
    for (const [reviewId, item] of this.#state.review) {
      if (item.eventId === eventId) this.#state.review.delete(reviewId);
    }
  }
}

function pendingKey(quoteId: string, key: string): string {
  return JSON.stringify([quoteId, key]);
}

/** Same money, ignoring details that differ between honest reports, such as which node answered. */
function sameMovement(a: PaymentEvent, b: PaymentEvent): boolean {
  if (a.rail === "ng_bank" && b.rail === "ng_bank") {
    return a.amountKobo === b.amountKobo && a.virtualAccountRefs.some((ref) => b.virtualAccountRefs.includes(ref));
  }
  if (a.rail === "solana" && b.rail === "solana") {
    return a.amountBaseUnits === b.amountBaseUnits && a.reference === b.reference;
  }
  return false;
}

function sameValue(a: object, b: object): boolean {
  const text = (value: object) =>
    JSON.stringify(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)), (_key, inner: unknown) =>
      typeof inner === "bigint" ? `${inner}n` : inner,
    );
  return text(a) === text(b);
}

function requireId(value: string, name: string): void {
  if (typeof value !== "string" || value.length === 0) throw new ReconcilerError(`${name} is required`);
}

function requirePositive(value: bigint, name: string): void {
  if (typeof value !== "bigint" || value <= 0n) throw new ReconcilerError(`${name} must be a bigint above zero`);
}
