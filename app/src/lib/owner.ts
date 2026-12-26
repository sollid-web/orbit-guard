/**
 * Owner sessions: a browser wallet (Freighter/Varial etc. via Stellar Wallets
 * Kit) or a passkey smart account (smart-account-kit, fees sponsored by the
 * OrbitGuard relayer). Both sign PolicyGuard owner calls directly — no CLI keys.
 */
import { Networks, StellarWalletsKit, SwkAppDarkTheme } from "@creit.tech/stellar-wallets-kit"
import { defaultModules } from "@creit.tech/stellar-wallets-kit/modules/utils"
import { Address, BASE_FEE, Contract, contract, nativeToScVal, rpc, TransactionBuilder } from "@stellar/stellar-sdk"
import { IndexedDBStorage, SmartAccountKit } from "smart-account-kit"
import type { Chain } from "./chain"
import { SERVER_URL, type AppConfig } from "./config"

export type OwnerMethod = "set_policy" | "revoke" | "transfer_ownership" | "withdraw" | "sign_payment" | "cancel" | "cancel_all"

export interface OwnerSession {
	kind: "wallet" | "passkey"
	address: string
	label: string
	/** `wasmHash` says which kind of vault it is; PolicyGuard when left out. */
	invoke(vault: string, method: OwnerMethod, args: Record<string, unknown>, wasmHash?: string): Promise<string>
	fund(vault: string, amountXlm: number): Promise<string>
	disconnect(): Promise<void>
}

type Methods = Record<string, (args: Record<string, unknown>) => Promise<contract.AssembledTransaction<unknown>>>

const clients = new Map<string, Promise<contract.Client>>()
function policyGuardClient(cfg: AppConfig, vault: string, publicKey: string, signTransaction?: contract.ClientOptions["signTransaction"], wasmHash = cfg.policyGuardWasmHash) {
	const key = `${vault}:${publicKey}`
	if (!clients.has(key)) {
		clients.set(
			key,
			contract.Client.fromWasmHash(
				wasmHash,
				{ contractId: vault, rpcUrl: cfg.rpcUrl, networkPassphrase: cfg.networkPassphrase, publicKey, signTransaction },
				"hex",
			),
		)
	}
	return clients.get(key)!
}

// ------------------------------------------------------------------ wallet

let walletKitReady = false
function initWalletKit() {
	if (walletKitReady) return
	StellarWalletsKit.init({ modules: defaultModules(), network: Networks.TESTNET, theme: SwkAppDarkTheme })
	walletKitReady = true
}

async function sendAndWait(server: rpc.Server, signedXdr: string, passphrase: string): Promise<string> {
	const tx = TransactionBuilder.fromXDR(signedXdr, passphrase)
	const sent = await server.sendTransaction(tx)
	if (sent.status === "ERROR") throw new Error(`Submission failed: ${sent.errorResult?.result.type ?? "error"}`)
	const res = await server.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 750 })
	if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Transaction ${res.status}`)
	return sent.hash
}

export async function connectWallet(cfg: AppConfig, chain: Chain): Promise<OwnerSession> {
	initWalletKit()
	const { address } = await StellarWalletsKit.authModal()
	const signTransaction: contract.ClientOptions["signTransaction"] = (xdr) =>
		StellarWalletsKit.signTransaction(xdr, { networkPassphrase: cfg.networkPassphrase, address })

	return {
		kind: "wallet",
		address,
		label: "Browser wallet",
		async invoke(vault, method, args, wasmHash) {
			const client = (await policyGuardClient(cfg, vault, address, signTransaction, wasmHash)) as unknown as Methods
			const tx = await client[method]!(args)
			const sent = await tx.signAndSend()
			const hash = sent.sendTransactionResponse?.hash
			if (!hash) throw new Error("No transaction hash returned")
			return hash
		},
		async fund(vault, amountXlm) {
			const source = await chain.server.getAccount(address)
			const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: cfg.networkPassphrase })
				.addOperation(
					new Contract(cfg.token).call(
						"transfer",
						new Address(address).toScVal(),
						new Address(vault).toScVal(),
						nativeToScVal(BigInt(Math.round(amountXlm * 1e7)), { type: "i128" }),
					),
				)
				.setTimeout(60)
				.build()
			const prepared = await chain.server.prepareTransaction(tx)
			const { signedTxXdr } = await StellarWalletsKit.signTransaction(prepared.toXDR(), {
				networkPassphrase: cfg.networkPassphrase,
				address,
			})
			return sendAndWait(chain.server, signedTxXdr, cfg.networkPassphrase)
		},
		async disconnect() {
			await StellarWalletsKit.disconnect()
		},
	}
}

// ------------------------------------------------------------------ passkey

let kit: SmartAccountKit | undefined
function passkeyKit(cfg: AppConfig) {
	kit ??= new SmartAccountKit({
		rpcUrl: cfg.rpcUrl,
		networkPassphrase: cfg.networkPassphrase,
		accountWasmHash: cfg.smartAccount.accountWasmHash,
		webauthnVerifierAddress: cfg.smartAccount.webauthnVerifierAddress,
		relayerUrl: `${SERVER_URL}/api/relay`,
		storage: new IndexedDBStorage(),
		rpName: "OrbitGuard",
	})
	return kit
}

function passkeySession(cfg: AppConfig, k: SmartAccountKit, contractId: string): OwnerSession {
	return {
		kind: "passkey",
		address: contractId,
		label: "Passkey smart account",
		async invoke(vault, method, args, wasmHash) {
			// Simulate with the relayer as source; the passkey signs only the
			// owner's auth entry and the relayer pays the fee.
			const client = (await policyGuardClient(cfg, vault, cfg.relayer, undefined, wasmHash)) as unknown as Methods
			const tx = await client[method]!(args)
			const res = await k.signAndSubmit(tx)
			if (!res.success) throw new Error(res.error.message)
			return res.hash
		},
		async fund(vault, amountXlm) {
			const res = await k.transfer(cfg.token, vault, amountXlm)
			if (!res.success) throw new Error(res.error.message)
			return res.hash
		},
		async disconnect() {
			await k.disconnect()
		},
	}
}

export async function createPasskey(cfg: AppConfig): Promise<OwnerSession> {
	const k = passkeyKit(cfg)
	const r = await k.createWallet("OrbitGuard", `vault-owner-${new Date().toISOString().slice(0, 10)}`, {
		autoSubmit: true,
		autoFund: true,
		nativeTokenContract: cfg.token,
	})
	if (r.submitResult && !r.submitResult.success) throw new Error(r.submitResult.error.message)
	return passkeySession(cfg, k, r.contractId)
}

export async function signInPasskey(cfg: AppConfig, prompt = true): Promise<OwnerSession | null> {
	const k = passkeyKit(cfg)
	const r = await k.connectWallet(prompt ? { prompt: true } : undefined)
	return r ? passkeySession(cfg, k, r.contractId) : null
}

export async function friendbot(address: string) {
	const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`)
	if (!res.ok && res.status !== 400) throw new Error(`Friendbot answered ${res.status}`)
}

export async function deployVault(owner: string, kind: "vaults" | "signed-vaults" = "vaults"): Promise<{ contractId: string; txHash?: string }> {
	const res = await fetch(`${SERVER_URL}/api/${kind}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ owner }),
	})
	const body = (await res.json()) as { contractId?: string; txHash?: string; error?: string }
	if (!res.ok || !body.contractId) throw new Error(body.error ?? `HTTP ${res.status}`)
	return { contractId: body.contractId, txHash: body.txHash }
}
