/**
 * Signed payments: deploys a SignedVault for an owner and runs the live robbery tests on it.
 * The server can sign payments only for its own demo vault. Every other vault needs its owner.
 */
import { Address, contract, nativeToScVal } from "@stellar/stellar-sdk";
import { AGENT, step, type Emit, type Outcome } from "../../agent/src/core.js";
import { ATTACKER } from "../../agent/src/llm.js";
import { buyWithSigned, isOpen, payTwice, rob, signedPayments, vaultBalance, type SignedPayment } from "../../agent/src/signed.js";
import { NETWORK_PASSPHRASE, prepareCall, RPC_URL, Sequencer, submit, TOKEN, xlm } from "../../agent/src/stellar.js";
import { MERCHANT, ownerKp, PRICE, relayerKp, SIGNED_DEMO_VAULT, SIGNED_VAULT_WASM_HASH } from "./config.js";

const LOW = 15n * 10_000_000n;
const FULL = 25n * 10_000_000n;
const DAY_S = 86_400;

/** Keep money in the shared demo vault, so there is always something to steal. */
async function topUp(emit: Emit) {
  const balance = await vaultBalance(SIGNED_DEMO_VAULT!);
  if (balance >= LOW) return;
  await step(emit, "topup", "Top up demo vault", async () => {
    const args = [new Address(ownerKp.publicKey()).toScVal(), new Address(SIGNED_DEMO_VAULT!).toScVal(), nativeToScVal(FULL - balance, { type: "i128" })];
    const r = await submit(await prepareCall(ownerKp, await Sequencer.load(ownerKp.publicKey()), TOKEN, "transfer", args));
    if (r.status !== "SUCCESS") throw new Error(`could not top up the demo vault: ${r.error}`);
    return { txHash: r.hash, detail: `+${xlm(FULL - balance)} XLM` };
  });
}

/** An open payment to the demo shop. The demo owner signs a new one when its own vault has none. */
async function openShopPayment(vault: string, emit: Emit): Promise<SignedPayment | undefined> {
  const find = async () => {
    const now = Math.floor(Date.now() / 1000);
    return (await signedPayments(vault)).find((p) => isOpen(p, now) && p.to === MERCHANT && p.amount === PRICE);
  };
  const open = await find();
  if (open || vault !== SIGNED_DEMO_VAULT) return open;
  await step(emit, "sign", `Owner signs one payment: ${xlm(PRICE)} XLM to the demo shop`, async () => {
    const args = [
      new Address(AGENT).toScVal(),
      new Address(MERCHANT).toScVal(),
      nativeToScVal(PRICE, { type: "i128" }),
      nativeToScVal("1 price report from the demo shop", { type: "string" }),
      nativeToScVal(BigInt(Math.floor(Date.now() / 1000) + DAY_S), { type: "u64" }),
      nativeToScVal(1, { type: "u32" }),
      nativeToScVal(0n, { type: "u64" }),
    ];
    const r = await submit(await prepareCall(ownerKp, await Sequencer.load(ownerKp.publicKey()), vault, "sign_payment", args));
    if (r.status !== "SUCCESS") throw new Error(`the demo owner could not sign: ${r.error}`);
    return { txHash: r.hash, detail: "signing moves no money" };
  });
  return find();
}

const NOTHING_SIGNED: Outcome = { ok: false, summary: "Sign a payment to the demo shop first, then run this again", txHashes: {} };

export async function prepareSignedDemo(vault: string, emit: Emit) {
  if (vault === SIGNED_DEMO_VAULT) await topUp(emit);
}

export const SIGNED_ACTIONS: Record<string, (vault: string, emit: Emit) => Promise<Outcome>> = {
  rob: (vault, emit) => rob(vault, ATTACKER, emit),
  "signed-buy": async (vault, emit) => ((await openShopPayment(vault, emit)) ? buyWithSigned(vault, emit) : NOTHING_SIGNED),
  "signed-twice": async (vault, emit) => {
    const p = await openShopPayment(vault, emit);
    // A repeating payment would be refused as too soon, which tests another rule.
    return p && p.uses_left === 1 ? payTwice(vault, p.id, emit) : NOTHING_SIGNED;
  },
};

export async function deploySignedVault(owner: string) {
  if (!SIGNED_VAULT_WASM_HASH) throw new Error("Signed payments are not set up on this server");
  const { signTransaction } = contract.basicNodeSigner(relayerKp, NETWORK_PASSPHRASE);
  const deployTx = await contract.Client.deploy(
    { owner, token: TOKEN },
    { wasmHash: SIGNED_VAULT_WASM_HASH, format: "hex", rpcUrl: RPC_URL, networkPassphrase: NETWORK_PASSPHRASE, publicKey: relayerKp.publicKey(), signTransaction },
  );
  const sent = await deployTx.signAndSend();
  const client = sent.result as contract.Client;
  return { contractId: client.options.contractId, txHash: sent.sendTransactionResponse?.hash };
}
