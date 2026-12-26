import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { env } from "../../agent/src/stellar.js";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");
export const DATA_DIR = resolve(here, "../.data");

/** Hosting platforms assign PORT; SERVER_PORT is the local setting. */
export const PORT = Number(process.env.PORT ?? process.env.SERVER_PORT ?? 4021);
export const MERCHANT = env("MERCHANT_PUBLIC");
export const PRICE = BigInt(env("PRICE_STROOPS"));
export const MAX_PAYMENT_AGE_S = Number(process.env.MAX_PAYMENT_AGE_S ?? 300);

/** Current PolicyGuard build (has `swap`); new vaults are deployed from it. */
export const POLICY_GUARD_WASM_HASH = env("POLICY_GUARD_WASM_HASH");
/** Builds whose `agent_payment` events the paywall accepts (v1 to v3). */
export const ACCEPTED_WASM_HASHES = (process.env.POLICY_GUARD_ACCEPTED_WASM_HASHES ?? POLICY_GUARD_WASM_HASH)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/** SignedVault build and demo vault. Without them the app has no signed-payments page. */
export const SIGNED_VAULT_WASM_HASH = process.env.SIGNED_VAULT_WASM_HASH || undefined;
export const SIGNED_DEMO_VAULT = (SIGNED_VAULT_WASM_HASH && process.env.SIGNED_VAULT_CONTRACT_ID) || undefined;
if (SIGNED_VAULT_WASM_HASH) ACCEPTED_WASM_HASHES.push(SIGNED_VAULT_WASM_HASH);

/** Smart-account build the relayer will sponsor deployments for. */
export const SMART_ACCOUNT_WASM_HASH = env("SMART_ACCOUNT_WASM_HASH");
export const WEBAUTHN_VERIFIER_ID = env("WEBAUTHN_VERIFIER_ID");

export const ownerKp = Keypair.fromSecret(env("DEPLOYER_SECRET"));
export const relayerKp = Keypair.fromSecret(env("RELAYER_SECRET"));

export const DEFAULT_POLICY = { maxSpend: 5n * 10_000_000n, cooldownMs: 10_000n };

// --- public demo limits
export const LLM_DAILY_RUNS = Number(process.env.LLM_DAILY_RUNS ?? 300);
/** Runs allowed to wait for the single agent account before new ones are turned away. */
export const MAX_QUEUE = 4;
/** Number of reverse proxies in front of the server, so rate limits see the visitor's IP. */
export const TRUST_PROXY = Number(process.env.TRUST_PROXY ?? 0);
