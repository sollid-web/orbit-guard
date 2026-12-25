import type { VaultState } from "../lib/chain"
import { fmtXlm } from "../lib/config"
import { Addr, Countdown, StatusPill } from "./ui"

export function StateStrip({
	state,
	error,
	ownerAddress,
	priceStroops,
	full = false,
}: {
	state?: VaultState
	error?: string
	ownerAddress?: string
	priceStroops: bigint
	/** All six readings (Vault tab) instead of the four that matter for the demo. */
	full?: boolean
}) {
	const p = state?.policy
	const remaining = p ? p.max_spend - p.spent : 0n
	const leftPct = p && p.max_spend > 0n ? Number((remaining * 10000n) / p.max_spend) / 100 : 0
	const lowBudget = p ? remaining < priceStroops : false

	return (
		<section className={`strip ${full ? "strip-full" : ""}`} aria-label="Live on-chain vault state">
			<div className="tile tile-hero">
				<div className="tile-label">Vault XLM</div>
				<div className="tile-value">{fmtXlm(state?.xlm)}</div>
				<div className="tile-sub">what an attacker wants</div>
			</div>
			<div className="tile tile-hero">
				<div className="tile-label">Vault USDC</div>
				<div className="tile-value">{fmtXlm(state?.usdc, 4)}</div>
				<div className="tile-sub">from the agent’s swaps</div>
			</div>
			<div className={`tile ${lowBudget ? "tile-warn" : ""}`}>
				<div className="tile-label">Agent can still spend</div>
				<div className="tile-value">
					{p ? fmtXlm(remaining) : "—"}
					<span className="tile-unit"> / {p ? fmtXlm(p.max_spend) : "—"} XLM</span>
				</div>
				<div className="meter" role="img" aria-label={`${leftPct}% of the session budget left`}>
					<span style={{ width: `${leftPct}%` }} />
				</div>
			</div>
			<div className="tile">
				<div className="tile-label">Pay cooldown</div>
				<div className="tile-value tile-value-sm">{p ? <Countdown lastMs={p.last_payment_ms} cooldownMs={p.cooldown_ms} /> : "—"}</div>
				<div className="tile-sub">{p && <><span className="num">{Number(p.cooldown_ms) / 1000} s</span> between payments</>}</div>
			</div>
			{full && (
				<>
					<div className="tile">
						<div className="tile-label">Swap cooldown</div>
						<div className="tile-value tile-value-sm">{p ? <Countdown lastMs={p.last_swap_ms} cooldownMs={p.cooldown_ms} /> : "—"}</div>
						<div className="tile-sub">its own timer</div>
					</div>
					<div className="tile">
						<div className="tile-label">Agent authority</div>
						<div className="tile-value tile-value-sm">
							<StatusPill variant={!state ? "pending" : p ? "approved" : "blocked"}>{!state ? "Reading" : p ? "Authorized" : "Revoked"}</StatusPill>
						</div>
						<div className="tile-sub">
							owner {state ? <Addr value={state.owner} you={ownerAddress === state.owner} /> : "—"}
						</div>
					</div>
				</>
			)}
			<div className="strip-foot">
				{error ? (
					<span className="bad-text">RPC error: {error}</span>
				) : (
					<span>
						<span className="pulse" /> Live from Stellar Testnet · ledger{" "}
						<span className="num">{state?.ledger ?? "…"}</span>
					</span>
				)}
			</div>
		</section>
	)
}
