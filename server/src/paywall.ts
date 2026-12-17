/**
 * x402-style paywall: payment verification against PolicyGuard events and the
 * Reflector SEP-40 premium signal (price, momentum, 1h volatility, freshness).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Account, BASE_FEE, Contract, Keypair, rpc, scValToNative, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, paymentProofMessage, REFLECTOR, rpcServer } from "../../agent/src/stellar.js";
import { DATA_DIR, MERCHANT, PRICE, MAX_PAYMENT_AGE_S, ACCEPTED_WASM_HASHES } from "./config.js";

// ---------------------------------------------------------------- PolicyGuard identity
const wasmCache = new Map<string, string>();

/**
 * sha256 of the contract's Wasm, or null if it can't be fetched (not a Wasm
 * contract, or a transient RPC error). Only successful lookups are cached, so
 * an RPC hiccup doesn't make a valid vault look foreign until restart.
 */
export async function wasmHashOf(contractId: string): Promise<string | null> {
  const cached = wasmCache.get(contractId);
  if (cached) return cached;
  try {
    const wasm = await rpcServer.getContractWasmByContractId(contractId);
    const hash = createHash("sha256").update(wasm).digest("hex");
    wasmCache.set(contractId, hash);
    return hash;
  } catch {
    return null;
  }
}

export async function isPolicyGuard(contractId: string, hashes = ACCEPTED_WASM_HASHES): Promise<boolean> {
  if (!StrKey.isValidContract(contractId)) return false;
  const h = await wasmHashOf(contractId);
  return h !== null && hashes.includes(h);
}

// ---------------------------------------------------------------- replay store
const STORE = `${DATA_DIR}/used-payments.json`;
const used: string[] = (() => {
  try {
    return JSON.parse(readFileSync(STORE, "utf8")) as string[];
  } catch {
    return [];
  }
})();
const usedSet = new Set(used);
const inFlight = new Set<string>();

export const isUsed = (h: string) => usedSet.has(h) || inFlight.has(h);
export const lastUsedPayment = () => used[used.length - 1];
export function claim(h: string) {
  inFlight.add(h);
}
export function release(h: string, consumed: boolean) {
  inFlight.delete(h);
  if (!consumed) return;
  usedSet.add(h);
  used.push(h);
  mkdirSync(dirname(STORE), { recursive: true });
  writeFileSync(STORE, JSON.stringify(used, null, 2));
}

// ---------------------------------------------------------------- verification
export class PaymentError extends Error {}

export type VerifiedPayment = {
  txHash: string;
  ledger: number;
  vault: string;
  agent: string;
  to: string;
  amount: string;
  sessionSpent: string;
  paidAtMs: string;
  ageSeconds: number;
};

/** True if `sigB64` is `agent`'s ed25519 signature over the payment proof message. */
function signedByAgent(agent: string, hash: string, sigB64: string | undefined): boolean {
  if (!sigB64 || !StrKey.isValidEd25519PublicKey(agent)) return false;
  try {
    return Keypair.fromPublicKey(agent).verify(Buffer.from(paymentProofMessage(hash)), Buffer.from(sigB64, "base64"));
  } catch {
    return false;
  }
}

