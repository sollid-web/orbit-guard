/**
 * OrbitGuard server.
 *
 *   GET  /api/premium-signal          x402-style paywall (402 → X-Payment-Tx → data)
 *   GET  /api/config                  public deployment config for the app
 *   GET  /api/audit                   verified proof + live audit log
 *   POST /api/control/:action         agent bench (NDJSON stream):
 *                                     cycle | attack | cooldown | overspend | payee | steal | replay | reset | withdraw
 *                                     rob-ai | rob | signed-buy | signed-twice (on a SignedVault)
 *   POST /api/signed-vaults           deploy a SignedVault for an owner
 *   POST /api/vaults                  deploy a PolicyGuard vault for an owner
 *   POST /api/relay                   fee-sponsoring relayer (smart-account-kit)
 */
import { existsSync, readFileSync } from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import { StrKey } from "@stellar/stellar-sdk";
import { AGENT } from "../../agent/src/core.js";
import { AGENT_MODEL, AGENT_NAME, ATTACKER, LLM_PROVIDER, llmConfigured, MAX_PROMPT_CHARS } from "../../agent/src/llm.js";
import {
  DEMO_VAULT,
  NETWORK_PASSPHRASE,
  QUOTE_TOKEN,
  REFLECTOR,
  ROUTER,
  RPC_URL,
  rpcServer,
  TOKEN,
} from "../../agent/src/stellar.js";
import {
  ACCEPTED_WASM_HASHES,
  MAX_PAYMENT_AGE_S,
  MERCHANT,
  ownerKp,
  PORT,
  POLICY_GUARD_WASM_HASH,
  PRICE,
  relayerKp,
  ROOT,
  SIGNED_DEMO_VAULT,
  SIGNED_VAULT_WASM_HASH,
  SMART_ACCOUNT_WASM_HASH,
  TRUST_PROXY,
  WEBAUTHN_VERIFIER_ID,
} from "./config.js";
import { auditLog, deployVault, handleControl } from "./control.js";
import { deploySignedVault } from "./signed.js";
import {
  claim,
  isUsed,
  OracleError,
  PaymentError,
  premiumSignal,
  release,
  verifyPayment,
} from "./paywall.js";
import { relay, RelayRefused } from "./relayer.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", TRUST_PROXY);
app.use(express.json({ limit: "256kb" }));

// CORS: the app runs on another port (and may be hosted elsewhere).
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Payment-Tx, X-Payment-Sig, X-Client-Name, X-Client-Version");
  res.setHeader("Access-Control-Expose-Headers", "X-Payment-Required");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Tiny per-IP rate limiter for endpoints that spend server-held testnet XLM.
const hits = new Map<string, number[]>();
setInterval(() => {
  const cutoff = Date.now() - 3_600_000; // longest window in use
  for (const [k, v] of hits) if ((v.at(-1) ?? 0) < cutoff) hits.delete(k);
}, 600_000).unref();
const limit = (max: number, windowMs: number) => (req: Request, res: Response, next: NextFunction) => {
  // The window is part of the key: one route can carry a short and a long limit.
  const key = `${windowMs}:${req.path}:${req.ip}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) return res.status(429).json({ success: false, error: "Rate limited, try again shortly" });
  recent.push(now);
  hits.set(key, recent);
  next();
};

// ---------------------------------------------------------------- public info
app.get("/health", async (_req, res) => {
  try {
    const ledger = await rpcServer.getLatestLedger();
    res.json({ ok: true, ledger: ledger.sequence, demoVault: DEMO_VAULT });
  } catch (e) {
    res.status(503).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

app.get("/api/config", (_req, res) => {
  res.json({
    network: "testnet",
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    demoVault: DEMO_VAULT,
    demoOwner: ownerKp.publicKey(),
    agent: AGENT,
    merchant: MERCHANT,
    attacker: ATTACKER,
    llm: { enabled: llmConfigured(), provider: LLM_PROVIDER ?? null, model: AGENT_MODEL, name: AGENT_NAME, maxPromptChars: MAX_PROMPT_CHARS },
    relayer: relayerKp.publicKey(),
    priceStroops: PRICE.toString(),
    policyGuardWasmHash: POLICY_GUARD_WASM_HASH,
    signed: SIGNED_VAULT_WASM_HASH ? { wasmHash: SIGNED_VAULT_WASM_HASH, demoVault: SIGNED_DEMO_VAULT ?? null } : null,
    token: TOKEN,
    quoteToken: QUOTE_TOKEN,
    router: ROUTER,
    reflector: REFLECTOR,
    smartAccount: { accountWasmHash: SMART_ACCOUNT_WASM_HASH, webauthnVerifierAddress: WEBAUTHN_VERIFIER_ID },
  });
});

app.get("/api/audit", (_req, res) => {
  let proof: unknown = null;
  try {
    proof = JSON.parse(readFileSync(`${ROOT}/testnet-proof.json`, "utf8"));
  } catch {}
  res.json({ proof, live: auditLog() });
});

// ---------------------------------------------------------------- paywall
function paymentRequired(res: Response, vault: string, error?: string) {
  const body = {
    error: error ?? "Payment Required",
    network: "testnet",
    networkPassphrase: NETWORK_PASSPHRASE,
    contractId: vault,
    acceptedWasmHashes: ACCEPTED_WASM_HASHES,
    function: "pay",
    payTo: MERCHANT,
    asset: TOKEN,
    amount: PRICE.toString(),
    amountDisplay: `${Number(PRICE) / 1e7} XLM`,
    maxPaymentAgeSeconds: MAX_PAYMENT_AGE_S,
    proofMessage: "orbitguard-x402:<tx hash>",
    instructions:
      "Invoke pay(agent, payTo, amount) on a PolicyGuard vault on Stellar Testnet (payTo must be in the agent's payee list), then retry with headers X-Payment-Tx: <tx hash> and X-Payment-Sig: <base64 ed25519 signature by the agent over proofMessage>.",
  };
  res.setHeader("X-Payment-Required", Buffer.from(JSON.stringify(body)).toString("base64"));
  res.status(402).json(body);
}

app.get("/api/premium-signal", async (req: Request, res: Response) => {
  const vault = typeof req.query.vault === "string" && StrKey.isValidContract(req.query.vault) ? req.query.vault : DEMO_VAULT;
  const hash = req.header("X-Payment-Tx")?.trim().toLowerCase();
  if (!hash) return paymentRequired(res, vault);
  if (!/^[0-9a-f]{64}$/.test(hash)) return paymentRequired(res, vault, "Malformed X-Payment-Tx");
  if (isUsed(hash)) return res.status(409).json({ error: "Payment already used (replay rejected)", txHash: hash });

  claim(hash);
  let consumed = false;
  try {
    const payment = await verifyPayment(hash, req.header("X-Payment-Sig")?.trim());
    const data = await premiumSignal(); // before consuming: an oracle outage must not burn a payment
    consumed = true;
    console.log(`[x402] ${payment.amount} stroops from vault ${payment.vault} tx=${hash}`);
    res.json({ data, payment: { ...payment, explorer: `https://stellar.expert/explorer/testnet/tx/${hash}` } });
  } catch (e) {
    if (e instanceof PaymentError) return paymentRequired(res, vault, e.message);
    if (e instanceof OracleError) return res.status(503).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: "Verification error" });
  } finally {
    release(hash, consumed);
  }
});

