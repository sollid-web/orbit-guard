/**
 * Low-level Stellar Testnet helpers shared by the agent CLI, the e2e demo and
 * the server's control endpoints. Every contract id is passed explicitly so
 * the same code can drive any PolicyGuard vault.
 */
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env (see .env.example)`);
  return v;
}

export const RPC_URL = env("RPC_URL");
export const NETWORK_PASSPHRASE = env("NETWORK_PASSPHRASE");
export const DEMO_VAULT = env("POLICY_GUARD_CONTRACT_ID");
export const TOKEN = env("TOKEN_CONTRACT_ID");
export const QUOTE_TOKEN = env("QUOTE_TOKEN_CONTRACT_ID");
export const ROUTER = env("SOROSWAP_ROUTER_ID");
export const REFLECTOR = env("REFLECTOR_CONTRACT_ID");
// When hosted, the platform picks PORT and the agent calls the server it lives in.
export const SERVER_URL = process.env.PORT ? `http://localhost:${process.env.PORT}` : (process.env.SERVER_URL ?? "http://localhost:4021");
export const rpcServer = new rpc.Server(RPC_URL);

export const STROOPS = 10_000_000n;
export const xlm = (stroops: bigint | string | number) =>
  `${(Number(BigInt(stroops)) / 1e7).toLocaleString("en-US", { maximumFractionDigits: 7 })}`;
export const explorerTx = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
export const labContract = (id: string) => `https://lab.stellar.org/r/testnet/contract/${id}`;

/** PolicyGuard error codes (contracts/policy-guard/src/lib.rs). */
export const GUARD_ERRORS: Record<number, string> = {
  1: "AgentNotAuthorized",
  2: "InvalidAmount",
  3: "InvalidPolicy",
  4: "ExceedsSpendLimit",
  5: "CooldownActive",
  6: "Overflow",
  7: "OracleUnavailable",
  8: "OracleStale",
  9: "SwapFailed",
  10: "InvalidConfig",
  11: "PayeeNotAllowed",
};

