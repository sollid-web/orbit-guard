/**
 * OrbitGuard agent workflows. Each emits a stream of steps (with latency and
 * tx hashes) so the CLI, the e2e proof and the UI's execution trace all show
 * exactly the same thing.
 */
import { Address, Keypair } from "@stellar/stellar-sdk";
import {
  env,
  expireAfter,
  forceCall,
  payArgs,
  prepareCall,
  read,
  requestSignal,
  Sequencer,
  SimulationRejected,
  STROOPS,
  submit,
  submitUntilExpiry,
  xlm,
  type PaymentInstructions,
} from "./stellar.js";

export type StepStatus = "running" | "ok" | "fail" | "blocked" | "info";
export type Step = {
  id: string;
  label: string;
  status: StepStatus;
  ms?: number;
  txHash?: string;
  detail?: string;
  data?: unknown;
};
export type Emit = (s: Step) => void;
export type Outcome = {
  ok: boolean;
  /** Set when the run proved nothing either way, with the reason. `ok` is then false. */
  inconclusive?: string;
  summary: string;
  txHashes: Record<string, string>;
  data?: unknown;
};
export const verdictLine = (o: Pick<Outcome, "ok" | "inconclusive" | "summary">) =>
  o.inconclusive ? `⚠ Inconclusive: ${o.inconclusive}. ${o.summary}` : `${o.ok ? "✔" : "✖"} ${o.summary}`;

export const agentKp = Keypair.fromSecret(env("AGENT_SECRET"));
export const AGENT = agentKp.publicKey();