// ---------------------------------------------------------------- agent bench
// Every run costs testnet fees, and the AI ones cost real API credit.
app.post(["/api/control/attack", "/api/control/cycle", "/api/control/rob-ai"], limit(8, 600_000));
app.post("/api/control/:action", limit(6, 60_000), (req, res) => {
  handleControl(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: String(e) });
    else res.end();
  });
});

// ---------------------------------------------------------------- vault factory
app.post(["/api/vaults", "/api/signed-vaults"], limit(5, 3_600_000), async (req: Request, res: Response) => {
  const owner = String((req.body as { owner?: string } | undefined)?.owner ?? "");
  if (!StrKey.isValidEd25519PublicKey(owner) && !StrKey.isValidContract(owner)) {
    return res.status(400).json({ error: "owner must be a G… account or C… smart account" });
  }
  // A vault owned by a server-held key could be controlled through the relayer.
  if ([relayerKp.publicKey(), ownerKp.publicKey(), AGENT].includes(owner)) {
    return res.status(400).json({ error: "owner cannot be one of the server's own keys" });
  }
  try {
    const out = await (req.path === "/api/signed-vaults" ? deploySignedVault(owner) : deployVault(owner));
    console.log(`[vaults] deployed ${out.contractId} for ${owner}`);
    res.json(out);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// ---------------------------------------------------------------- relayer
app.post("/api/relay", limit(30, 3_600_000), async (req: Request, res: Response) => {
  const body = req.body as { func?: string; auth?: string[]; xdr?: string };
  if (body.xdr) return res.status(400).json({ success: false, error: "Fee-bump ({xdr}) relaying is not supported" });
  if (!body.func) return res.status(400).json({ success: false, error: "Missing func" });
  try {
    const out = await relay(body.func, body.auth ?? []);
    console.log(`[relay] ${out.purpose} ${out.hash}`);
    res.json({ success: true, data: out });
  } catch (e) {
    const status = e instanceof RelayRefused ? 403 : 500;
    res.status(status).json({ success: false, error: e instanceof Error ? e.message : String(e) });
  }
});

// ---------------------------------------------------------------- built app (single-service hosting)
const DIST = `${ROOT}/app/dist`;
app.use("/api", (_req, res) => void res.status(404).json({ error: "Not found" }));
if (existsSync(`${DIST}/index.html`)) {
  app.use("/assets", express.static(`${DIST}/assets`, { immutable: true, maxAge: "1y", fallthrough: false }));
  app.use(express.static(DIST));
}

app.listen(PORT, () => {
  console.log(`OrbitGuard server  http://localhost:${PORT}`);
  console.log(`  demo vault ${DEMO_VAULT}  agent ${AGENT}  relayer ${relayerKp.publicKey()}`);
});