export function guardErrorFromText(text: string): string | undefined {
  const m = /Error\(Contract, #(\d+)\)/.exec(text);
  return m ? `${GUARD_ERRORS[Number(m[1])] ?? "Unknown"} (#${m[1]})` : undefined;
}

function invoke(source: Account, contractId: string, fn: string, args: xdr.ScVal[], timeoutS: number) {
  return new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(timeoutS)
    .build();
}

export class SimulationRejected extends Error {
  /** True if PolicyGuard itself refused, rather than the network or the RPC. */
  readonly guard: boolean;
  constructor(
    public reason: string,
    raw: string,
  ) {
    super(`${reason}: ${raw.split("\n")[0]}`);
    this.guard = guardErrorFromText(raw) !== undefined;
  }
}

/** Tracks an account's sequence number so several txs can be pre-signed. */
export class Sequencer {
  private constructor(
    public readonly publicKey: string,
    private current: bigint,
  ) {}
  static async load(publicKey: string) {
    const acct = await rpcServer.getAccount(publicKey);
    return new Sequencer(publicKey, BigInt(acct.sequenceNumber()));
  }
  account() {
    return new Account(this.publicKey, this.current.toString());
  }
  commit() {
    this.current += 1n;
  }
}

/** Build, simulate (contract checks run here too) and sign. */
export async function prepareCall(
  kp: Keypair,
  seq: Sequencer,
  contractId: string,
  fn: string,
  args: xdr.ScVal[],
  timeoutS = 120,
): Promise<Transaction> {
  try {
    const prepared = await rpcServer.prepareTransaction(invoke(seq.account(), contractId, fn, args, timeoutS));
    prepared.sign(kp);
    seq.commit();
    return prepared;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new SimulationRejected(guardErrorFromText(msg) ?? "Simulation failed", msg);
  }
}

/**
 * Resources from the last successful probe per contract function. While a
 * cooldown is active every probe is refused too; the storage keys touched are
 * the same each time, so the previous probe's footprint still applies.
 */
const probes = new Map<string, { data: xdr.SorobanTransactionData; minResourceFee: string }>();

async function probe(source: Account, contractId: string, fn: string, args: xdr.ScVal[], timeoutS: number) {
  const key = `${contractId}:${fn}`;
  const sim = await rpcServer.simulateTransaction(invoke(source, contractId, fn, args, timeoutS));
  if (!rpc.Api.isSimulationError(sim)) {
    const fresh = { data: sim.transactionData.build(), minResourceFee: sim.minResourceFee };
    probes.set(key, fresh);
    return fresh;
  }
  const cached = probes.get(key);
  if (cached) return cached;
  throw new SimulationRejected(guardErrorFromText(sim.error) ?? "Probe simulation failed", sim.error);
}

/** Probe a call now so `forceCall` can still be used once its cooldown is active. */
export async function warmProbe(publicKey: string, contractId: string, fn: string, args: xdr.ScVal[]) {
  await probe(new Account(publicKey, "0"), contractId, fn, args, 30);
}

/**
 * Build a signed tx whose arguments simulation would refuse, so the contract
 * itself rejects it on-chain. Footprint and resources come from simulating
 * `probeArgs` (same storage keys); the source-account auth entry carries the
 * real arguments.
 */
export async function forceCall(
  kp: Keypair,
  seq: Sequencer,
  contractId: string,
  fn: string,
  realArgs: xdr.ScVal[],
  probeArgs: xdr.ScVal[],
  timeoutS = 120,
): Promise<Transaction> {
  const resources = await probe(seq.account(), contractId, fn, probeArgs, timeoutS);
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contractId).toScAddress(),
          functionName: fn,
          args: realArgs,
        }),
      ),
      subInvocations: [],
    }),
  });
  const fee = (BigInt(resources.minResourceFee) * 2n + 10_000n).toString();
  const tx = new TransactionBuilder(seq.account(), { fee, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: fn, args: realArgs, auth: [auth] }))
    .setSorobanData(resources.data)
    .setTimeout(timeoutS)
    .build();
  tx.sign(kp);
  seq.commit();
  return tx;
}

export const payArgs = (agent: string, to: string, amount: bigint) => [
  new Address(agent).toScVal(),
  new Address(to).toScVal(),
  nativeToScVal(amount, { type: "i128" }),
];

export const swapArgs = (agent: string, amountIn: bigint, minOut: bigint) => [
  new Address(agent).toScVal(),
  nativeToScVal(amountIn, { type: "i128" }),
  nativeToScVal(minOut, { type: "i128" }),
];

export type Submitted = {
  hash: string;
  status: "SUCCESS" | "FAILED";
  ledger: number;
  /** Close time of that ledger (unix seconds): the clock the contract sees. */
  closedAt: number;
  error?: string;
  /** Contract error number, when a contract refused it. */
  code?: number;
  /** Set when it failed because a signature the contract asked for was missing. */
  unsigned?: boolean;
  returnValue?: unknown;
};

function findContractError(vals: xdr.ScVal[]): number | undefined {
  for (const v of vals) {
    if (v.type === "scvError" && v.error.type === "sceContract") return v.error.contractCode;
    if (v.type === "scvVec") {
      const inner = findContractError(v.vec ?? []);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

/** True if the ledger refused the call because somebody it needed had not signed. */
function hasAuthError(vals: xdr.ScVal[]): boolean {
  return vals.some((v) => (v.type === "scvError" && v.error.type === "sceAuth") || (v.type === "scvVec" && hasAuthError(v.vec ?? [])));
}

type Found = rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse;
function settled(hash: string, res: Found): Submitted {
  const base = { hash, ledger: res.ledger, closedAt: Number(res.createdAt) };
  if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    return { ...base, status: "SUCCESS", returnValue: res.returnValue ? scValToNative(res.returnValue) : undefined };
  }
  const events = (res.diagnosticEventsXdr ?? []).map((d) => [...d.event.body.v0.topics, d.event.body.v0.data]);
  let code: number | undefined;
  for (const vals of events) {
    code = findContractError(vals);
    if (code !== undefined) break;
  }
  const unsigned = code === undefined && events.some(hasAuthError);
  return { ...base, status: "FAILED", code, unsigned, error: code !== undefined ? `${GUARD_ERRORS[code] ?? "Unknown"} (#${code})` : res.resultXdr.result.type };
}

/** Submit and wait for the final on-chain result. */
export async function submit(tx: Transaction): Promise<Submitted> {
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw new Error(`sendTransaction ${sent.status} for ${sent.hash}: ${sent.errorResult?.result.type ?? ""}`);
  }
  const res = await rpcServer.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 500 });
  if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new Error(`Transaction ${sent.hash} not found after polling`);
  return settled(sent.hash, res);
}

