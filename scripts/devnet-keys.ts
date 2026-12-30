/**
 * Throwaway Devnet accounts for the evidence run. The file lives outside this
 * repository and is never printed. Never send real money to these addresses.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";

const folder = join(homedir(), ".paeyme");
const file = join(folder, "solana-devnet-hybrid-keys.json");

export async function testAccounts() {
  if (!existsSync(file)) {
    mkdirSync(folder, { recursive: true });
    const seed = () => Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString("hex");
    writeFileSync(file, JSON.stringify({ customer: seed(), merchant: seed() }), { mode: 0o600, flag: "wx" });
  }
  const saved = JSON.parse(readFileSync(file, "utf8")) as { customer: string; merchant: string };
  const signer = (hex: string) => createKeyPairSignerFromPrivateKeyBytes(Buffer.from(hex, "hex"));
  return { customer: await signer(saved.customer), merchant: await signer(saved.merchant) };
}
