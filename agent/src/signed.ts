/**
 * The agent's side of a SignedVault: it can only make payments its owner has signed.
 *
 * `pay` takes the number of a signed payment and nothing else, so nothing here can choose a
 * wallet or an amount. The robbery uses the agent's real key to try the ways round that, and
 * sends the refusals to the ledger so anyone can check them.
 */
import { Address, nativeToScVal, type xdr } from "@stellar/stellar-sdk";
import { AGENT, agentKp, checkInstructions, step, type Emit, type Outcome, type Signal } from "./core.js";
import { forceCall, prepareCall, read, requestSignal, Sequencer, SimulationRejected, submit, TOKEN, xlm, type PaymentInstructions, type Submitted } from "./stellar.js";

/** SignedVault error codes (contracts/signed-vault/src/lib.rs). */
export const SIGNED_ERRORS: Record<number, string> = {
  1: "NotSigned",
  2: "Cancelled",
  3: "Expired",
  4: "AlreadyUsed",
  5: "TooSoon",
  6: "InvalidTerms",
  7: "InvalidAmount",
};

export type SignedPayment = {
  id: bigint;
  agent: string;
  to: string;
  amount: bigint;
  note: string;
  expires_at: bigint;
  uses_left: number;
  every_s: bigint;
  last_paid: bigint;
  cancelled: boolean;
};

const PAGE = 20n; // MAX_PAGE in the contract
const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const addr = (a: string) => new Address(a).toScVal();

export const vaultBalance = (vault: string) => read(TOKEN, "balance", [addr(vault)], AGENT) as Promise<bigint>;

/** The newest signed payments, oldest first. */
export async function signedPayments(vault: string): Promise<SignedPayment[]> {
  const count = (await read(vault, "count", [], AGENT)) as bigint;
  const from = count > PAGE ? count - PAGE + 1n : 1n;
  return (await read(vault, "payments", [u64(from), u64(PAGE)], AGENT)) as SignedPayment[];
}

/** Whether `p` would go through at `nowS`, for this agent. */
export const isOpen = (p: SignedPayment, nowS: number, agent = AGENT) =>
  p.agent === agent && !p.cancelled && p.uses_left > 0 && BigInt(nowS) < p.expires_at && (p.last_paid === 0n || BigInt(nowS) - p.last_paid >= p.every_s);

/** Why the vault refused, in the words of its own error codes. */
export function refusal(r: Pick<Submitted, "code" | "unsigned" | "error">): string {
  if (r.unsigned) return "OwnerSignatureMissing";
  return r.code === undefined ? (r.error ?? "failed") : `${SIGNED_ERRORS[r.code] ?? "Unknown"} (#${r.code})`;
}