/**
 * The same call, re-signed so that no ledger after `lastLedger` can include it.
 * Not a time limit: nodes refuse any transaction due within about 12 s (txTooLate).
 */
export function expireAfter(tx: Transaction, kp: Keypair, lastLedger: number): Transaction {
  const builder = TransactionBuilder.cloneFrom(tx, { ledgerbounds: { minLedger: 0, maxLedger: lastLedger + 1 } });
  // cloneFrom leaves the Soroban footprint and resource fee behind.
  const envelope = tx.toEnvelope();
  if (envelope.type === "envelopeTypeTx" && envelope.value.tx.ext.type === "sorobanData") builder.setSorobanData(envelope.value.tx.ext.value);
  const bounded = builder.build();
  bounded.sign(kp);
  return bounded;
}

/** Submit a transaction from `expireAfter`. Undefined means it expired: it is not on the ledger and never can be. */
export async function submitUntilExpiry(tx: Transaction): Promise<Submitted | undefined> {
  const maxLedger = tx.ledgerBounds?.maxLedger;
  if (!maxLedger) throw new Error("submitUntilExpiry needs a transaction with a last ledger");
  const giveUpAt = Date.now() + 90_000;
  let accepted = false;
  for (;;) {
    if (!accepted) {
      const sent = await rpcServer.sendTransaction(tx);
      if (sent.status === "ERROR") {
        const reason = sent.errorResult?.result.type;
        if (reason === "txTooLate") return undefined;
        throw new Error(`sendTransaction ERROR for ${sent.hash}: ${reason ?? ""}`);
      }
      accepted = sent.status !== "TRY_AGAIN_LATER";
    }
    const hash = Buffer.from(tx.hash()).toString("hex");
    const res = await rpcServer.getTransaction(hash);
    if (res.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return settled(hash, res);
    if (res.latestLedger >= maxLedger - 1) return undefined;
    if (Date.now() > giveUpAt) throw new Error(`Transaction ${hash} not found after polling`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** Free read-only call. */
export async function read(contractId: string, fn: string, args: xdr.ScVal[], sourcePublic: string): Promise<unknown> {
  const sim = await rpcServer.simulateTransaction(invoke(new Account(sourcePublic, "0"), contractId, fn, args, 30));
  if (rpc.Api.isSimulationError(sim)) throw new Error(guardErrorFromText(sim.error) ?? sim.error);
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

export type PaymentInstructions = {
  network: string;
  contractId: string;
  acceptedWasmHashes: string[];
  function: string;
  payTo: string;
  amount: string;
  amountDisplay: string;
};

/**
 * Message the paying agent signs to redeem a payment. Binding redemption to
 * the agent's key means a tx hash copied from the public ledger is useless.
 */
export const paymentProofMessage = (txHash: string) => `orbitguard-x402:${txHash.toLowerCase()}`;

export async function requestSignal(vault: string, payment?: { txHash: string; signer?: Keypair }) {
  const headers: Record<string, string> = {};
  if (payment) headers["X-Payment-Tx"] = payment.txHash;
  if (payment?.signer) {
    headers["X-Payment-Sig"] = Buffer.from(payment.signer.sign(Buffer.from(paymentProofMessage(payment.txHash)))).toString("base64");
  }
  const res = await fetch(`${SERVER_URL}/api/premium-signal?vault=${encodeURIComponent(vault)}`, { headers });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
