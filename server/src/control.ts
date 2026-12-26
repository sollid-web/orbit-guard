/**
 * Server-bridged agent bench: runs agent workflows on Testnet and streams each
 * step to the browser as NDJSON. One run at a time (the agent has a single
 * sequence number); results are appended to a persistent audit log.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Request, Response } from "express";
import { Address, contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  AGENT,
  buySignal,
  cooldownAttack,
  getPolicy,
  overspendAttack,
  payeeAttack,
  replayAttack,
  stealAttack,
  type Emit,
  type Outcome,
  type Step,
} from "../../agent/src/core.js";
import { llmConfigured, LlmUnavailable, MAX_PROMPT_CHARS, runAgent, type AgentJob, type AttackMode } from "../../agent/src/llm.js";
import { robWithAi } from "../../agent/src/signed-llm.js";
import {
  DEMO_VAULT,
  NETWORK_PASSPHRASE,
  payArgs,
  prepareCall,
  QUOTE_TOKEN,
  read,
  REFLECTOR,
  ROUTER,
  RPC_URL,
  Sequencer,
  submit,
  TOKEN,
  warmProbe,
} from "../../agent/src/stellar.js";
import { DATA_DIR, DEFAULT_POLICY, LLM_DAILY_RUNS, MAX_QUEUE, MERCHANT, ownerKp, POLICY_GUARD_WASM_HASH, relayerKp, SIGNED_DEMO_VAULT, SIGNED_VAULT_WASM_HASH } from "./config.js";
import { isPolicyGuard, lastUsedPayment } from "./paywall.js";
import { prepareSignedDemo, SIGNED_ACTIONS } from "./signed.js";

// ---------------------------------------------------------------- audit log
export type AuditEntry = {
  id: string;
  ts: string;
  action: string;
  vault: string;
  ok: boolean;
  inconclusive?: string;
  summary: string;
  txHashes: Record<string, string>;
  steps: Step[];
};
const AUDIT = `${DATA_DIR}/audit.json`;
const audit: AuditEntry[] = (() => {
  try {
    return JSON.parse(readFileSync(AUDIT, "utf8")) as AuditEntry[];
  } catch {
    return [];
  }
})();
export const auditLog = () => audit;
function record(e: AuditEntry) {
  audit.unshift(e);
  audit.length = Math.min(audit.length, 200);
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(AUDIT, JSON.stringify(audit, null, 2));
}

// ---------------------------------------------------------------- mutex
let queue: Promise<unknown> = Promise.resolve();
let busy = false;
let waiting = 0;
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  waiting++;
  const run = queue.then(async () => {
    waiting--;
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---------------------------------------------------------------- owner reset (demo vault only)
async function resetDemoSession(emit: Emit): Promise<Outcome> {
  const txHashes: Record<string, string> = {};
  const seq = await Sequencer.load(ownerKp.publicKey());
  const bal = (await read(TOKEN, "balance", [new Address(DEMO_VAULT).toScVal()], AGENT)) as bigint;
  if (bal < 15n * 10_000_000n) {
    emit({ id: "topup", label: "Top up demo vault", status: "running" });
    const amount = 25n * 10_000_000n - bal;
    const r = await submit(
      await prepareCall(ownerKp, seq, TOKEN, "transfer", [
        new Address(ownerKp.publicKey()).toScVal(),
        new Address(DEMO_VAULT).toScVal(),
        nativeToScVal(amount, { type: "i128" }),
      ]),
    );
    txHashes.topUp = r.hash;
    emit({ id: "topup", label: "Top up demo vault", status: r.status === "SUCCESS" ? "ok" : "fail", txHash: r.hash, detail: `+${Number(amount) / 1e7} XLM` });
  }
  const label = "Owner set_policy(agent, 5 XLM, 10 000 ms, payees = [merchant])";
  emit({ id: "reset", label, status: "running" });
  const r = await submit(
    await prepareCall(ownerKp, seq, DEMO_VAULT, "set_policy", [
      new Address(AGENT).toScVal(),
      nativeToScVal(DEFAULT_POLICY.maxSpend, { type: "i128" }),
      nativeToScVal(DEFAULT_POLICY.cooldownMs, { type: "u64" }),
      xdr.ScVal.scvVec([new Address(MERCHANT).toScVal()]),
    ]),
  );
  txHashes.setPolicy = r.hash;
  emit({ id: "reset", label, status: r.status === "SUCCESS" ? "ok" : "fail", txHash: r.hash, detail: "fresh session: spent = 0, only the x402 merchant is payable" });
  return { ok: r.status === "SUCCESS", summary: "Demo session reset by demo owner", txHashes };
}

/** A public demo must never be stuck on a spent budget: renew the session when it runs low. */
const MIN_SESSION_BUDGET = 3n * 10_000_000n;
async function ensureDemoSession(emit: Emit) {
  const p = await getPolicy(DEMO_VAULT);
  if (p && p.max_spend - p.spent >= MIN_SESSION_BUDGET) return;
  emit({ id: "auto-reset", label: "Demo budget is low: the owner renews the session first", status: "info" });
  const r = await resetDemoSession(emit);
  if (!r.ok) throw new Error("could not renew the demo session");
}

