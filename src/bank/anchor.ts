import { createHmac, timingSafeEqual } from "node:crypto";
import type { BankDepositEvent } from "../types.ts";

export type BankWebhookResult =
  | { readonly kind: "payment"; readonly event: BankDepositEvent }
  /** Genuine, but only names the payment. Fetch it from the provider, then try again. */
  | { readonly kind: "details_needed"; readonly providerPaymentId: string }
  /** Genuine, but not a completed naira deposit. */
  | { readonly kind: "ignored"; readonly reason: string }
  /** Not signed with our secret. Do not act on it. */
  | { readonly kind: "bad_signature" }
  | { readonly kind: "malformed"; readonly reason: string };

/** Anchor signs the raw body as Base64(hex(HMAC-SHA1(body, token))), per its public docs. */
export function signAnchorBody(rawBody: string, secret: string): string {
  return Buffer.from(createHmac("sha1", secret).update(rawBody).digest("hex")).toString("base64");
}

/**
 * Reads a `payin.received` webhook in the format Anchor documents publicly:
 * https://docs.getanchor.co/docs/receiving-payment-to-reserved-account
 *
 * Pass the body exactly as received. Parsing and re-encoding it breaks the signature.
 */
export function readAnchorWebhook(input: {
  readonly rawBody: string;
  readonly signature: string | undefined;
  readonly secret: string;
}): BankWebhookResult {
  if (input.secret.length === 0) throw new Error("A webhook secret is required");
  const expected = Buffer.from(signAnchorBody(input.rawBody, input.secret));
  const given = Buffer.from(input.signature ?? "");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { kind: "bad_signature" };

  let body: unknown;
  try {
    body = JSON.parse(input.rawBody);
  } catch {
    return { kind: "malformed", reason: "body is not JSON" };
  }
  const type = at(body, "data", "type");
  if (type !== "payin.received") return { kind: "ignored", reason: `event type ${String(type)}` };
  const namedPaymentId = at(body, "data", "relationships", "payIn", "data", "id");

  const included = at(body, "included");
  const payIns = Array.isArray(included) ? included.filter((item) => at(item, "type") === "PayIn") : [];
  if (payIns.length === 0) {
    return isText(namedPaymentId)
      ? { kind: "details_needed", providerPaymentId: namedPaymentId }
      : { kind: "malformed", reason: "no PayIn" };
  }
  if (payIns.length > 1) return { kind: "malformed", reason: "more than one PayIn" };

  const payIn: unknown = payIns[0];
  const id = at(payIn, "id");
  const status = at(payIn, "attributes", "status");
  const currency = at(payIn, "attributes", "currency");
  const amount = at(payIn, "attributes", "amount");
  const sessionId = at(payIn, "attributes", "sessionId");
  const paidAt = at(payIn, "attributes", "paidAt");
  const virtualAccountRefs = [
    at(payIn, "relationships", "reservedAccount", "data", "id"),
    at(payIn, "attributes", "reference"),
  ].filter(isText);

  if (status !== "COMPLETED") return { kind: "ignored", reason: `status ${String(status)}` };
  if (currency !== "NGN") return { kind: "ignored", reason: `currency ${String(currency)}` };
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) {
    return { kind: "malformed", reason: "amount is not a whole number of kobo above zero" };
  }
  if (!isText(id) || !isText(sessionId)) return { kind: "malformed", reason: "no payment id or session id" };
  if (virtualAccountRefs.length === 0) return { kind: "malformed", reason: "no virtual account" };

  return {
    kind: "payment",
    event: {
      schemaVersion: "0.1",
      // The bank session id names the transfer itself. The webhook's own id
      // changes when the same transfer is announced again.
      eventId: `ng_bank:anchor:${sessionId}`,
      rail: "ng_bank",
      asset: "NGN",
      amountKobo: BigInt(amount),
      virtualAccountRefs,
      evidence: { provider: "anchor", sessionId, providerPaymentId: id, paidAt: isText(paidAt) ? paidAt : null },
    },
  };
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function at(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}
