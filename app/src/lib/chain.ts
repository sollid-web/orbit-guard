/** Browser-side, read-only Stellar RPC access (no keys, no server in the path). */
import { Account, Address, BASE_FEE, Contract, nativeToScVal, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk"
import type { AppConfig } from "./config"

export type Policy = {
	max_spend: bigint
	cooldown_ms: bigint
	spent: bigint
	last_payment_ms: bigint
	last_swap_ms: bigint
	payees: string[]
}

export type VaultState = {
	owner: string
	policy: Policy | null
	xlm: bigint
	usdc: bigint
	ledger: number
	fetchedAt: number
}

export type OracleState = {
	price: number
	ageSeconds: number
	series: { t: number; p: number }[]
	changePct: number | null
	volatility1hPct: number | null
	poolPrice: number | null
	fetchedAt: number
}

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
}

export function explainError(e: unknown): string {
	const msg = e instanceof Error ? e.message : String(e)
	const m = /Error\(Contract, #(\d+)\)/.exec(msg)
	if (m) return `PolicyGuard: ${GUARD_ERRORS[Number(m[1])] ?? `error #${m[1]}`}`
	if (/Error\(Auth, InvalidAction\)/.test(msg)) return "Not authorized: only the vault owner can sign this"
	if (/rejected|declined|cancel/i.test(msg)) return "Request was cancelled in the wallet"
	return msg.split("\n")[0]?.slice(0, 220) ?? msg
}

export class Chain {
	readonly server: rpc.Server
	constructor(readonly cfg: AppConfig) {
		this.server = new rpc.Server(cfg.rpcUrl)
	}

	async read(contractId: string, fn: string, args: xdr.ScVal[] = []): Promise<unknown> {
		const tx = new TransactionBuilder(new Account(this.cfg.agent, "0"), {
			fee: BASE_FEE,
			networkPassphrase: this.cfg.networkPassphrase,
		})
			.addOperation(new Contract(contractId).call(fn, ...args))
			.setTimeout(30)
			.build()
		const sim = await this.server.simulateTransaction(tx)
		if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error)
		return sim.result ? scValToNative(sim.result.retval) : undefined
	}

	async vault(vaultId: string): Promise<VaultState> {
		const vaultAddr = new Address(vaultId).toScVal()
		const [owner, policy, xlm, usdc, latest] = await Promise.all([
			this.read(vaultId, "owner"),
			this.read(vaultId, "get_policy", [new Address(this.cfg.agent).toScVal()]),
			this.read(this.cfg.token, "balance", [vaultAddr]),
			this.read(this.cfg.quoteToken, "balance", [vaultAddr]).catch(() => 0n),
			this.server.getLatestLedger(),
		])
		return {
			owner: owner as string,
			policy: (policy as Policy | undefined) ?? null,
			xlm: xlm as bigint,
			usdc: usdc as bigint,
			ledger: latest.sequence,
			fetchedAt: Date.now(),
		}
	}

	async oracle(): Promise<OracleState> {
		const xlmAsset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("XLM")])
		const [decimals, history, amounts] = await Promise.all([
			this.read(this.cfg.reflector, "decimals"),
			this.read(this.cfg.reflector, "prices", [xlmAsset, xdr.ScVal.scvU32(13)]),
			this.read(this.cfg.router, "router_get_amounts_out", [
				nativeToScVal(10_000_000n, { type: "i128" }),
				xdr.ScVal.scvVec([new Address(this.cfg.token).toScVal(), new Address(this.cfg.quoteToken).toScVal()]),
			]).catch(() => null),
		])
		const scale = 10 ** Number(decimals)
		const toS = (t: bigint) => Number(t > 10_000_000_000n ? t / 1000n : t)
		const series = ((history as { price: bigint; timestamp: bigint }[] | undefined) ?? [])
			.map((p) => ({ t: toS(p.timestamp), p: Number(p.price) / scale }))
			.sort((a, b) => a.t - b.t)
		const last = series[series.length - 1]
		const prev = series[series.length - 2]
		if (!last) throw new Error("Reflector returned no XLM history")
		const rets = series.slice(1).map((x, i) => Math.log(x.p / (series[i]?.p ?? x.p)))
		const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1)
		const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1))
		const out = Array.isArray(amounts) ? (amounts as bigint[])[1] : undefined
		return {
			price: last.p,
			ageSeconds: Math.floor(Date.now() / 1000) - last.t,
			series,
			changePct: prev ? ((last.p - prev.p) / prev.p) * 100 : null,
			volatility1hPct: rets.length ? sd * Math.sqrt(12) * 100 : null,
			poolPrice: out !== undefined ? Number(out) / 1e7 : null,
			fetchedAt: Date.now(),
		}
	}

	async accountXlm(address: string): Promise<bigint | null> {
		try {
			return (await this.read(this.cfg.token, "balance", [new Address(address).toScVal()])) as bigint
		} catch {
			return null
		}
	}
}
