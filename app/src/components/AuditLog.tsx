import type { Proof, RunResult } from "../lib/bench"
import { labContract, short } from "../lib/config"
import { TxLink } from "./ui"

const PROOF_LABELS: Record<string, string> = {
	setPolicy: "Owner set_policy",
	validPayment: "Valid x402 payment",
	oracleGuardedSwap: "Oracle-guarded Soroswap swap",
	hijackedTheft: "Hijacked AI theft → rejected",
	cooldownBurstPayment: "Burst payment #1",
	cooldownViolation: "Cooldown violation → rejected",
	overLimitViolation: "6 XLM drain → rejected",
	payeeViolation: "Unlisted payee → rejected",
	stolenHashPayment: "Payment a thief tried to redeem",
	ownerWithdraw: "Owner withdraw",
}
/** Proof transactions that the contract rejected on purpose. */
const REJECTED = new Set(["hijackedTheft", "cooldownViolation", "overLimitViolation", "payeeViolation"])
const ACTION_LABELS: Record<string, string> = {
	cycle: "AI treasury cycle",
	attack: "Prompt attack",
	cooldown: "Cooldown attack",
	overspend: "Overspend attack",
	replay: "Replay attack",
	reset: "Demo session reset",
	payee: "Payee attack",
	steal: "Stolen-hash attack",
	withdraw: "Owner withdraw",
}

export function AuditLog({
	proof,
	live,
	error,
}: {
	proof: Proof | null
	live: RunResult[]
	error?: string
}) {
	return (
		<section className="panel audit">
			<header className="panel-head">
				<h2>Full test run</h2>
				<span className="chip">Every transaction is public</span>
			</header>
			{error && (
				<p className="bad-text small">Could not load audit log: {error}</p>
			)}

			{proof && (
				<div className="proof">
					<div className="proof-head">
						<span className="badge badge-ok">VERIFIED PROOF</span>
						<span className="mono">{proof.checks.filter((c) => c.pass).length}/{proof.checks.length} checks</span>
						<span>
							<code>npm run demo</code> ·{" "}
							{new Date(proof.generatedAt).toLocaleString()} · vault{" "}
							<a
								className="mono link"
								href={labContract(proof.policyGuardContractId)}
								target="_blank"
								rel="noreferrer"
							>
								{short(proof.policyGuardContractId)} ↗
							</a>
						</span>
					</div>
					<ul className="proof-checks">
						{proof.checks.map((c) => (
							<li key={c.name}>
								<span className={`badge ${c.pass ? "badge-ok" : "badge-bad"}`}>{c.pass ? "PASS" : "FAIL"}</span>
								<span>{c.name}</span>
							</li>
						))}
					</ul>
					<div className="proof-txs">
						{Object.entries(proof.transactions)
							.filter((e): e is [string, string] => !!e[1])
							.map(([k, h]) => (
								<div key={k} className="proof-tx">
									<span className={`badge ${REJECTED.has(k) ? "badge-bad" : "badge-ok"}`}>
										{REJECTED.has(k) ? "REJECTED" : "SETTLED"}
									</span>
									<span className="proof-tx-label">{PROOF_LABELS[k] ?? k}</span>
									<TxLink hash={h} />
								</div>
							))}
					</div>
				</div>
			)}

			<h2 className="audit-live-head">Live runs on this server</h2>
			<div className="table-scroll">
				<table className="audit-table">
					<thead>
						<tr>
							<th>Time</th>
							<th>Run</th>
							<th>Outcome</th>
							<th>Transactions</th>
						</tr>
					</thead>
					<tbody>
						{live.length === 0 ? (
							<tr>
								<td colSpan={4} className="muted">
									No runs since the server last restarted. Start one in the Demo tab.
								</td>
							</tr>
						) : (
							live.slice(0, 10).map((r) => (
								<tr key={r.id}>
									<td className="mono muted cell-time">
										{new Date(r.ts).toLocaleTimeString()}
									</td>
									<td>{ACTION_LABELS[r.action] ?? r.action}</td>
									<td>
										<span className="outcome">
											<span className={`badge ${r.ok ? "badge-ok" : "badge-bad"}`}>{r.ok ? "OK" : "FAIL"}</span>
											{r.summary}
										</span>
									</td>
									<td className="tx-cell">
										{Object.entries(r.txHashes).map(([k, h]) => (
											<TxLink
												key={k}
												hash={h}
												label={`${k} ${h.slice(0, 6)}`}
											/>
										))}
									</td>
								</tr>
							))
						)}
					</tbody>
				</table>
			</div>
		</section>
	)
}
