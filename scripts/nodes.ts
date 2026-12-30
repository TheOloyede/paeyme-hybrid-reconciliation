import { HttpSolanaNode } from "../src/index.ts";

/** Public Devnet nodes run by different operators. None needs a key. */
export const devnetNodes = [
  new HttpSolanaNode({ label: "Solana public (api.devnet.solana.com)", url: "https://api.devnet.solana.com" }),
  new HttpSolanaNode({ label: "Triton public (devnet.rpcpool.com)", url: "https://devnet.rpcpool.com" }),
  new HttpSolanaNode({ label: "OnFinality public", url: "https://solana-devnet.api.onfinality.io/public" }),
];
