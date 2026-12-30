import type { FxQuote, InconclusiveReason, LookupReport, RejectionReason, SolanaCluster, SolanaUsdcEvent } from "../types.ts";
import type { SolanaNode } from "./rpc.ts";
import { DEVNET_USDC_MINT, verifyTransaction, type MerchantAccount } from "./verify.ts";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const PAGE_SIZE = 1000;
const MAX_PAGES = 3;
/** About one minute of slots. A node further behind the best one is not trusted to say "nothing here". */
const MAX_SLOTS_BEHIND = 150;

export interface SolanaLookupConfig {
  readonly cluster: SolanaCluster;
  /** Use at least two nodes run by different operators. All are asked. */
  readonly nodes: readonly SolanaNode[];
  readonly merchant: MerchantAccount;
  /** Needed on localnet. On devnet it is always Circle's test USDC. */
  readonly usdcMint?: string;
}

/** Looks for payments against a quote. Reads only: it has no key and sends nothing. */
export class SolanaUsdcLookup {
  readonly #config: SolanaLookupConfig;
  readonly #mint: string;
  /** Nodes already shown to be on the right network. It never changes for a node. */
  readonly #rightNetwork = new WeakSet<SolanaNode>();

  constructor(config: SolanaLookupConfig) {
    if (config.cluster !== "devnet" && config.cluster !== "localnet") throw new Error("Test networks only");
    if (config.nodes.length === 0) throw new Error("At least one node is required");
    if (config.cluster === "devnet" && config.usdcMint !== undefined && config.usdcMint !== DEVNET_USDC_MINT) {
      throw new Error("On devnet only Circle's test USDC is accepted");
    }
    const mint = config.cluster === "devnet" ? DEVNET_USDC_MINT : config.usdcMint;
    if (mint === undefined) throw new Error("usdcMint is required on localnet");
    this.#config = config;
    this.#mint = mint;
  }

  /**
   * @param knownSignatures signatures to check as well: ones the customer gave
   * you, and `reconciler.pendingSignatures(quoteId)`.
   */
  async find(quote: FxQuote, knownSignatures: readonly string[] = []): Promise<LookupReport> {
    if (knownSignatures.some((signature) => !SIGNATURE.test(signature))) throw new Error("Not a Solana signature");
    const nodes = await this.#usableNodes();
    const found = new Map<string, { finalized: boolean }>();
    for (const signature of knownSignatures) found.set(signature, { finalized: false });

    let answered = 0;
    let truncated = false;
    await Promise.all(
      nodes.map(async (node) => {
        try {
          const list = await listSignatures(node, quote.reference);
          answered += 1;
          truncated ||= list.truncated;
          for (const { signature, confirmationStatus } of list.signatures) {
            const finalized = confirmationStatus === "finalized" || found.get(signature)?.finalized === true;
            found.set(signature, { finalized });
          }
        } catch {
          // Counted as no answer. Another node may still have one.
        }
      }),
    );

    const payments: SolanaUsdcEvent[] = [];
    const inconclusive: { key: string; reason: InconclusiveReason }[] = [];
    const rejected: { signature: string; reason: RejectionReason }[] = [];
    if (answered === 0) inconclusive.push({ key: "lookup", reason: "nodes_unavailable" });
    else if (truncated) inconclusive.push({ key: "lookup", reason: "too_many_signatures" });

    for (const [signature, { finalized }] of found) {
      const listed = finalized || !knownSignatures.includes(signature);
      const verdict = await this.#check(nodes, signature, quote);
      if (verdict === null) {
        inconclusive.push({
          key: signature,
          reason: listed && !finalized ? "awaiting_finality" : "transaction_not_available",
        });
      } else if (verdict.kind === "payments") payments.push(...verdict.payments);
      else if (verdict.kind === "rejected") rejected.push({ signature, reason: verdict.reason });
      else inconclusive.push({ key: signature, reason: verdict.reason });
    }
    return { quoteId: quote.quoteId, payments, inconclusive, rejected };
  }

  /** Asks each node in turn for a transaction. Null means no node had it finalized. */
  async #check(nodes: readonly SolanaNode[], signature: string, quote: FxQuote) {
    for (const node of nodes) {
      let transaction: unknown;
      try {
        transaction = await node.getFinalizedTransaction(signature);
      } catch {
        continue;
      }
      if (transaction === null || transaction === undefined) continue;
      return verifyTransaction({
        transaction,
        signature,
        node: node.label,
        cluster: this.#config.cluster,
        usdcMint: this.#mint,
        merchant: this.#config.merchant,
        quote,
      });
    }
    return null;
  }

  /** Nodes on the right network that are not lagging behind the others. */
  async #usableNodes(): Promise<readonly SolanaNode[]> {
    const checked = await Promise.all(
      this.#config.nodes.map(async (node) => {
        try {
          if (!this.#rightNetwork.has(node)) {
            const genesis = await node.getGenesisHash();
            const right =
              this.#config.cluster === "devnet"
                ? genesis === DEVNET_GENESIS
                : genesis !== DEVNET_GENESIS && genesis !== MAINNET_GENESIS;
            if (!right) return null;
            this.#rightNetwork.add(node);
          }
          return { node, slot: await node.getFinalizedSlot() };
        } catch {
          return null;
        }
      }),
    );
    const answering = checked.filter((item) => item !== null);
    const best = Math.max(...answering.map((item) => item.slot));
    return answering.filter((item) => item.slot >= best - MAX_SLOTS_BEHIND).map((item) => item.node);
  }
}

async function listSignatures(node: SolanaNode, reference: string) {
  const signatures = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = await node.getSignaturesForAddress(reference, {
      limit: PAGE_SIZE,
      ...(before === undefined ? {} : { before }),
    });
    signatures.push(...batch);
    before = batch.at(-1)?.signature;
    if (batch.length < PAGE_SIZE) return { signatures, truncated: false };
  }
  return { signatures, truncated: true };
}