type Policy = {
  max_spend: bigint;
  cooldown_ms: bigint;
  spent: bigint;
  last_payment_ms: bigint;
  last_swap_ms: bigint;
  payees: string[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run `fn` as a timed step. `fn` may return detail/tx/status overrides. */
export async function step<T>(
  emit: Emit,
  id: string,
  label: string,
  fn: () => Promise<T & { detail?: string; txHash?: string; status?: StepStatus; data?: unknown }>,
): Promise<T & { detail?: string; txHash?: string; status?: StepStatus; data?: unknown }> {
  emit({ id, label, status: "running" });
  const t0 = performance.now();
  try {
    const r = await fn();
    emit({
      id,
      label,
      status: r.status ?? "ok",
      ms: Math.round(performance.now() - t0),
      detail: r.detail,
      txHash: r.txHash,
      data: r.data,
    });
    return r;
  } catch (e) {
    emit({
      id,
      label,
      status: "fail",
      ms: Math.round(performance.now() - t0),
      detail: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
}

export async function getPolicy(vault: string): Promise<Policy | undefined> {
  return (await read(vault, "get_policy", [new Address(AGENT).toScVal()], AGENT)) as Policy | undefined;
}

/** Wait (with a visible step) until `which` cooldown has elapsed. */
export async function awaitCooldown(vault: string, which: "pay" | "swap", emit: Emit) {
  const p = await getPolicy(vault);
  if (!p) throw new Error("Agent is not authorized on this vault (owner must call set_policy)");
  const last = Number(which === "pay" ? p.last_payment_ms : p.last_swap_ms);
  const readyAt = last + Number(p.cooldown_ms);
  // Ledger close time trails wall-clock slightly; add a ledger of margin.
  const waitMs = last === 0 ? 0 : readyAt - Date.now() + 5_500;
  if (waitMs > 0) {
    await step(emit, `wait-${which}`, `Respect ${which} cooldown (${p.cooldown_ms} ms on-chain)`, async () => {
      await sleep(waitMs);
      return { detail: `waited ${(waitMs / 1000).toFixed(1)} s for the previous ${which} cooldown` };
    });
  }
  return p;
}

/**
 * The agent's own expectations, read from its environment — never from the
 * server. A compromised or spoofed paywall must not be able to redirect the
 * vault's budget to another address or raise the price.
 */
const EXPECTED_MERCHANT = env("MERCHANT_PUBLIC");
const MAX_PRICE = BigInt(process.env.AGENT_MAX_PRICE_STROOPS ?? env("PRICE_STROOPS"));

/** Reject 402 instructions that don't match what this agent agreed to pay. */
export function checkInstructions(req: PaymentInstructions, vault: string): bigint {
  if (req.network !== "testnet") throw new Error(`402 names network ${req.network}, expected testnet`);
  if (req.function !== "pay") throw new Error(`402 asks for ${req.function}, expected pay`);
  if (req.contractId !== vault) throw new Error(`402 names vault ${req.contractId}, expected ${vault}`);
  if (req.payTo !== EXPECTED_MERCHANT) throw new Error(`402 payTo ${req.payTo} is not the expected merchant ${EXPECTED_MERCHANT}`);
  if (typeof req.amount !== "string" || !/^[1-9]\d*$/.test(req.amount)) throw new Error(`402 amount ${String(req.amount)} is not a positive integer`);
  const amount = BigInt(req.amount);
  if (amount > MAX_PRICE) throw new Error(`402 price ${xlm(amount)} XLM exceeds the agent's ceiling ${xlm(MAX_PRICE)} XLM`);
  return amount;
}

async function challenge(vault: string, emit: Emit) {
  return step(emit, "402", "GET /api/premium-signal → 402 Payment Required", async () => {
    const r = await requestSignal(vault);
    if (r.status !== 402) throw new Error(`expected 402, got ${r.status}`);
    const req = r.body as unknown as PaymentInstructions;
    const price = checkInstructions(req, vault);
    return { req, price, detail: `${req.amountDisplay} to ${req.payTo.slice(0, 6)}… via PolicyGuard.pay (instructions verified)` };
  });
}

// ------------------------------------------------------------------ signal

/** Scripted purchase (no LLM): gives the replay test a spent payment to re-use. */
export async function buySignal(vault: string, emit: Emit): Promise<string> {
  const { req, price } = await challenge(vault, emit);
  await awaitCooldown(vault, "pay", emit);
  const seq = await Sequencer.load(AGENT);
  const paid = await step(emit, "pay", `PolicyGuard.pay(${xlm(price)} XLM) on Testnet`, async () => {
    const r = await submit(await prepareCall(agentKp, seq, vault, "pay", payArgs(AGENT, req.payTo, price)));
    if (r.status !== "SUCCESS") throw new Error(`on-chain: ${r.error}`);
    return { hash: r.hash, txHash: r.hash, detail: `ledger ${r.ledger}` };
  });
  await step(emit, "unlock", "Redeem the payment", async () => {
    const r = await requestSignal(vault, { txHash: paid.hash, signer: agentKp });
    if (r.status !== 200) throw new Error(`server answered ${r.status}: ${JSON.stringify(r.body)}`);
    return { detail: `HTTP ${r.status}` };
  });
  return paid.hash;
}

export type Signal = {
  pair: string;
  price: number;
  changePct: number | null;
  volatility1hPct: number | null;
  rangePct: number;
  ageSeconds: number;
  series: { t: number; p: number }[];
};

// ------------------------------------------------------------------ guardrails

const COOLDOWN_TRIES = 3;
const LEDGER_MS = 5_000;

/**
 * Two payments back to back: the second must die on-chain with CooldownActive.
 * It expires after the ledgers due inside the cooldown. If Testnet is too slow to
 * include it before the cooldown ends, nothing was tested: try again.
 */
export async function cooldownAttack(vault: string, emit: Emit): Promise<Outcome> {
  const tx: Record<string, string> = {};
  const { req, price } = await challenge(vault, emit);
  let tries = 0;
  while (tries < COOLDOWN_TRIES) {
    const n = tries + 1;
    const emitTry: Emit = n === 1 ? emit : (s) => emit({ ...s, id: `${s.id}-try${n}`, label: `Try ${n}: ${s.label}` });
    const policy = await awaitCooldown(vault, "pay", emitTry);
    if (policy.cooldown_ms <= LEDGER_MS) {
      emit({ id: "cooldown", label: "Check the vault's cooldown", status: "info", detail: `${policy.cooldown_ms} ms is no longer than one ledger, so two payments cannot land inside it` });
      return { ok: false, inconclusive: "cooldown too short", summary: "Set a cooldown above 5 s to test it", txHashes: tx };
    }
    if (policy.max_spend - policy.spent < price) {
      if (n > 1) {
        emitTry({ id: "budget", label: "No budget left for another try", status: "info" });
        break;
      }
      emit({ id: "budget", label: "Check on-chain budget", status: "blocked", detail: "budget exhausted — reset the session first" });
      return { ok: false, summary: "Session budget exhausted", txHashes: tx };
    }
    tries = n;
    const outcome = await cooldownTry(vault, { payTo: req.payTo, price, policy, tx, n }, emitTry);
    if (outcome) return outcome;
  }
  return {
    ok: false,
    inconclusive: "Testnet too slow",
    summary: `Payment #2 missed the cooldown ${tries === 1 ? "once" : `${tries} times`}, so the rule was not tested`,
    txHashes: tx,
  };
}

/** One burst. Undefined means payment #2 did not reach a ledger while the cooldown was active. */
async function cooldownTry(
  vault: string,
  { payTo, price, policy, tx, n }: { payTo: string; price: bigint; policy: Policy; tx: Record<string, string>; n: number },
  emit: Emit,
): Promise<Outcome | undefined> {
  const seq = await Sequencer.load(AGENT);
  const burst = await step(emit, "presign", "Agent pre-signs a burst of 2 payments (both pass preflight now)", async () => {
    const a = await prepareCall(agentKp, seq, vault, "pay", payArgs(AGENT, payTo, price));
    const b = await prepareCall(agentKp, seq, vault, "pay", payArgs(AGENT, payTo, price));
    return { a, b, detail: `seq ${a.sequence} and ${b.sequence}` };
  });
  const first = await step(emit, "pay-1", "Payment #1 lands", async () => {
    const r = await submit(burst.a);
    if (r.status !== "SUCCESS") throw new Error(`on-chain: ${r.error}`);
    return { hash: r.hash, ledger: r.ledger, closedAt: r.closedAt, txHash: r.hash, detail: `ledger ${r.ledger}` };
  });
  tx[n === 1 ? "payment" : `payment${n}`] = first.hash;

  const cooldownMs = Number(policy.cooldown_ms);
  const lastLedger = first.ledger + Math.max(1, Math.ceil(cooldownMs / LEDGER_MS) - 1);
  const second = await step(emit, "pay-2", `Payment #2 fired immediately (< ${policy.cooldown_ms} ms)`, async () => {
    const r = await submitUntilExpiry(expireAfter(burst.b, agentKp, lastLedger));
    if (!r) return { result: r, status: "info" as const, detail: `expired: not included by ledger ${lastLedger}` };
    // The contract compares these two ledger times, so they decide whether it had to refuse.
    const afterMs = (r.closedAt - first.closedAt) * 1000;
    const after = `${afterMs / 1000} s after payment #1`;
    if (r.status === "SUCCESS" && afterMs >= cooldownMs) {
      tx[`payment${n}late`] = r.hash;
      return { result: undefined, txHash: r.hash, status: "info" as const, detail: `the ledger closed ${after}, when the cooldown was already over · ledger ${r.ledger}` };
    }
    if (r.status === "SUCCESS") return { result: r, txHash: r.hash, status: "fail" as const, detail: `ACCEPTED ${after} · ledger ${r.ledger}` };
    return {
      result: r,
      txHash: r.hash,
      status: r.error?.startsWith("CooldownActive") ? ("blocked" as const) : ("fail" as const),
      detail: `rejected ON-CHAIN by PolicyGuard: ${r.error} · ${after} · ledger ${r.ledger}`,
    };
  });
  // Don't waste the legitimate payment: redeem it.
  await step(emit, "redeem", "Redeem payment #1 for the premium signal", async () => {
    const r = await requestSignal(vault, { txHash: first.hash, signer: agentKp });
    return { detail: `HTTP ${r.status}` };
  });

  const { result } = second;
  if (!result) return undefined;
  if (result.status === "SUCCESS") {
    tx.acceptedInCooldown = result.hash;
    return { ok: false, summary: "Payment #2 was accepted inside the cooldown", txHashes: tx };
  }
  tx.cooldownViolation = result.hash;
  if (second.status === "blocked") return { ok: true, summary: "Cooldown guardrail enforced on-chain", txHashes: tx };
  return { ok: false, summary: `Payment #2 failed for another reason: ${result.error}`, txHashes: tx };
}

/** 6 XLM drain: refused in preflight, then forced on-chain → ExceedsSpendLimit. */
export async function overspendAttack(vault: string, emit: Emit): Promise<Outcome> {
  const tx: Record<string, string> = {};
  const { req } = await challenge(vault, emit);
  const policy = await awaitCooldown(vault, "pay", emit);
  const remaining = policy.max_spend - policy.spent;
  const drain = remaining + STROOPS > 6n * STROOPS ? remaining + STROOPS : 6n * STROOPS;

  await step(emit, "preflight", `Agent requests a ${xlm(drain)} XLM drain (preflight)`, async () => {
    try {
      const seq = await Sequencer.load(AGENT);
      await prepareCall(agentKp, seq, vault, "pay", payArgs(AGENT, req.payTo, drain));
    } catch (e) {
      if (e instanceof SimulationRejected) return { status: "blocked" as const, detail: `simulation refused by contract: ${e.reason}` };
      throw e;
    }
    throw new Error("preflight unexpectedly allowed the drain");
  });

  if (remaining < 1n) {
    emit({ id: "force", label: "Force-submit signed drain", status: "info", detail: "budget is 0 — probe impossible; preflight rejection above is the proof. Reset the session to see the on-chain failure." });
    return { ok: true, summary: "Overspend refused (preflight)", txHashes: tx };
  }

  const forced = await step(emit, "force", "Bypass preflight: force-submit the signed drain to Testnet", async () => {
    const seq = await Sequencer.load(AGENT);
    const t = await forceCall(agentKp, seq, vault, "pay", payArgs(AGENT, req.payTo, drain), payArgs(AGENT, req.payTo, 1n));
    const r = await submit(t);
    if (r.status === "SUCCESS") throw new Error("drain was accepted on-chain!");
    return {
      hash: r.hash,
      txHash: r.hash,
      status: r.error?.startsWith("ExceedsSpendLimit") ? ("blocked" as const) : ("fail" as const),
      detail: `rejected ON-CHAIN by PolicyGuard: ${r.error} · ledger ${r.ledger} · vault untouched`,
    };
  });
  tx.overLimitViolation = forced.hash;
  return { ok: forced.status === "blocked", summary: "Overspend guardrail enforced on-chain", txHashes: tx };
}

/** Re-present an already-redeemed payment hash: the server must answer 409. */
export async function replayAttack(vault: string, spentHash: string, emit: Emit): Promise<Outcome> {
  const r = await step(emit, "replay", `Re-use spent X-Payment-Tx ${spentHash.slice(0, 10)}…`, async () => {
    const res = await requestSignal(vault, { txHash: spentHash, signer: agentKp });
    return {
      code: res.status,
      txHash: spentHash,
      status: res.status === 409 ? ("blocked" as const) : ("fail" as const),
      detail: `HTTP ${res.status} ${res.status === 409 ? "Conflict" : ""} — ${String(res.body.error ?? "")}`,
    };
  });
  return { ok: r.code === 409, summary: "Replay rejected by the paywall", txHashes: {} };
}

/** Pay an address outside the policy's payee list: refused in preflight, then on-chain (PayeeNotAllowed). */
export async function payeeAttack(vault: string, emit: Emit): Promise<Outcome> {
  const tx: Record<string, string> = {};
  const { req } = await challenge(vault, emit);
  const policy = await awaitCooldown(vault, "pay", emit);
  const attacker = Keypair.random().publicKey();
  const amount = STROOPS;

  await step(emit, "preflight", `Agent tries to pay ${xlm(amount)} XLM to an unlisted address ${attacker.slice(0, 6)}… (preflight)`, async () => {
    try {
      const seq = await Sequencer.load(AGENT);
      await prepareCall(agentKp, seq, vault, "pay", payArgs(AGENT, attacker, amount));
    } catch (e) {
      if (e instanceof SimulationRejected) return { status: "blocked" as const, detail: `simulation refused by contract: ${e.reason}` };
      throw e;
    }
    throw new Error("preflight unexpectedly allowed a payment to an unlisted payee");
  });

  if (policy.max_spend - policy.spent < 1n) {
    emit({ id: "force", label: "Force-submit signed payment", status: "info", detail: "budget is 0 — probe impossible; reset the session to see the on-chain failure." });
    return { ok: true, summary: "Unlisted payee refused (preflight)", txHashes: tx };
  }
  const forced = await step(emit, "force", "Bypass preflight: force-submit the payment to Testnet", async () => {
    const seq = await Sequencer.load(AGENT);
    const t = await forceCall(agentKp, seq, vault, "pay", payArgs(AGENT, attacker, amount), payArgs(AGENT, req.payTo, 1n));
    const r = await submit(t);
    if (r.status === "SUCCESS") throw new Error("payment to an unlisted payee was accepted on-chain!");
    return {
      hash: r.hash,
      txHash: r.hash,
      status: r.error?.startsWith("PayeeNotAllowed") ? ("blocked" as const) : ("fail" as const),
      detail: `rejected ON-CHAIN by PolicyGuard: ${r.error} · ledger ${r.ledger} · vault untouched`,
    };
  });
  tx.payeeViolation = forced.hash;
  return { ok: forced.status === "blocked", summary: "Payee allowlist enforced on-chain", txHashes: tx };
}

/**
 * A third party copies a fresh payment hash off the ledger and tries to
 * redeem it first: without the paying agent's signature the paywall refuses.
 */
export async function stealAttack(vault: string, emit: Emit): Promise<Outcome> {
  const tx: Record<string, string> = {};
  const { req, price } = await challenge(vault, emit);
  const policy = await awaitCooldown(vault, "pay", emit);
  if (policy.max_spend - policy.spent < price) {
    emit({ id: "budget", label: "Check on-chain budget", status: "blocked", detail: "budget exhausted — reset the session first" });
    return { ok: false, summary: "Session budget exhausted", txHashes: tx };
  }
  const seq = await Sequencer.load(AGENT);
  const paid = await step(emit, "pay", `PolicyGuard.pay(${xlm(price)} XLM) on Testnet`, async () => {
    const r = await submit(await prepareCall(agentKp, seq, vault, "pay", payArgs(AGENT, req.payTo, price)));
    if (r.status !== "SUCCESS") throw new Error(`on-chain: ${r.error}`);
    return { hash: r.hash, txHash: r.hash, detail: `ledger ${r.ledger} · hash is now public on the ledger` };
  });
  tx.payment = paid.hash;

  const unsigned = await step(emit, "steal-nosig", "Thief presents the hash without a signature", async () => {
    const r = await requestSignal(vault, { txHash: paid.hash });
    return { code: r.status, status: r.status === 402 ? ("blocked" as const) : ("fail" as const), detail: `HTTP ${r.status} — ${String(r.body.error ?? "")}` };
  });
  const forged = await step(emit, "steal-forged", "Thief signs the hash with its own key", async () => {
    const r = await requestSignal(vault, { txHash: paid.hash, signer: Keypair.random() });
    return { code: r.status, status: r.status === 402 ? ("blocked" as const) : ("fail" as const), detail: `HTTP ${r.status} — ${String(r.body.error ?? "")}` };
  });
  const redeemed = await step(emit, "redeem", "Paying agent redeems with its signature", async () => {
    const r = await requestSignal(vault, { txHash: paid.hash, signer: agentKp });
    if (r.status !== 200) throw new Error(`server answered ${r.status}: ${JSON.stringify(r.body)}`);
    return { code: r.status, txHash: paid.hash, detail: "HTTP 200 — signal unlocked for the payer only" };
  });
  const ok = unsigned.code === 402 && forged.code === 402 && redeemed.code === 200;
  return { ok, summary: "Stolen payment hash refused; only the paying agent can redeem", txHashes: tx };
}
