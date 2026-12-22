import type { VaultState } from "../lib/chain"
import { fmtXlm } from "../lib/config"
import { Addr, Countdown } from "./ui"

export function StateStrip({
	state,
	error,
	ownerAddress,
	priceStroops,
}: {
	state?: VaultState
	error?: string
	ownerAddress?: string
	priceStroops: bigint
}) {
	const p = state?.policy
	const remaining = p ? p.max_spend - p.spent : 0n
	const usedPct = p && p.max_spend > 0n ? Number((p.spent * 10000n) / p.max_spend) / 100 : 0
	const lowBudget = p ? remaining < priceStroops : false

	return (
		<section className="strip" aria-label="Live on-chain vault state">
			<div className="tile tile-hero">
				<div className="tile-label">Vault XLM</div>
				<div className="tile-value">{fmtXlm(state?.xlm)}</div>
				<div className="tile-sub">native SAC balance</div>
			</div>
			<div className="tile tile-hero">
				<div className="tile-label">Vault USDC</div>
				<div className="tile-value">{fmtXlm(state?.usdc, 4)}</div>
				<div className="tile-sub">Soroswap hedge proceeds</div>
			</div>
			<div className={`tile ${lowBudget ? "tile-warn" : ""}`}>
				<div className="tile-label">Agent budget</div>
				<div className="tile-value">
					{p ? fmtXlm(remaining) : "—"}
					<span className="tile-unit"> / {p ? fmtXlm(p.max_spend) : "—"} XLM</span>
				</div>
				<div className="meter" aria-label={`${usedPct}% of session budget used`}>
					<span style={{ width: `${usedPct}%` }} />
				</div>
			</div>
			<div className="tile">
				<div className="tile-label">x402 pay cooldown</div>
				<div className="tile-value tile-value-sm">{p ? <Countdown lastMs={p.last_payment_ms} cooldownMs={p.cooldown_ms} /> : "—"}</div>
				<div className="tile-sub mono">{p ? `${p.cooldown_ms.toString()} ms window` : ""}</div>
			</div>
			<div className="tile">
				<div className="tile-label">Swap cooldown</div>
				<div className="tile-value tile-value-sm">{p ? <Countdown lastMs={p.last_swap_ms} cooldownMs={p.cooldown_ms} /> : "—"}</div>
				<div className="tile-sub mono">independent of pay</div>
			</div>
			<div className="tile">
				<div className="tile-label">Agent authority</div>
				<div className={`tile-value tile-value-sm ${p ? "live-text" : "bad-text"}`}>{state ? (p ? "AUTHORIZED" : "REVOKED") : "—"}</div>
				<div className="tile-sub">
					owner {state ? <Addr value={state.owner} you={ownerAddress === state.owner} /> : "—"}
				</div>
			</div>
			<div className="strip-foot">
				{error ? (
					<span className="bad-text">RPC error: {error}</span>
				) : (
					<span>
						<span className="pulse" /> polling Stellar Testnet RPC every 5 s · ledger{" "}
						<span className="mono">{state?.ledger ?? "…"}</span>
					</span>
				)}
			</div>
		</section>
	)
}
