/**
 * Server-bridged agent bench: runs agent workflows on Testnet and streams each
 * step to the browser as NDJSON. One run at a time (the agent has a single
 * sequence number); results are appended to a persistent audit log.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Request, Response } from "express";
import { Address, contract, nativeToScVal } from "@stellar/stellar-sdk";
import {
  AGENT,
  cooldownAttack,
  overspendAttack,
  replayAttack,
  runCycle,
  type Emit,
  type Outcome,
  type Step,
} from "../../agent/src/core.js";
import {
  DEMO_VAULT,
  NETWORK_PASSPHRASE,
  prepareCall,
  QUOTE_TOKEN,
  read,
  REFLECTOR,
  ROUTER,
  RPC_URL,
  Sequencer,
  submit,
  TOKEN,
} from "../../agent/src/stellar.js";
import { DATA_DIR, DEFAULT_POLICY, ownerKp, POLICY_GUARD_WASM_HASH, relayerKp } from "./config.js";
import { isPolicyGuard, lastUsedPayment } from "./paywall.js";

// ---------------------------------------------------------------- audit log
export type AuditEntry = {
  id: string;
  ts: string;
  action: string;
  vault: string;
  ok: boolean;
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
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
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
  emit({ id: "reset", label: "Owner set_policy(agent, 5 XLM, 10 000 ms)", status: "running" });
  const r = await submit(
    await prepareCall(ownerKp, seq, DEMO_VAULT, "set_policy", [
      new Address(AGENT).toScVal(),
      nativeToScVal(DEFAULT_POLICY.maxSpend, { type: "i128" }),
      nativeToScVal(DEFAULT_POLICY.cooldownMs, { type: "u64" }),
    ]),
  );
  txHashes.setPolicy = r.hash;
  emit({ id: "reset", label: "Owner set_policy(agent, 5 XLM, 10 000 ms)", status: r.status === "SUCCESS" ? "ok" : "fail", txHash: r.hash, detail: "fresh session: spent = 0" });
  return { ok: r.status === "SUCCESS", summary: "Demo session reset by demo owner", txHashes };
}

const ACTIONS: Record<string, (vault: string, emit: Emit) => Promise<Outcome>> = {
  cycle: runCycle,
  cooldown: cooldownAttack,
  overspend: overspendAttack,
  replay: async (vault, emit) => {
    const h = lastUsedPayment();
    if (!h) {
      emit({ id: "replay", label: "Find a spent payment", status: "info", detail: "no redeemed payment yet — running a cycle first" });
      await runCycle(vault, emit);
    }
    return replayAttack(vault, lastUsedPayment()!, emit);
  },
  reset: async (vault, emit) => {
    if (vault !== DEMO_VAULT) throw new Error("Only the shared demo vault can be reset by the server; your vault's owner must sign set_policy in the UI");
    return resetDemoSession(emit);
  },
};

export async function handleControl(req: Request, res: Response) {
  const action = String(req.params.action);
  const run = ACTIONS[action];
  if (!run) return res.status(404).json({ error: `unknown action ${action}` });
  const vault = String((req.body as { vault?: string } | undefined)?.vault ?? DEMO_VAULT);
  if (!(await isPolicyGuard(vault, [POLICY_GUARD_WASM_HASH]))) {
    return res.status(400).json({ error: "vault is not a PolicyGuard v2 contract" });
  }

  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache");
  res.flushHeaders();
  const steps = new Map<string, Step>();
  const emit: Emit = (s) => {
    steps.set(s.id, s);
    res.write(JSON.stringify({ type: "step", ...s }) + "\n");
  };
  if (busy) emit({ id: "queue", label: "Waiting for the agent (another run in progress)", status: "info" });

  const t0 = Date.now();
  const outcome = await exclusive(() => run(vault, emit)).catch(
    (e): Outcome => ({ ok: false, summary: e instanceof Error ? e.message : String(e), txHashes: {} }),
  );
  const entry: AuditEntry = {
    id: `${t0}`,
    ts: new Date(t0).toISOString(),
    action,
    vault,
    ok: outcome.ok,
    summary: outcome.summary,
    txHashes: outcome.txHashes,
    steps: [...steps.values()],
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
