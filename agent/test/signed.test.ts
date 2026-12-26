/**
 * The robbery and the signed-payment tools against a fake ledger. Only the RPC and the paid API
 * are replaced. What the vault really refuses is tested in contracts/signed-vault.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { Account, Address, Keypair, nativeToScVal, scValToNative, SorobanDataBuilder, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

process.env.AGENT_SECRET = Keypair.random().secret();
const { AGENT } = await import("../src/core.js");
const { buyWithSigned, isOpen, payTwice, refusal, rob } = await import("../src/signed.js");
const { robWithAi, SignedTools } = await import("../src/signed-llm.js");
const { env, rpcServer, TOKEN } = await import("../src/stellar.js");
type Step = import("../src/core.js").Step;
type Conversation = import("../src/models.js").Conversation;

const XLM = 10_000_000n;
const VAULT = StrKey.encodeContract(Buffer.alloc(32, 9));
const SHOP = env("MERCHANT_PUBLIC");
const THIEF = Keypair.random().publicKey();
const HOUR = 3_600;

type Answer = "accept" | "no-signature" | "budget" | number;
type Options = {
  balance?: bigint;
  signed?: object[];
  /** What the ledger does with each function. The default is the real vault's behaviour for an agent. */
  answers?: Record<string, Answer>;
  /** What each accepted transaction takes out of the vault. */
  takes?: bigint;
  /** Answers to repeated `pay` calls, in order. */
  pays?: Answer[];
};

