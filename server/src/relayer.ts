/**
 * Fee-sponsoring relayer compatible with smart-account-kit's RelayerClient
 * (POST {func, auth} -> {success, data: {hash, status}}).
 *
 * It is deliberately NOT an open relayer. It only pays for:
 *   - deploying a smart account from the approved Wasm (passkey sign-up)
 *   - owner calls on a PolicyGuard vault (set_policy / revoke / transfer_ownership / withdraw)
 *   - owner calls on a SignedVault (sign_payment / cancel / cancel_all / transfer_ownership / withdraw)
 *   - native-XLM transfers whose destination is one of these vaults (funding)
 */
import { Address, BASE_FEE, Operation, rpc, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, rpcServer, TOKEN } from "../../agent/src/stellar.js";
import { relayerKp, SIGNED_VAULT_WASM_HASH, SMART_ACCOUNT_WASM_HASH } from "./config.js";
import { isPolicyGuard } from "./paywall.js";

const OWNER_FNS = new Set(["set_policy", "revoke", "transfer_ownership", "withdraw"]);
const SIGNED_OWNER_FNS = new Set(["sign_payment", "cancel", "cancel_all", "transfer_ownership", "withdraw"]);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export class RelayRefused extends Error {}

async function allowed(func: xdr.HostFunction): Promise<string> {
  if (func.type === "hostFunctionTypeCreateContractV2") {
    const exe = func.createContractV2.executable;
    if (exe.type === "contractExecutableWasm" && hex(exe.wasmHash.value) === SMART_ACCOUNT_WASM_HASH) {
      return "deploy passkey smart account";
    }
    throw new RelayRefused("Only the approved smart-account Wasm may be deployed through this relayer");
  }
  if (func.type === "hostFunctionTypeInvokeContract") {
    const call = func.invokeContract;
    const target = Address.fromScAddress(call.contractAddress).toString();
    const fn = call.functionName.toString();
    if (SIGNED_VAULT_WASM_HASH && SIGNED_OWNER_FNS.has(fn) && (await isPolicyGuard(target, [SIGNED_VAULT_WASM_HASH]))) return `SignedVault.${fn}`;
    if (OWNER_FNS.has(fn) && (await isPolicyGuard(target))) return `PolicyGuard.${fn}`;
    if (target === TOKEN && fn === "transfer" && call.args.length === 3) {
      const to = call.args[1];
      const from = call.args[0];
      if (to.type === "scvAddress" && from.type === "scvAddress") {
        const src = Address.fromScAddress(from.address).toString();
        if (src === relayerKp.publicKey()) throw new RelayRefused("Relayer funds cannot be transferred");
        const dest = Address.fromScAddress(to.address).toString();
        if (await isPolicyGuard(dest)) return "fund PolicyGuard vault";
      }
    }
    throw new RelayRefused(`Relayer does not sponsor ${fn} on ${target}`);
  }
  throw new RelayRefused(`Unsupported host function ${func.type}`);
}

/**
 * The relayer is the transaction source, so any auth entry with
 * source-account credentials would be authorized by the relayer's own
 * signature. Only accept entries signed by someone else (address
 * credentials, V1 or V2), never for the relayer's address, and require at least one:
 * with `auth: []`, prepareTransaction would fill in source-account entries
 * from simulation and the relayer would authorize the call itself.
 */
export function assertCallerSigned(auth: xdr.SorobanAuthorizationEntry[]) {
  if (auth.length === 0) throw new RelayRefused("Relayed calls must carry the caller's signed auth entries");
  for (const entry of auth) {
    // Passkey smart accounts sign V2 credentials (CAP-71); classic keys still sign V1.
    const cred =
      entry.credentials.type === "sorobanCredentialsAddress"
        ? entry.credentials.address
        : entry.credentials.type === "sorobanCredentialsAddressV2"
          ? entry.credentials.addressV2
          : null;
    if (!cred) throw new RelayRefused("Only address-signed auth entries are accepted by this relayer");
    const who = Address.fromScAddress(cred.address).toString();
    if (who === relayerKp.publicKey()) throw new RelayRefused("Relayer cannot authorize calls on its own behalf");
  }
}

function invokeOpAuth(tx: Transaction): xdr.SorobanAuthorizationEntry[] {
  const op = tx.operations[0];
  if (tx.operations.length !== 1 || op?.type !== "invokeHostFunction") throw new RelayRefused("Unexpected transaction shape");
  return op.auth ?? [];
}

/** Wrap {func, auth}, pay the fee, submit and wait. */
export async function relay(funcB64: string, authB64: string[]) {
  const func = xdr.HostFunction.fromXDR(funcB64, "base64");
  const auth = authB64.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  assertCallerSigned(auth);
  const purpose = await allowed(func);

  const source = await rpcServer.getAccount(relayerKp.publicKey());
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(60)
    .build();
  const prepared = await rpcServer.prepareTransaction(tx);
  // Re-check what will actually be signed (prepareTransaction may rewrite auth).
  assertCallerSigned(invokeOpAuth(prepared));
  prepared.sign(relayerKp);
  const sent = await rpcServer.sendTransaction(prepared);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw new Error(`submission ${sent.status}`);
  }
  const res = await rpcServer.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 500 });
  if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`transaction ${sent.hash} ${res.status}`);
  }
  return { hash: sent.hash, status: "SUCCESS", purpose, ledger: res.ledger };
}
