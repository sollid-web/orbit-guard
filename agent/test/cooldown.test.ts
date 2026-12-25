/**
 * The cooldown attack against a fake ledger: only the RPC and the paywall are
 * replaced, so transaction building, expiry, retries and verdicts are the real code.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { Account, Keypair, nativeToScVal, SorobanDataBuilder, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";

process.env.AGENT_SECRET = Keypair.random().secret();
const { cooldownAttack } = await import("../src/core.js");
const { DEMO_VAULT, env, rpcServer } = await import("../src/stellar.js");
type Step = import("../src/core.js").Step;

const XLM = 10_000_000n;
const COOLDOWN_S = 10;

type Options = {
  /** Where each payment #2 would land: [ledgers, seconds] after payment #1. */
  second: [ledgers: number, seconds: number][];
  budget?: bigint;
  cooldownMs?: bigint;
  /** A broken contract that ignores its cooldown. */
  ignoresCooldown?: boolean;
  /** The RPC refuses payment #2 outright because its deadline has passed. */
  refusedAsTooLate?: boolean;
};

/** Nodes refuse a transaction that is due sooner than this (measured on Testnet). */
const MIN_TIME_LEFT_S = 12;

function fakeTestnet({ second, budget = 5n * XLM, cooldownMs = BigInt(COOLDOWN_S) * 1000n, ignoresCooldown = false, refusedAsTooLate = false }: Options) {
  const sent: Transaction[] = [];
  const results = new Map<string, object>();
  let spent = 0n;
  let firstClosedAt = 0;
  let firstLedger = 0;
  let landed = 0; // expired transactions do not use up a sequence number
  const success = (ledger: number, closedAt: number) => ({ status: "SUCCESS", ledger, latestLedger: ledger, createdAt: closedAt });
  const stub = (name: string, fn: unknown) => mock.method(rpcServer as unknown as Record<string, () => unknown>, name, fn as () => unknown);

  stub("getAccount", async (id: string) => new Account(id, String(100 + landed)));
  stub("simulateTransaction", async () => ({
    result: { retval: nativeToScVal({ max_spend: budget, cooldown_ms: cooldownMs, spent, last_payment_ms: 0n, last_swap_ms: 0n, payees: [] }) },
  }));
  stub("prepareTransaction", async (tx: Transaction) =>
    TransactionBuilder.cloneFrom(tx, { fee: "5100" }).setSorobanData(new SorobanDataBuilder().setResourceFee(5000).build()).build(),
  );
  stub("sendTransaction", async (tx: Transaction) => {
    const hash = Buffer.from(tx.hash()).toString("hex");
    if (results.has(hash)) return { status: "DUPLICATE", hash };
    sent.push(tx);
    if (sent.length % 2 === 1) {
      firstClosedAt = Math.floor(Date.now() / 1000);
      firstLedger = 99 + sent.length; // 100, 102, …
      spent += XLM;
      landed++;
      results.set(hash, success(firstLedger, firstClosedAt));
      return { status: "PENDING", hash };
    }
    const [ledgers, seconds] = second[sent.length / 2 - 1];
    const [ledger, closedAt] = [firstLedger + ledgers, firstClosedAt + seconds];
    const due = Number(tx.timeBounds!.maxTime) - firstClosedAt;
    const expired = ledger >= tx.ledgerBounds!.maxLedger;
    if (due < MIN_TIME_LEFT_S || (expired && refusedAsTooLate)) {
      return { status: "ERROR", hash, errorResult: { result: { type: "txTooLate" } } };
    } else if (expired) {
      results.set(hash, { status: "NOT_FOUND", latestLedger: ledger });
    } else if (ignoresCooldown || closedAt >= firstClosedAt + COOLDOWN_S) {
      results.set(hash, success(ledger, closedAt));
    } else {
      const event = { event: { body: { v0: { topics: [], data: { type: "scvError", error: { type: "sceContract", contractCode: 5 } } } } } };
      results.set(hash, { ...success(ledger, closedAt), status: "FAILED", diagnosticEventsXdr: [event] });
    }
    return { status: "PENDING", hash };
  });
  stub("getTransaction", async (hash: string) => results.get(hash));
  mock.method(globalThis, "fetch", async (_url: string, init: { headers: Record<string, string> }) => {
    if (init.headers["X-Payment-Tx"]) return Response.json({});
    return Response.json(
      { network: "testnet", function: "pay", contractId: DEMO_VAULT, payTo: env("MERCHANT_PUBLIC"), amount: String(XLM), amountDisplay: "1 XLM" },
      { status: 402 },
    );
  });
  return { sent };
}