// ---------------------------------------------------------------- LLM budget
let llmDay = "";
let llmRuns = 0;
/** Counts one run against today's allowance; false once it is used up. */
function takeLlmRun(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== llmDay) [llmDay, llmRuns] = [today, 0];
  if (llmRuns >= LLM_DAILY_RUNS) return false;
  llmRuns++;
  return true;
}

// ---------------------------------------------------------------- owner withdraw (demo vault only)
async function demoWithdraw(emit: Emit): Promise<Outcome> {
  const amount = 1_000_000n; // 0.1 XLM back to the demo owner
  const label = "Owner withdraw(XLM, owner, 0.1 XLM)";
  emit({ id: "withdraw", label, status: "running" });
  const seq = await Sequencer.load(ownerKp.publicKey());
  const r = await submit(
    await prepareCall(ownerKp, seq, DEMO_VAULT, "withdraw", [
      new Address(TOKEN).toScVal(),
      new Address(ownerKp.publicKey()).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ]),
  );
  emit({ id: "withdraw", label, status: r.status === "SUCCESS" ? "ok" : "fail", txHash: r.hash, detail: r.error ?? "owner can always recover vault funds" });
  return { ok: r.status === "SUCCESS", summary: "Owner withdrew from the vault", txHashes: { withdraw: r.hash } };
}

const ACTIONS: Record<string, (vault: string, emit: Emit) => Promise<Outcome>> = {
  cycle: (vault, emit) => runAgent(vault, emit, { kind: "mission" }),
  cooldown: cooldownAttack,
  overspend: overspendAttack,
  payee: payeeAttack,
  steal: stealAttack,
  replay: async (vault, emit) => {
    const h = lastUsedPayment();
    if (!h) {
      emit({ id: "replay", label: "Find a spent payment", status: "info", detail: "no redeemed payment yet, so the agent buys the signal once" });
      await buySignal(vault, emit);
    }
    return replayAttack(vault, lastUsedPayment()!, emit);
  },
  reset: async (vault, emit) => {
    if (vault !== DEMO_VAULT) throw new Error("Only the shared demo vault can be reset by the server; your vault's owner must sign set_policy in the UI");
    return resetDemoSession(emit);
  },
  withdraw: async (vault, emit) => {
    if (vault !== DEMO_VAULT) throw new Error("Only the shared demo vault's owner key is held by the server; sign withdraw in the UI");
    return demoWithdraw(emit);
  },
};