export async function verifyPayment(hash: string, sigB64?: string): Promise<VerifiedPayment> {
  const tx = await rpcServer.getTransaction(hash);
  if (tx.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new PaymentError("Transaction not found on Stellar Testnet (yet)");
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new PaymentError("Transaction failed on-chain; no payment was made");

  const ageS = Math.floor(Date.now() / 1000) - tx.createdAt;
  if (ageS > MAX_PAYMENT_AGE_S) throw new PaymentError(`Payment is too old (${ageS}s > ${MAX_PAYMENT_AGE_S}s)`);

  let mismatch: string | undefined;
  for (const ev of tx.events.contractEventsXdr.flat()) {
    const id = ev.contractId?.value;
    if (!id) continue;
    const body = ev.body.v0;
    const topics = body.topics.map((t) => scValToNative(t));
    if (topics[0] !== "agent_payment") continue;
    const vault = StrKey.encodeContract(Buffer.from(id));
    // Any contract can emit an event named "agent_payment": only trust ours.
    if (!(await isPolicyGuard(vault))) continue;

    const [, agent, to] = topics as [string, string, string];
    const data = scValToNative(body.data) as { amount: bigint; spent: bigint; timestamp_ms: bigint };
    if (to !== MERCHANT) {
      mismatch = `Payment went to ${to}, expected ${MERCHANT}`;
      continue;
    }
    if (data.amount < PRICE) {
      mismatch = `Paid ${data.amount} stroops, price is ${PRICE}`;
      continue;
    }
    // Only the paying agent may redeem: a hash read off the ledger is not enough.
    if (!signedByAgent(agent, hash, sigB64)) {
      throw new PaymentError(
        "Missing or invalid X-Payment-Sig: the paying agent must sign 'orbitguard-x402:<tx hash>' (ed25519, base64)",
      );
    }
    return {
      txHash: hash,
      ledger: tx.ledger,
      vault,
      agent,
      to,
      amount: data.amount.toString(),
      sessionSpent: data.spent.toString(),
      paidAtMs: data.timestamp_ms.toString(),
      ageSeconds: ageS,
    };
  }
  throw new PaymentError(mismatch ?? "Transaction did not include a PolicyGuard.pay to this API");
}

// ---------------------------------------------------------------- oracle
export class OracleError extends Error {}

const XLM_ASSET = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XLM")]);

async function reflector(fn: string, ...args: xdr.ScVal[]): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(MERCHANT, "0"), { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(REFLECTOR).call(fn, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new OracleError(`Reflector ${fn}: ${sim.error}`);
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

type PriceData = { price: bigint; timestamp: bigint };
const toSeconds = (t: bigint) => Number(t > 10_000_000_000n ? t / 1000n : t);

/** Live XLM/USD telemetry from Reflector, refusing stale data. */
export async function premiumSignal() {
  const [decimals, resolution, history] = (await Promise.all([
    reflector("decimals"),
    reflector("resolution"),
    reflector("prices", XLM_ASSET, xdr.ScVal.scvU32(13)),
  ])) as [number, number, PriceData[] | undefined];
  if (!history?.length) throw new OracleError("Reflector returned no XLM history");

  const scale = 10 ** Number(decimals);
  const series = [...history]
    .map((p) => ({ t: toSeconds(p.timestamp), p: Number(p.price) / scale }))
    .sort((a, b) => a.t - b.t);
  const last = series[series.length - 1];
  const prev = series.length > 1 ? series[series.length - 2] : undefined;

  const nowS = Math.floor(Date.now() / 1000);
  const ageS = nowS - last.t;
  const resS = Number(resolution) > 10_000 ? Number(resolution) / 1000 : Number(resolution);
  const maxAgeS = 2 * resS;
  if (ageS > maxAgeS) throw new OracleError(`Oracle price is stale: ${ageS}s old (max ${maxAgeS}s)`);

  const rets = series.slice(1).map((x, i) => Math.log(x.p / series[i].p));
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length > 1 ? rets.length - 1 : 1));
  const volatility1hPct = rets.length ? sd * Math.sqrt(3600 / resS) * 100 : null;
  const changePct = prev ? ((last.p - prev.p) / prev.p) * 100 : null;
  const hi = Math.max(...series.map((s) => s.p));
  const lo = Math.min(...series.map((s) => s.p));
  const signal = changePct === null ? "HOLD" : changePct > 0.25 ? "BUY" : changePct < -0.25 ? "SELL" : "HOLD";

  return {
    pair: "XLM/USD",
    price: last.p,
    previousPrice: prev?.p ?? null,
    changePct,
    volatility1hPct,
    rangePct: ((hi - lo) / lo) * 100,
    signal,
    series,
    oracle: { name: "Reflector (SEP-40)", contractId: REFLECTOR, resolutionSeconds: resS },
    publishedAt: new Date(last.t * 1000).toISOString(),
    ageSeconds: ageS,
    maxAgeSeconds: maxAgeS,
    fresh: true,
  };
}
