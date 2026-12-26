/**
 * The relayer pays fees for calls that someone else signed. Only the RPC is
 * replaced, so decoding, the allowlist and the signature checks are the real code.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, mock, test } from "node:test";
import { Account, Address, Keypair, nativeToScVal, rpc, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";

const VAULT_WASM = Buffer.from("policy guard wasm");
process.env.DEPLOYER_SECRET = Keypair.random().secret();
process.env.RELAYER_SECRET = Keypair.random().secret();
process.env.POLICY_GUARD_ACCEPTED_WASM_HASHES = createHash("sha256").update(VAULT_WASM).digest("hex");
const SIGNED_WASM = Buffer.from("signed vault wasm");
process.env.SIGNED_VAULT_WASM_HASH = createHash("sha256").update(SIGNED_WASM).digest("hex");
const { relayerKp } = await import("../src/config.js");
const { assertCallerSigned, relay, RelayRefused } = await import("../src/relayer.js");
const { rpcServer, TOKEN } = await import("../../agent/src/stellar.js");

const contractId = (fill: number) => StrKey.encodeContract(Buffer.alloc(32, fill));
const PASSKEY = contractId(1);
const VAULT = contractId(2);
const SIGNED_VAULT = contractId(4);
const HASH = "ab".repeat(32);

const call = (contract: string, functionName: string, args: xdr.ScVal[] = []) =>
  new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName, args });

const signedBy = (who: string) =>
  new xdr.SorobanAddressCredentials({
    address: new Address(who).toScAddress(),
    nonce: 1n,
    signatureExpirationLedger: 100,
    signature: xdr.ScVal.scvVoid(),
  });
const v1 = (who: string) => xdr.SorobanCredentials.sorobanCredentialsAddress(signedBy(who));
const v2 = (who: string) => xdr.SorobanCredentials.sorobanCredentialsAddressV2(signedBy(who));

const entry = (credentials: xdr.SorobanCredentials, args = call(VAULT, "revoke")) =>
  new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(args),
      subInvocations: [],
    }),
  });

/** What the browser posts to /api/relay. */
const post = (args: xdr.InvokeContractArgs, credentials: xdr.SorobanCredentials[]) =>
  relay(
    xdr.HostFunction.hostFunctionTypeInvokeContract(args).toXDR("base64"),
    credentials.map((c) => entry(c, args).toXDR("base64")),
  );

/** A network that accepts everything, unless `rejects` says what simulation answers. */
function network(rejects?: string) {
  const sent: Transaction[] = [];
  mock.method(rpcServer, "getContractWasmByContractId", async (id: string) => {
    if (id === SIGNED_VAULT) return SIGNED_WASM;
    if (id !== VAULT) throw new Error("not a vault");
    return VAULT_WASM;
  });
  mock.method(rpcServer, "getAccount", async (id: string) => new Account(id, "1"));
  mock.method(rpcServer, "prepareTransaction", async (tx: Transaction) => {
    if (rejects) throw new Error(rejects);
    return tx;
  });
  mock.method(rpcServer, "sendTransaction", async (tx: Transaction) => {
    sent.push(tx);
    return { status: "PENDING", hash: HASH };
  });
  mock.method(rpcServer, "pollTransaction", async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS, ledger: 7 }));
  return sent;
}
afterEach(() => mock.restoreAll());

const deposit = call(TOKEN, "transfer", [
  new Address(PASSKEY).toScVal(),
  new Address(VAULT).toScVal(),
  nativeToScVal(100_000_000n, { type: "i128" }),
]);

test("a call signed with V1 or V2 credentials is accepted", () => {
  assert.doesNotThrow(() => assertCallerSigned([entry(v1(Keypair.random().publicKey()))]));
  assert.doesNotThrow(() => assertCallerSigned([entry(v2(PASSKEY))]));
});

test("an unsigned call is refused", () => {
  assert.throws(() => assertCallerSigned([]), RelayRefused);
});

test("source-account entries are refused, also next to a signed one", () => {
  const source = xdr.SorobanCredentials.sorobanCredentialsSourceAccount();
  assert.throws(() => assertCallerSigned([entry(source)]), RelayRefused);
  assert.throws(() => assertCallerSigned([entry(v2(PASSKEY)), entry(source)]), RelayRefused);
});

test("nothing can be authorized in the relayer's own name, in either format", () => {
  assert.throws(() => assertCallerSigned([entry(v1(relayerKp.publicKey()))]), /own behalf/);
  assert.throws(() => assertCallerSigned([entry(v2(relayerKp.publicKey()))]), /own behalf/);
});

test("a passkey's deposit and owner calls are paid for and sent with their signature intact", async () => {
  const sent = network();
  const calls = [deposit, ...["set_policy", "revoke", "withdraw"].map((fn) => call(VAULT, fn))];
  for (const args of calls) {
    const out = await post(args, [v2(PASSKEY)]);
    assert.equal(out.hash, HASH);
    const op = sent.at(-1)!.operations[0];
    assert.ok(op?.type === "invokeHostFunction");
    assert.deepEqual(op.auth?.map((a) => a.toXDR("base64")), [entry(v2(PASSKEY), args).toXDR("base64")]);
  }
  assert.equal(sent.length, calls.length);
});

test("a passkey signature doesn't widen what the relayer pays for", async () => {
  const sent = network();
  await assert.rejects(post(call(VAULT, "pay"), [v2(PASSKEY)]), RelayRefused);
  const elsewhere = call(TOKEN, "transfer", [
    new Address(PASSKEY).toScVal(),
    new Address(contractId(3)).toScVal(),
    nativeToScVal(1n, { type: "i128" }),
  ]);
  await assert.rejects(post(elsewhere, [v2(PASSKEY)]), RelayRefused);
  assert.equal(sent.length, 0);
});

test("a call whose signature the network rejects is never sent", async () => {
  const sent = network("HostError: Error(Auth, InvalidAction)");
  await assert.rejects(post(deposit, [v2(PASSKEY)]), /InvalidAction/);
  assert.equal(sent.length, 0);
});

test("a passkey owner's signed-payment calls are paid for, and nothing the agent does is", async () => {
  const sent = network();
  for (const fn of ["sign_payment", "cancel", "cancel_all", "withdraw"]) await post(call(SIGNED_VAULT, fn), [v2(PASSKEY)]);
  assert.equal(sent.length, 4);
  await assert.rejects(post(call(SIGNED_VAULT, "pay"), [v2(PASSKEY)]), RelayRefused);
  await assert.rejects(post(call(VAULT, "sign_payment"), [v2(PASSKEY)]), RelayRefused);
  assert.equal(sent.length, 4);
});
