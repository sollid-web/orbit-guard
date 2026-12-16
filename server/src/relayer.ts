/**
 * Fee-sponsoring relayer compatible with smart-account-kit's RelayerClient
 * (POST {func, auth} -> {success, data: {hash, status}}).
 *
 * It is deliberately NOT an open relayer. It only pays for:
 *   - deploying a smart account from the approved Wasm (passkey sign-up)
 *   - owner calls on a PolicyGuard vault (set_policy / revoke / transfer_ownership)
 *   - native-XLM transfers whose destination is a PolicyGuard vault (funding)
 */
import { Address, BASE_FEE, Operation, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, rpcServer, TOKEN } from "../../agent/src/stellar.js";
import { relayerKp, SMART_ACCOUNT_WASM_HASH } from "./config.js";
import { isPolicyGuard } from "./paywall.js";

const OWNER_FNS = new Set(["set_policy", "revoke", "transfer_ownership"]);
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
    if (OWNER_FNS.has(fn) && (await isPolicyGuard(target))) return `PolicyGuard.${fn}`;
    if (target === TOKEN && fn === "transfer" && call.args.length === 3) {
      const to = call.args[1];
      if (to.type === "scvAddress") {
        const dest = Address.fromScAddress(to.address).toString();
        if (await isPolicyGuard(dest)) return "fund PolicyGuard vault";
      }
    }
    throw new RelayRefused(`Relayer does not sponsor ${fn} on ${target}`);
  }
  throw new RelayRefused(`Unsupported host function ${func.type}`);
}

/** Wrap {func, auth}, pay the fee, submit and wait. */
export async function relay(funcB64: string, authB64: string[]) {
  const func = xdr.HostFunction.fromXDR(funcB64, "base64");
  const auth = authB64.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  const purpose = await allowed(func);

  const source = await rpcServer.getAccount(relayerKp.publicKey());
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(60)
    .build();
  const prepared = await rpcServer.prepareTransaction(tx);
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
