import type { OracleState } from "../lib/chain"
import { labContract, short } from "../lib/config"
import { Sparkline } from "./ui"

const MAX_AGE_S = 600

export function OraclePanel({ data, error, reflector }: { data?: OracleState; error?: string; reflector: string }) {
	const fresh = data ? data.ageSeconds <= MAX_AGE_S : false
	const spread = data?.poolPrice ? ((data.poolPrice - data.price) / data.price) * 100 : null
	return (
		<section className="panel panel-secondary">
			<header className="panel-head">
				<h2>Oracle telemetry</h2>
				<a className="chip link" href={labContract(reflector)} target="_blank" rel="noreferrer">
					Reflector SEP-40 · {short(reflector)} ↗
				</a>
			</header>
			{error && !data ? (
				<p className="bad-text">Oracle read failed: {error}</p>
			) : (
				<>
					<div className="oracle-price">
						<span className="big mono">{data ? `$${data.price.toFixed(5)}` : "…"}</span>
						<span className="muted">XLM / USD</span>
						{data?.changePct !== null && data?.changePct !== undefined && (
							<span className={data.changePct >= 0 ? "up-text" : "down-text"}>
								{data.changePct >= 0 ? "▲" : "▼"} {Math.abs(data.changePct).toFixed(3)}%
							</span>
						)}
					</div>
					<Sparkline points={data?.series.map((s) => s.p) ?? []} />
					<dl className="kv">
						<dt>Freshness</dt>
						<dd>
							<span className={`badge ${fresh ? "badge-live" : "badge-bad"}`}>{fresh ? "FRESH" : "STALE"}</span>{" "}
							<span className="mono">{data ? `${data.ageSeconds}s old` : "—"}</span>
							<span className="muted"> · max {MAX_AGE_S}s (server) / 900s (contract)</span>
						</dd>
						<dt>σ 1h</dt>
						<dd className="mono">{data?.volatility1hPct != null ? `${data.volatility1hPct.toFixed(3)}%` : "—"}</dd>
						<dt>Soroswap pool</dt>
						<dd className="mono">
							{data?.poolPrice ? `$${data.poolPrice.toFixed(5)}` : "—"}
							{spread !== null && (
								<span className={Math.abs(spread) <= 3 ? "live-text" : "bad-text"}>
									{" "}
									({spread >= 0 ? "+" : ""}
									{spread.toFixed(2)}% vs oracle)
								</span>
							)}
						</dd>
						<dt>On-chain guard</dt>
						<dd>swap reverts if pool &lt; oracle − 3% or price &gt; 900s old</dd>
					</dl>
				</>
			)}
		</section>
	)
}