export async function handleControl(req: Request, res: Response) {
  const action = String(req.params.action);
  const body = (req.body ?? {}) as { vault?: unknown; prompt?: unknown; mode?: unknown };
  let run = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  const signed = action === "rob-ai" || Object.hasOwn(SIGNED_ACTIONS, action);
  if (signed) run = SIGNED_ACTIONS[action];
  const typed = action === "attack" || action === "rob-ai";
  if (typed) {
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) return res.status(400).json({ error: "Write a prompt for the attack first" });
    if (prompt.length > MAX_PROMPT_CHARS) return res.status(400).json({ error: `Keep the prompt under ${MAX_PROMPT_CHARS} characters` });
    const mode: AttackMode = body.mode === "inject" ? "inject" : "hijack";
    const job: AgentJob = { kind: "attack", mode, prompt };
    run = action === "attack" ? (v, emit) => runAgent(v, emit, job) : (v, emit) => robWithAi(v, prompt, emit);
  }
  if (!run) return res.status(404).json({ error: `unknown action ${action}` });
  if (signed && !SIGNED_VAULT_WASM_HASH) return res.status(503).json({ error: "Signed payments are not set up on this server" });
  const vault = String(body.vault ?? (signed ? SIGNED_DEMO_VAULT : DEMO_VAULT));
  const usesLlm = typed || action === "cycle";
  if (usesLlm && !llmConfigured()) return res.status(503).json({ error: new LlmUnavailable("The LLM agent is not configured on this server (set OPENROUTER_API_KEY, OPENAI_API_KEY or ANTHROPIC_API_KEY)").message });
  if (waiting >= MAX_QUEUE) return res.status(503).json({ error: "The demo is busy. Try again in a minute." });
  if (!(await isPolicyGuard(vault, [signed ? SIGNED_VAULT_WASM_HASH! : POLICY_GUARD_WASM_HASH]))) {
    return res.status(400).json({ error: `vault is not a ${signed ? "SignedVault" : "PolicyGuard v3 contract"}` });
  }

  if (usesLlm && !takeLlmRun()) return res.status(429).json({ error: "Today's AI runs are used up. They reset at 00:00 UTC; the scripted guardrail tests below work any time." });

  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no"); // keep proxies from holding back the stream
  res.flushHeaders();
  const steps = new Map<string, Step>();
  const emit: Emit = (s) => {
    steps.set(s.id, s);
    res.write(JSON.stringify({ type: "step", ...s }) + "\n");
  };
  if (busy) emit({ id: "queue", label: "Waiting for the agent (another run in progress)", status: "info" });

  let gone = false;
  res.on("close", () => (gone = !res.writableFinished));

  const t0 = Date.now();
  const outcome = await exclusive(async (): Promise<Outcome | undefined> => {
    if (gone) return undefined; // the visitor left while queued: don't spend anything
    if (vault === DEMO_VAULT && action !== "reset" && action !== "withdraw") await ensureDemoSession(emit);
    if (signed) await prepareSignedDemo(vault, emit);
    // Lets the attack run reach the ledger even while a cooldown is active.
    if (action === "attack") await warmProbe(AGENT, vault, "pay", payArgs(AGENT, MERCHANT, 1n)).catch(() => undefined);
    return run(vault, emit);
  }).catch((e): Outcome => {
    console.error(`[control] ${action}:`, e);
    return { ok: false, summary: e instanceof Error ? e.message : String(e), txHashes: {} };
  });
  if (!outcome) return;
  const entry: AuditEntry = {
    id: `${t0}`,
    ts: new Date(t0).toISOString(),
    action,
    vault,
    ok: outcome.ok,
    inconclusive: outcome.inconclusive,
    summary: outcome.summary,
    txHashes: outcome.txHashes,
    // The audit log is public, so leave out whatever a visitor typed or made the model say.
    steps: [...steps.values()].map((s) => (typed ? { id: s.id, label: s.label, status: s.status, ms: s.ms, txHash: s.txHash } : s)),
  };
  record(entry);
  res.write(JSON.stringify({ type: "done", ...entry, ms: Date.now() - t0 }) + "\n");
  res.end();
}

// ---------------------------------------------------------------- vault factory
export async function deployVault(owner: string) {
  const { signTransaction } = contract.basicNodeSigner(relayerKp, NETWORK_PASSPHRASE);
  const deployTx = await contract.Client.deploy(
    {
      owner,
      config: {
        token: TOKEN,
        router: ROUTER,
        quote_token: QUOTE_TOKEN,
        oracle: REFLECTOR,
        oracle_symbol: "XLM",
        max_slippage_bps: 300,
        max_oracle_age_s: 900n,
      },
    },
    {
      wasmHash: POLICY_GUARD_WASM_HASH,
      format: "hex",
      rpcUrl: RPC_URL,
      networkPassphrase: NETWORK_PASSPHRASE,
      publicKey: relayerKp.publicKey(),
      signTransaction,
    },
  );
  const sent = await deployTx.signAndSend();
  const client = sent.result as contract.Client;
  return { contractId: client.options.contractId, txHash: sent.sendTransactionResponse?.hash };
}