const resourceFee = (tx: Transaction) => {
  const envelope = tx.toEnvelope();
  assert.ok(envelope.type === "envelopeTypeTx" && envelope.value.tx.ext.type === "sorobanData");
  return BigInt(envelope.value.tx.ext.value.resourceFee);
};

async function attack(options: Options) {
  const { sent } = fakeTestnet(options);
  const steps = new Map<string, Step>();
  const outcome = await cooldownAttack(DEMO_VAULT, (s) => steps.set(s.id, s));
  return { outcome, sent, steps };
}

afterEach(() => mock.restoreAll());

test("rejected: payment #2 lands inside the cooldown and the contract refuses it", async () => {
  const { outcome, sent, steps } = await attack({ second: [[1, 5]] });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.inconclusive, undefined);
  assert.equal(sent.length, 2);
  assert.equal(steps.get("pay-2")?.status, "blocked");
  assert.equal(outcome.txHashes.cooldownViolation, Buffer.from(sent[1].hash()).toString("hex"));
});

test("payment #2 is valid for the next ledger only, and is otherwise unchanged", async () => {
  const { sent } = await attack({ second: [[1, COOLDOWN_S - 1]] });
  const [first, second] = sent;
  assert.equal(second.ledgerBounds!.maxLedger, 102, "payment #1 landed in ledger 100, so 101 is the last");
  assert.equal(second.fee, first.fee);
  assert.equal(BigInt(second.sequence), BigInt(first.sequence) + 1n);
  assert.equal(resourceFee(second), 5000n, "the Soroban data survives the new deadline");
  assert.deepEqual(second.operations, first.operations);
  assert.equal(second.signatures.length, 1);
  assert.ok(Keypair.fromPublicKey(second.source).verify(second.hash(), second.signatures[0].signature));
});

test("expired: three slow tries are inconclusive, neither a pass nor a failure of the guard", async () => {
  const { outcome, sent, steps } = await attack({ second: [[2, 10], [3, 15], [6, 30]] });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.inconclusive, "Testnet too slow");
  assert.equal(sent.length, 6);
  assert.equal(outcome.txHashes.cooldownViolation, undefined);
  assert.equal(Object.keys(outcome.txHashes).length, 3, "every payment that did land is listed");
  assert.ok([...steps.values()].every((s) => s.status !== "fail" && s.status !== "blocked"));
});

test("a try refused as too late counts as expired, and a later try can still prove the guard", async () => {
  const { outcome, sent } = await attack({ second: [[2, 11], [1, 5]], refusedAsTooLate: true });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.inconclusive, undefined);
  assert.equal(sent.length, 4);
});

test("retries stop when the session budget cannot cover another payment", async () => {
  const { outcome, sent } = await attack({ second: [[2, 11], [2, 11], [2, 11]], budget: 2n * XLM });
  assert.equal(outcome.inconclusive, "Testnet too slow");
  assert.equal(sent.length, 4);
});

test("a stalled ledger that closes after the cooldown makes the acceptance correct, not a failure", async () => {
  const { outcome, sent } = await attack({ second: [[1, COOLDOWN_S], [1, 5]] });
  assert.equal(outcome.ok, true, "the retry proves the guard");
  assert.equal(outcome.txHashes.payment1late, Buffer.from(sent[1].hash()).toString("hex"), "the late payment is still listed");
});

test("wrongly accepted: a payment #2 that succeeds inside the cooldown is a real failure", async () => {
  const { outcome, sent, steps } = await attack({ second: [[1, 5]], ignoresCooldown: true });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.inconclusive, undefined);
  assert.equal(sent.length, 2, "a broken guard is never retried away");
  assert.equal(steps.get("pay-2")?.status, "fail");
  assert.match(outcome.summary, /accepted inside the cooldown/);
  assert.equal(outcome.txHashes.acceptedInCooldown, Buffer.from(sent[1].hash()).toString("hex"));
});

test("a vault with no cooldown spends nothing and does not blame Testnet", async () => {
  const { outcome, sent } = await attack({ second: [], cooldownMs: 0n });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.inconclusive, "cooldown too short");
  assert.equal(sent.length, 0);
});