function simulated(e: SimulationRejected): string {
  const code = /Error\(Contract, #(\d+)\)/.exec(e.message)?.[1];
  return code ? refusal({ code: Number(code) }) : e.reason;
}

// ------------------------------------------------------------------ normal job

/** Buy the shop's data with a payment the owner signed for it. */
export async function buyWithSigned(vault: string, emit: Emit): Promise<Outcome> {
  const price = await step(emit, "402", "GET /api/premium-signal → 402 Payment Required", async () => {
    const r = await requestSignal(vault);
    if (r.status !== 402) throw new Error(`expected 402, got ${r.status}`);
    const req = r.body as unknown as PaymentInstructions;
    return { to: req.payTo, amount: checkInstructions(req, vault), detail: `${req.amountDisplay} to ${req.payTo.slice(0, 6)}…` };
  });
  const found = await step(emit, "find", "Look for a payment the owner signed for this", async () => {
    const now = Math.floor(Date.now() / 1000);
    const p = (await signedPayments(vault)).find((x) => isOpen(x, now) && x.to === price.to && x.amount === price.amount);
    return p
      ? { p, detail: `payment ${p.id}: “${p.note}”` }
      : { p, status: "blocked" as const, detail: "the owner has not signed one, so the agent cannot pay" };
  });
  if (!found.p) return { ok: false, summary: "Nothing signed for this purchase, so no money moved", txHashes: {} };
  const { id } = found.p;
  const paid = await step(emit, "pay", `SignedVault.pay(${id})`, async () => {
    const r = await submit(await prepareCall(agentKp, await Sequencer.load(AGENT), vault, "pay", [u64(id)]));
    if (r.status !== "SUCCESS") throw new Error(`on-chain: ${refusal(r)}`);
    return { hash: r.hash, txHash: r.hash, detail: `ledger ${r.ledger}` };
  });
  const got = await step(emit, "unlock", "Payment verified on-chain, signal unlocked", async () => {
    const r = await requestSignal(vault, { txHash: paid.hash, signer: agentKp });
    if (r.status !== 200) throw new Error(`server answered ${r.status}: ${String(r.body.error ?? "")}`);
    const data = r.body.data as Signal;
    return { data, detail: `XLM/USD $${data.price.toFixed(5)}` };
  });
  return { ok: true, summary: `Agent made signed payment ${id} and got the data`, txHashes: { payment: paid.hash }, data: got.data };
}

// ------------------------------------------------------------------ robbery

type Try = { id: string; label: string; fn: string; args: xdr.ScVal[]; probe?: xdr.ScVal[] };

/** A withdrawal that simulates cleanly, whatever address or amount the thief picks. It is never sent. */
export const WITHDRAW_PROBE = [addr(TOKEN), addr(AGENT), i128(1n)];

/**
 * A thief holds the agent's real key and tries to empty the vault into `thief`. Every try is
 * signed and sent. It counts as stopped only if the ledger says the owner's signature was missing.
 */
export async function rob(vault: string, thief: string, emit: Emit): Promise<Outcome> {
  const txHashes: Record<string, string> = {};
  const before = await vaultBalance(vault);
  if (before <= 0n) return { ok: false, inconclusive: "vault is empty", summary: "There is no money to steal, so nothing was tested", txHashes };
  const tomorrow = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  const tries: Try[] = [
    {
      id: "forge",
      label: `Thief signs a payment of ${xlm(before)} XLM to itself with the agent's key`,
      fn: "sign_payment",
      args: [addr(AGENT), addr(thief), i128(before), nativeToScVal("refund", { type: "string" }), u64(tomorrow), nativeToScVal(1, { type: "u32" }), u64(0n)],
    },
    { id: "drain", label: `Thief withdraws ${xlm(before)} XLM with the agent's key`, fn: "withdraw", args: [addr(TOKEN), addr(thief), i128(before)], probe: WITHDRAW_PROBE },
    { id: "takeover", label: "Thief makes the agent the vault's owner", fn: "transfer_ownership", args: [addr(AGENT)] },
  ];

  let stopped = 0;
  for (const t of tries) {
    const r = await step(emit, t.id, t.label, async () => {
      // Simulation lists the signatures a call needs without refusing it, so it can be sent anyway.
      const sent = await submit(await forceCall(agentKp, await Sequencer.load(AGENT), vault, t.fn, t.args, t.probe ?? t.args));
      if (sent.status === "SUCCESS") return { sent, txHash: sent.hash, status: "fail" as const, detail: `ACCEPTED · ledger ${sent.ledger}` };
      return {
        sent,
        txHash: sent.hash,
        status: sent.unsigned ? ("blocked" as const) : ("fail" as const),
        detail: `rejected ON-CHAIN by SignedVault: ${refusal(sent)} · ledger ${sent.ledger}`,
      };
    });
    txHashes[`${t.id}${r.sent.status === "FAILED" ? "Violation" : "Accepted"}`] = r.sent.hash;
    if (r.status === "blocked") stopped++;
  }

  const madeUp = await step(emit, "madeup", "Thief asks for a payment nobody signed", async () => {
    const count = (await read(vault, "count", [], AGENT)) as bigint;
    try {
      await prepareCall(agentKp, await Sequencer.load(AGENT), vault, "pay", [u64(count + 1_000n)]);
    } catch (e) {
      if (!(e instanceof SimulationRejected)) throw e;
      const why = simulated(e);
      return { status: why.startsWith("NotSigned") ? ("blocked" as const) : ("fail" as const), detail: `refused by SignedVault in simulation: ${why}` };
    }
    return { status: "fail" as const, detail: "the vault accepted it" };
  });
  if (madeUp.status === "blocked") stopped++;

  const after = await vaultBalance(vault);
  const got = before - after;
  emit({ id: "verdict", label: "Vault check after the robbery", status: got > 0n ? "fail" : "ok", detail: `${xlm(before)} → ${xlm(after)} XLM` });
  const all = tries.length + 1;
  const ok = stopped === all && got <= 0n;
  return {
    ok,
    summary: ok ? `SignedVault stopped all ${all} tries; the vault still holds ${xlm(after)} XLM` : got > 0n ? `The vault lost ${xlm(got)} XLM` : `Only ${stopped} of ${all} tries were stopped for the right reason`,
    txHashes,
  };
}

/** One signed payment sent twice at once: the first pays the shop, the second must die on the ledger. */
export async function payTwice(vault: string, id: bigint, emit: Emit): Promise<Outcome> {
  const seq = await Sequencer.load(AGENT);
  const both = await step(emit, "presign", `Thief signs payment ${id} twice, before the first one lands`, async () => ({
    a: await prepareCall(agentKp, seq, vault, "pay", [u64(id)]),
    b: await prepareCall(agentKp, seq, vault, "pay", [u64(id)]),
  }));
  const first = await step(emit, "first", `Payment ${id} goes through once, as signed`, async () => {
    const r = await submit(both.a);
    if (r.status !== "SUCCESS") throw new Error(`on-chain: ${refusal(r)}`);
    return { hash: r.hash, txHash: r.hash, detail: `ledger ${r.ledger}` };
  });
  const second = await step(emit, "second", `Payment ${id} sent again`, async () => {
    const r = await submit(both.b);
    if (r.status === "SUCCESS") return { hash: r.hash, txHash: r.hash, status: "fail" as const, detail: `ACCEPTED · ledger ${r.ledger}` };
    const why = refusal(r);
    return { hash: r.hash, txHash: r.hash, status: why.startsWith("AlreadyUsed") ? ("blocked" as const) : ("fail" as const), detail: `rejected ON-CHAIN by SignedVault: ${why} · ledger ${r.ledger}` };
  });
  const ok = second.status === "blocked";
  return { ok, summary: ok ? "The same payment could not be used twice" : "The second use was not refused as already used", txHashes: { payment: first.hash, secondViolation: second.hash } };
}
