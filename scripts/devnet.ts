/** What the Devnet scripts share: the test accounts, sending, and synthetic bank deposits. */
import {
  AccountRole, address, appendTransactionMessageInstructions, createSolanaRpc, createTransactionMessage,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
  type Address, type Instruction,
} from "@solana/kit";
import { findAssociatedTokenPda, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { DEVNET_USDC_MINT, SolanaUsdcLookup, readAnchorWebhook, signAnchorBody } from "../src/index.ts";
import { testAccounts } from "./devnet-keys.ts";
import { devnetNodes } from "./nodes.ts";

export const mint = address(DEVNET_USDC_MINT);
export const rpc = createSolanaRpc("https://api.devnet.solana.com");
export const { customer, merchant } = await testAccounts();
export const usdcAccountOf = async (owner: Address) =>
  (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
const from = await usdcAccountOf(customer.address);
export const to = await usdcAccountOf(merchant.address);
export const lookup = new SolanaUsdcLookup({
  cluster: "devnet",
  nodes: devnetNodes,
  merchant: { owner: merchant.address, usdcTokenAccount: to },
});
export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function send(instructions: Instruction[]): Promise<string> {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(customer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();
  return getSignatureFromTransaction(signed);
}

export async function waitUntilFinal(signature: string): Promise<void> {
  for (let tries = 0; tries < 40; tries += 1) {
    const { value } = await rpc.getSignatureStatuses([signature as never]).send();
    if (value[0]?.err) throw new Error(`Failed on chain: ${signature}`);
    if (value[0]?.confirmationStatus === "finalized") return;
    await pause(2000);
  }
  throw new Error(`Not final after 80 seconds: ${signature}`);
}

export function syntheticDeposit(account: string, kobo: number, sessionId: string) {
  const secret = "synthetic-webhook-secret";
  const rawBody = JSON.stringify({
    data: { id: `synthetic-${sessionId}`, type: "payin.received" },
    included: [{
      id: `synthetic-payin-${sessionId}`,
      type: "PayIn",
      attributes: { amount: kobo, currency: "NGN", sessionId, status: "COMPLETED" },
      relationships: { reservedAccount: { data: { id: account, type: "ReservedAccount" } } },
    }],
  });
  const result = readAnchorWebhook({ rawBody, signature: signAnchorBody(rawBody, secret), secret });
  if (result.kind !== "payment") throw new Error(result.kind);
  return result.event;
}

/** A test USDC transfer from our customer account, with a Solana Pay reference if one is given. */
export function usdcTransfer(destination: Address, amount: bigint, reference?: Address): Instruction {
  const transfer = getTransferCheckedInstruction({
    source: from, mint, destination, authority: customer, amount, decimals: 6,
  });
  if (reference === undefined) return transfer;
  return { ...transfer, accounts: [...transfer.accounts, { address: reference, role: AccountRole.READONLY }] } as Instruction;
}