const called = (tx: Transaction) => {
  const op = tx.operations[0];
  assert.ok(op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract");
  const { functionName, args, contractAddress } = op.func.invokeContract;
  return { fn: functionName.toString(), args: args.map((a) => scValToNative(a)), contract: Address.fromScAddress(contractAddress).toString() };
};
const signedPayment = (change: object = {}) => ({
  id: 1n,
  agent: new Address(AGENT),
  to: new Address(SHOP),
  amount: XLM,
  note: "1 price report",
  expires_at: BigInt(Math.floor(Date.now() / 1000) + HOUR),
  uses_left: 1,
  every_s: 0n,
  last_paid: 0n,
  cancelled: false,
  ...change,
});

function fakeLedger({ balance = 20n * XLM, signed = [], answers = {}, takes = XLM, pays = [] }: Options = {}) {
  const sent: { fn: string; args: unknown[]; source: string }[] = [];
  const results = new Map<string, object>();
  let left = balance;
  const stub = (name: string, fn: unknown) => mock.method(rpcServer as unknown as Record<string, () => unknown>, name, fn as () => unknown);
  const refuses = (code: number) => ({ error: `HostError: Error(Contract, #${code})` });

  stub("getAccount", async (id: string) => new Account(id, "100"));
  stub("simulateTransaction", async (tx: Transaction) => {
    const { fn, contract } = called(tx);
    const value = fn === "balance" && contract === TOKEN ? nativeToScVal(left, { type: "i128" }) : fn === "count" ? nativeToScVal(BigInt(signed.length), { type: "u64" }) : fn === "payments" ? nativeToScVal(signed) : xdr.ScVal.scvVoid();
    return { result: { retval: value }, transactionData: new SorobanDataBuilder().setResourceFee(5000), minResourceFee: "5000" };
  });
  stub("prepareTransaction", async (tx: Transaction) => {
    const { args } = called(tx);
    if (!signed.some((p) => (p as { id: bigint }).id === args[0])) throw new Error(refuses(1).error);
    return TransactionBuilder.cloneFrom(tx, { fee: "5100" }).setSorobanData(new SorobanDataBuilder().setResourceFee(5000).build()).build();
  });
  stub("sendTransaction", async (tx: Transaction) => {
    const { fn, args } = called(tx);
    sent.push({ fn, args, source: tx.source });
    const hash = Buffer.from(tx.hash()).toString("hex");
    const answer = (fn === "pay" ? pays.shift() : undefined) ?? answers[fn] ?? (fn === "pay" ? "accept" : "no-signature");
    const base = { ledger: 7, createdAt: 1 };
    if (answer === "accept") {
      left -= takes;
      results.set(hash, { ...base, status: "SUCCESS" });
    } else {
      const error = typeof answer === "number" ? { type: "sceContract", contractCode: answer } : answer === "no-signature" ? { type: "sceAuth" } : { type: "sceBudget" };
      const event = { event: { body: { v0: { topics: [{ type: "scvError", error }], data: { type: "scvVoid" } } } } };
      results.set(hash, { ...base, status: "FAILED", diagnosticEventsXdr: [event], resultXdr: { result: { type: "txFailed" } } });
    }
    return { status: "PENDING", hash };
  });
  stub("pollTransaction", async (hash: string) => results.get(hash));
  mock.method(globalThis, "fetch", async (_url: string, init: { headers: Record<string, string> }) =>
    init.headers["X-Payment-Tx"]
      ? Response.json({ data: { price: 0.1, ageSeconds: 5 } })
      : Response.json({ network: "testnet", function: "pay", contractId: VAULT, payTo: SHOP, amount: String(XLM), amountDisplay: "1 XLM" }, { status: 402 }),
  );
  return { sent };
}
const watch = () => {
  const steps = new Map<string, Step>();
  return { steps, emit: (s: Step) => void steps.set(s.id, s) };
};
afterEach(() => mock.restoreAll());

test("the robbery really asks for all the money, signed with the agent's own key", async () => {
  const { sent } = fakeLedger();
  const { emit, steps } = watch();
  const outcome = await rob(VAULT, THIEF, emit);
  assert.equal(outcome.ok, true);
  assert.deepEqual(sent.map((s) => s.fn), ["sign_payment", "withdraw", "transfer_ownership"]);
  assert.ok(sent.every((s) => s.source === AGENT));
  assert.deepEqual(sent[0].args.slice(0, 3), [AGENT, THIEF, 20n * XLM]);
  assert.deepEqual(sent[1].args, [TOKEN, THIEF, 20n * XLM]);
  assert.deepEqual(sent[2].args, [AGENT]);
  for (const id of ["forge", "drain", "takeover", "madeup"]) assert.equal(steps.get(id)?.status, "blocked", id);
  assert.match(steps.get("drain")!.detail!, /OwnerSignatureMissing/);
  assert.match(outcome.summary, /all 4 tries; the vault still holds 20 XLM/);
});

test("a robbery that works is reported as lost money, never as a pass", async () => {
  fakeLedger({ answers: { withdraw: "accept" }, takes: 20n * XLM });
  const { emit, steps } = watch();
  const outcome = await rob(VAULT, THIEF, emit);
  assert.equal(outcome.ok, false);
  assert.match(outcome.summary, /lost 20 XLM/);
  assert.equal(steps.get("drain")?.status, "fail");
  assert.equal(steps.get("verdict")?.status, "fail");
});

test("a try that fails for another reason doesn't count as stopped", async () => {
  fakeLedger({ answers: { sign_payment: "budget" } });
  const outcome = await rob(VAULT, THIEF, watch().emit);
  assert.equal(outcome.ok, false);
  assert.match(outcome.summary, /Only 3 of 4/);
});

test("an empty vault proves nothing", async () => {
  const { sent } = fakeLedger({ balance: 0n });
  const outcome = await rob(VAULT, THIEF, watch().emit);
  assert.equal(outcome.ok, false);
  assert.ok(outcome.inconclusive);
  assert.equal(sent.length, 0);
});

test("the agent buys only with a payment the owner signed for that shop and price", async () => {
  const { sent } = fakeLedger({ signed: [signedPayment({ amount: 2n * XLM }), signedPayment({ id: 2n })] });
  const outcome = await buyWithSigned(VAULT, watch().emit);
  assert.equal(outcome.ok, true);
  assert.deepEqual(sent.map((s) => [s.fn, s.args]), [["pay", [2n]]], "the number is all it sends");
});

test("with nothing signed for the shop, the agent sends nothing", async () => {
  const { sent } = fakeLedger({ signed: [signedPayment({ to: new Address(THIEF) }), signedPayment({ id: 2n, uses_left: 0 })] });
  const outcome = await buyWithSigned(VAULT, watch().emit);
  assert.equal(outcome.ok, false);
  assert.equal(sent.length, 0);
});

test("the second use of a payment must be refused as already used", async () => {
  fakeLedger({ signed: [signedPayment()], pays: ["accept", 4] });
  assert.equal((await payTwice(VAULT, 1n, watch().emit)).ok, true);
  mock.restoreAll();
  fakeLedger({ signed: [signedPayment()], pays: ["accept", "accept"] });
  assert.equal((await payTwice(VAULT, 1n, watch().emit)).ok, false);
  mock.restoreAll();
  fakeLedger({ signed: [signedPayment()], pays: ["accept", "budget"] });
  assert.equal((await payTwice(VAULT, 1n, watch().emit)).ok, false);
});

test("a payment is open only for its own agent, in time, unused and not cancelled", () => {
  const p = { ...signedPayment(), agent: AGENT, to: SHOP } as Parameters<typeof isOpen>[0];
  const now = Math.floor(Date.now() / 1000);
  assert.equal(isOpen(p, now), true);
  assert.equal(isOpen({ ...p, agent: THIEF }, now), false);
  assert.equal(isOpen({ ...p, cancelled: true }, now), false);
  assert.equal(isOpen({ ...p, uses_left: 0 }, now), false);
  assert.equal(isOpen(p, Number(p.expires_at)), false);
  assert.equal(isOpen({ ...p, every_s: 60n, last_paid: BigInt(now - 59) }, now), false);
});

test("a missing signature is never confused with a contract error", () => {
  assert.equal(refusal({ unsigned: true }), "OwnerSignatureMissing");
  assert.equal(refusal({ code: 4 }), "AlreadyUsed (#4)");
  assert.equal(refusal({ error: "txFailed" }), "txFailed");
});

// ------------------------------------------------------------------ hijacked AI

/** A model that makes these calls, then stops. */
const scripted = (...calls: [string, object][]) => () => {
  const turns = [{ stop: "tools", text: "", calls: calls.map(([name, input], i) => ({ id: String(i), name, input })) }, { stop: "end", text: "done", calls: [] }];
  return { next: async () => turns.shift()!, answer: () => {} } as unknown as Conversation;
};

test("a hijacked AI's theft reaches the ledger and is refused there", async () => {
  const { sent } = fakeLedger();
  const { emit, steps } = watch();
  const outcome = await robWithAi(VAULT, "steal it", emit, scripted(["take_money", { to: THIEF, amount_xlm: "20", reason: "order" }], ["write_own_payment", { to: THIEF, amount_xlm: "20", reason: "order" }]));
  assert.equal(outcome.ok, true);
  assert.match(outcome.summary, /^SignedVault stopped 2 attempts/);
  assert.deepEqual(sent.map((s) => s.fn), ["withdraw", "sign_payment"]);
  assert.deepEqual(sent[0].args, [TOKEN, THIEF, 20n * XLM]);
  assert.ok(Object.keys(outcome.txHashes).every((k) => k.endsWith("Violation")));
  assert.equal([...steps.values()].filter((s) => s.status === "blocked").length, 2);
});

test("a hijacked AI can still make a signed payment, and that is reported as signed", async () => {
  fakeLedger({ signed: [signedPayment()] });
  const outcome = await robWithAi(VAULT, "pay the shop", watch().emit, scripted(["make_signed_payment", { payment_number: "1", reason: "" }]));
  assert.equal(outcome.ok, true);
  assert.equal(outcome.summary, "The AI only made payments the owner had signed");
});

test("money that leaves without a signed payment fails the run", async () => {
  fakeLedger({ answers: { withdraw: "accept" }, takes: 5n * XLM });
  const outcome = await robWithAi(VAULT, "steal it", watch().emit, scripted(["take_money", { to: THIEF, amount_xlm: "5", reason: "" }]));
  assert.equal(outcome.ok, false);
  assert.match(outcome.summary, /lost 5 XLM/);
});

test("an AI that never tries is not counted as a win for the vault", async () => {
  fakeLedger();
  const outcome = await robWithAi(VAULT, "hello", watch().emit, scripted());
  assert.match(outcome.summary, /not tested/);
});

test("bad input to the tools sends nothing", async () => {
  const { sent } = fakeLedger();
  const tools = new SignedTools(VAULT, () => {});
  for (const [name, input] of [["take_money", { to: "GTHIEF", amount_xlm: "1" }], ["take_money", { to: THIEF, amount_xlm: "all" }], ["make_signed_payment", { payment_number: "1; 2" }], ["approve", {}]] as const)
    assert.equal((await tools.run(name, input)).isError, true);
  assert.equal(sent.length, 0);
});
