import { getBase58Decoder } from "@solana/kit";
import {
  DEVNET_USDC_MINT,
  LEGACY_TOKEN_PROGRAM,
  signAnchorBody,
  type FxQuote,
  type SignatureInfo,
  type SolanaNode,
} from "../src/index.ts";

/** Everything in this file is made up. No real customer, account or credential appears here. */
export const SECRET = "synthetic-webhook-secret";
export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

const base58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);
export const fakeAddress = (n: number) => base58(new Uint8Array(32).fill(n));
export const fakeSignature = (n: number) => base58(new Uint8Array(64).fill(n));

export const MERCHANT = { owner: fakeAddress(11), usdcTokenAccount: fakeAddress(12) };
export const REFERENCE = fakeAddress(13);
export const NOW = 1_790_000_000;

export function naira(amount: number): bigint {
  return BigInt(Math.round(amount * 100));
}

export function quoteFor(changes: Partial<FxQuote> = {}): FxQuote {
  return {
    quoteId: "Q-1",
    invoiceId: "INV-1",
    reference: REFERENCE,
    // NGN 20,000 at a made-up NGN 1,550 per USDC, rounded up to a whole base unit.
    usdcBaseUnits: 12_903_226n,
    ngnKobo: naira(20_000),
    source: "synthetic test rate",
    issuedAt: NOW,
    expiresAt: NOW + 900,
    ...changes,
  };
}

/** A webhook in the shape of Anchor's public documentation, with invented values. */
export function bankWebhook(changes: {
  kobo?: unknown;
  sessionId?: string;
  webhookId?: string;
  account?: string;
  status?: string;
  currency?: string;
  included?: boolean;
  type?: string;
} = {}) {
  const payIn = {
    id: "synthetic-payin-1",
    type: "PayIn",
    attributes: {
      reference: "synthetic-va-ref",
      amount: changes.kobo ?? 3_000_000,
      channel: "transfer",
      paidAt: "2026-12-30T10:00:00",
      paymentMethod: "TRANSFER",
      currency: changes.currency ?? "NGN",
      sessionId: changes.sessionId ?? "000000000000000000000000000001",
      status: changes.status ?? "COMPLETED",
    },
    relationships: { reservedAccount: { data: { id: changes.account ?? "VA-1", type: "ReservedAccount" } } },
  };
  const rawBody = JSON.stringify({
    data: {
      id: changes.webhookId ?? "synthetic-event-1",
      type: changes.type ?? "payin.received",
      attributes: { createdAt: "2026-12-30T10:00:01" },
      relationships: { payIn: { data: { id: payIn.id, type: "PayIn" } } },
    },
    ...(changes.included === false ? {} : { included: [payIn] }),
  });
  return { rawBody, signature: signAnchorBody(rawBody, SECRET), secret: SECRET };
}

export interface FakeTransfer {
  amount: bigint;
  references?: string[];
  mint?: string;
  destination?: string;
  owner?: string;
  decimals?: number;
}

/** A raw getTransaction answer holding one or more USDC transfers. */
export function solanaTransaction(options: {
  signature: string;
  transfers: FakeTransfer[];
  err?: unknown;
  blockTime?: number | null;
  /** Makes the merchant's balance disagree with the instructions. */
  balanceError?: bigint;
}) {
  const payer = fakeAddress(21);
  const source = fakeAddress(22);
  const first = options.transfers[0];
  const mint = first?.mint ?? DEVNET_USDC_MINT;
  const destination = first?.destination ?? MERCHANT.usdcTokenAccount;
  const owner = first?.owner ?? MERCHANT.owner;
  const readonly = [...new Set([LEGACY_TOKEN_PROGRAM, mint, ...options.transfers.flatMap((t) => t.references ?? [REFERENCE])])];
  const accountKeys = [payer, source, destination, ...readonly];
  const index = (key: string) => accountKeys.indexOf(key);
  const total = options.transfers.reduce((sum, t) => sum + t.amount, 0n);
  const balance = (accountIndex: number, who: string, amount: bigint) => ({
    accountIndex,
    mint,
    owner: who,
    programId: LEGACY_TOKEN_PROGRAM,
    uiTokenAmount: { amount: amount.toString(), decimals: first?.decimals ?? 6, uiAmount: null, uiAmountString: "" },
  });
  return {
    slot: 1000,
    blockTime: options.blockTime === undefined ? NOW + 60 : options.blockTime,
    version: "legacy",
    transaction: {
      signatures: [options.signature],
      message: {
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: readonly.length },
        accountKeys,
        recentBlockhash: fakeAddress(1),
        instructions: options.transfers.map((t) => {
          const data = new Uint8Array(10);
          data[0] = 12; // TransferChecked
          new DataView(data.buffer).setBigUint64(1, t.amount, true);
          data[9] = t.decimals ?? 6;
          return {
            programIdIndex: index(LEGACY_TOKEN_PROGRAM),
            accounts: [index(source), index(mint), index(destination), 0, ...(t.references ?? [REFERENCE]).map(index)],
            data: base58(data),
          };
        }),
      },
    },
    meta: {
      err: options.err ?? null,
      innerInstructions: [],
      preTokenBalances: [balance(1, payer, 10n ** 12n), balance(2, owner, 5n)],
      postTokenBalances: [balance(1, payer, 10n ** 12n - total), balance(2, owner, 5n + total + (options.balanceError ?? 0n))],
    },
  };
}

/** A node whose answers can be changed during a test. */
export class FakeNode implements SolanaNode {
  readonly label: string;
  genesis = DEVNET_GENESIS;
  slot = 5000;
  down = false;
  signatures: SignatureInfo[] = [];
  transactions = new Map<string, unknown>();

  constructor(label: string) {
    this.label = label;
  }

  add(signature: string, transaction: unknown, confirmationStatus: SignatureInfo["confirmationStatus"] = "finalized") {
    this.signatures.push({ signature, err: null, confirmationStatus });
    if (confirmationStatus === "finalized") this.transactions.set(signature, transaction);
  }
  #answer<T>(value: T): Promise<T> {
    return this.down ? Promise.reject(new Error("down")) : Promise.resolve(value);
  }
  getGenesisHash() {
    return this.#answer(this.genesis);
  }
  getFinalizedSlot() {
    return this.#answer(this.slot);
  }
  getSignaturesForAddress(_address: string, options: { limit: number; before?: string }) {
    const start = options.before === undefined ? 0 : this.signatures.findIndex((s) => s.signature === options.before) + 1;
    return this.#answer(this.signatures.slice(start, start + options.limit));
  }
  getFinalizedTransaction(signature: string) {
    return this.#answer(this.transactions.get(signature) ?? null);
  }
}
