export interface SignatureInfo {
  readonly signature: string;
  readonly err: unknown;
  readonly confirmationStatus: "processed" | "confirmed" | "finalized" | null;
}

/** One Solana node. Every method throws if the node gives no usable answer. */
export interface SolanaNode {
  /** Shown in evidence, so keep API keys out of it. */
  readonly label: string;
  getGenesisHash(): Promise<string>;
  getFinalizedSlot(): Promise<number>;
  getSignaturesForAddress(address: string, options: { limit: number; before?: string }): Promise<readonly SignatureInfo[]>;
  /** The finalized transaction as raw JSON, or null if this node does not have it. */
  getFinalizedTransaction(signature: string): Promise<unknown>;
}

export class HttpSolanaNode implements SolanaNode {
  readonly label: string;
  readonly #url: string;
  readonly #timeoutMs: number;

  constructor(options: { readonly label: string; readonly url: string; readonly timeoutMs?: number }) {
    this.label = options.label;
    this.#url = options.url;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
  }

  async getGenesisHash(): Promise<string> {
    const result = await this.#call("getGenesisHash", []);
    if (typeof result !== "string") throw new Error(`${this.label}: unexpected genesis hash`);
    return result;
  }

  async getFinalizedSlot(): Promise<number> {
    const result = await this.#call("getSlot", [{ commitment: "finalized" }]);
    if (typeof result !== "number") throw new Error(`${this.label}: unexpected slot`);
    return result;
  }

  async getSignaturesForAddress(address: string, options: { limit: number; before?: string }) {
    const result = await this.#call("getSignaturesForAddress", [address, { ...options, commitment: "confirmed" }]);
    if (!Array.isArray(result) || !result.every((item) => typeof item?.signature === "string")) {
      throw new Error(`${this.label}: unexpected signature list`);
    }
    return result as SignatureInfo[];
  }

  async getFinalizedTransaction(signature: string): Promise<unknown> {
    return this.#call("getTransaction", [
      signature,
      { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 0 },
    ]);
  }

  async #call(method: string, params: readonly unknown[]): Promise<unknown> {
    // Errors carry the label and never the URL, which may hold an API key.
    let body: unknown;
    try {
      const response = await fetch(this.#url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      body = await response.json();
    } catch (error) {
      const reason = error instanceof Error && /^HTTP \d+$/.test(error.message) ? error.message : "no answer";
      throw new Error(`${this.label}: ${method} failed (${reason})`);
    }
    if (typeof body !== "object" || body === null || !("result" in body)) {
      throw new Error(`${this.label}: ${method} returned an error`);
    }
    return body.result;
  }
}
