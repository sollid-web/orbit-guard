import type { OracleState } from "../lib/chain"
import { labContract, short } from "../lib/config"
import { Sparkline, StatusPill } from "./ui"

/** The paid feed refuses older prices (server); the contract refuses swaps on them later. */
const SERVER_MAX_AGE_S = 600
const CONTRACT_MAX_AGE_S = 900
const MAX_SLIPPAGE_PCT = 3

export function OraclePanel({ data, error, reflector }: { data?: OracleState; error?: string; reflector: string }) {
	const age = data?.ageSeconds ?? 0
	const spread = data?.poolPrice ? ((data.poolPrice - data.price) / data.price) * 100 : null
	return (
		<section className="panel panel-secondary">
			<header className="panel-head">
				<h2>Live price check</h2>
			</header>
			{error && !data ? (
				<p className="bad-text">Couldn’t read the price: {error}</p>
			) : (
				<>
					<div className="oracle-price">
						<span className="big num">{data ? `$${data.price.toFixed(5)}` : "…"}</span>
						<span className="muted">XLM / USD</span>
						{data?.changePct !== null && data?.changePct !== undefined && (
							<span className={`num ${data.changePct >= 0 ? "up-text" : "down-text"}`}>
								{data.changePct >= 0 ? "▲" : "▼"} {Math.abs(data.changePct).toFixed(3)}%
							</span>
						)}
					</div>
					<Sparkline points={data?.series.map((s) => s.p) ?? []} />
					<div className="gauges">
						<div className="gauge">
							<div className="gauge-head">
								<span>Price age</span>
								<StatusPill variant={!data ? "pending" : age > CONTRACT_MAX_AGE_S ? "failed" : age > SERVER_MAX_AGE_S ? "pending" : "approved"}>
									{!data ? "Reading" : age > CONTRACT_MAX_AGE_S ? "Too old" : age > SERVER_MAX_AGE_S ? "Ageing" : "Fresh"}
								</StatusPill>
							</div>
							<div className="gauge-track">
								{data && <span className={`gauge-fill ${age > CONTRACT_MAX_AGE_S ? "is-bad" : ""}`} style={{ width: `${Math.min(100, (age / CONTRACT_MAX_AGE_S) * 100)}%` }} />}
							</div>
							<div className="gauge-foot">
								<span className="num">{data ? `${age} s` : "—"}</span>
								<span>Swaps stop after <span className="num">{CONTRACT_MAX_AGE_S} s</span></span>
							</div>
						</div>
						<div className="gauge">
							<div className="gauge-head">
								<span>Swap price against market</span>
								<StatusPill variant={spread === null ? "pending" : spread < -MAX_SLIPPAGE_PCT ? "failed" : "approved"}>
									{spread === null ? (data ? "No quote" : "Reading") : spread < -MAX_SLIPPAGE_PCT ? "Too low" : "Fair"}
								</StatusPill>
							</div>
							{/* Scale: −6% to +6%. The contract blocks a swap only on the low side. */}
							<div className="gauge-track is-gap">
								<span className="gauge-stop" />
								<span className="gauge-mid" />
								{spread !== null && <span className="gauge-needle" style={{ left: `${Math.min(99, Math.max(1, ((spread + 6) / 12) * 100))}%` }} />}
							</div>
							<div className="gauge-foot">
								<span className="num">{spread === null ? "—" : `${spread >= 0 ? "+" : "−"}${Math.abs(spread).toFixed(2)}%`}</span>
								<span>Swaps stop below <span className="num">−{MAX_SLIPPAGE_PCT}%</span></span>
							</div>
						</div>
					</div>
					<details className="more">
						<summary>Details</summary>
						<dl className="kv">
							<dt>Swap price</dt>
							<dd className="num">{data?.poolPrice ? `$${data.poolPrice.toFixed(5)}` : "—"}</dd>
							<dt>Price swings, last hour</dt>
							<dd className="num">{data?.volatility1hPct != null ? `${data.volatility1hPct.toFixed(3)}%` : "—"}</dd>
							<dt>Paid price feed</dt>
							<dd>Stops selling prices older than {SERVER_MAX_AGE_S} s</dd>
							<dt>Source</dt>
							<dd>
								<a className="link" href={labContract(reflector)} target="_blank" rel="noreferrer">
									Reflector price feed · {short(reflector)} ↗
								</a>
							</dd>
						</dl>
					</details>
				</>
			)}
		</section>
	)
}
