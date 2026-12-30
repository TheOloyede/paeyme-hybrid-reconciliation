/** Shows the test accounts' public addresses and Devnet balances. `--airdrop` asks for test SOL. */
import { address, createSolanaRpc, lamports } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { DEVNET_USDC_MINT } from "../src/index.ts";
import { testAccounts } from "./devnet-keys.ts";

const rpc = createSolanaRpc("https://api.devnet.solana.com");
const { customer, merchant } = await testAccounts();

if (process.argv.includes("--airdrop")) {
  try {
    console.log("airdrop", await rpc.requestAirdrop(customer.address, lamports(1_000_000_000n)).send());
  } catch (error) {
    console.log("airdrop refused:", error instanceof Error ? error.message : error);
  }
}
for (const [name, { address: owner }] of Object.entries({ customer, merchant })) {
  const [account] = await findAssociatedTokenPda({ owner, mint: address(DEVNET_USDC_MINT), tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const sol = (await rpc.getBalance(owner).send()).value;
  const usdc = await rpc.getTokenAccountBalance(account).send().then((r) => r.value.amount, () => "no account yet");
  console.log(`${name} ${owner}\n  lamports ${sol}, USDC base units ${usdc}`);
}
