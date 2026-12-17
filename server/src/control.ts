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
  cooldownAttack,
  overspendAttack,
  payeeAttack,
  replayAttack,
  runCycle,
  stealAttack,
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
import { DATA_DIR, DEFAULT_POLICY, MERCHANT, ownerKp, POLICY_GUARD_WASM_HASH, relayerKp } from "./config.js";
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
  cycle: runCycle,
  cooldown: cooldownAttack,
  overspend: overspendAttack,
  payee: payeeAttack,
  steal: stealAttack,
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
  withdraw: async (vault, emit) => {
    if (vault !== DEMO_VAULT) throw new Error("Only the shared demo vault's owner key is held by the server; sign withdraw in the UI");
    return demoWithdraw(emit);
  },
};

export async function handleControl(req: Request, res: Response) {
  const action = String(req.params.action);
  const run = ACTIONS[action];
  if (!run) return res.status(404).json({ error: `unknown action ${action}` });
  const vault = String((req.body as { vault?: string } | undefined)?.vault ?? DEMO_VAULT);
  if (!(await isPolicyGuard(vault, [POLICY_GUARD_WASM_HASH]))) {
    return res.status(400).json({ error: "vault is not a PolicyGuard v3 contract" });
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
