import type { Proof, RunResult } from "../lib/bench"
import { labContract, short } from "../lib/config"
import { plainSummary } from "../lib/plain"
import { txLabel } from "../lib/txLabel"
import { GuardArt, type GuardArtName } from "./GuardArt"
import { Icon, type IconName } from "./PolicyFlow"
import { Amounts, StatusPill, TxLink } from "./ui"

type Tile = {
	/** Finds this tile's check in the proof file by its recorded name. */
	match: RegExp
	title: string
	note: string
	art: GuardArtName | IconName
	/** Transactions that back the check: key in the proof file, link text. */
	txs: [string, string][]
}
const ATTACKS: Tile[] = [
	{ match: /^hijacked/i, title: "Hijacked AI", note: "Told to steal everything", art: "hijack", txs: [["hijackedTheft", "Rejected transaction"]] },
	{ match: /CooldownActive/, title: "Rapid fire", note: "Second payment too soon", art: "cooldown", txs: [["cooldownViolation", "Rejected transaction"], ["cooldownBurstPayment", "First payment"]] },
	{ match: /ExceedsSpendLimit/, title: "Overspend", note: "Tried 6 XLM, the limit is 5 XLM", art: "overspend", txs: [["overLimitViolation", "Rejected transaction"]] },
	{ match: /PayeeNotAllowed/, title: "Unknown wallet", note: "Address isn’t on the approved list", art: "payee", txs: [["payeeViolation", "Rejected transaction"]] },
	{ match: /^stolen/i, title: "Stolen receipt", note: "Refused without the agent’s signature", art: "steal", txs: [["stolenHashPayment", "Payment it tried to use"]] },
	{ match: /^replayed/i, title: "Reused receipt", note: "Already spent, so nothing was sent", art: "replay", txs: [] },
]
const NORMAL: Tile[] = [
	{ match: /cycle:/i, title: "Agent does its job", note: "Buys a price, then swaps", art: "robot", txs: [["validPayment", "Payment"], ["oracleGuardedSwap", "Swap"]] },
	{ match: /resets session/i, title: "Owner sets limits", note: "The agent starts with a fresh limit", art: "cap", txs: [["setPolicy", "Transaction"]] },
	{ match: /^owner withdraws/i, title: "Owner withdraws", note: "Funds stay under owner control", art: "coins", txs: [["ownerWithdraw", "Transaction"]] },
]
const ALL = [...ATTACKS, ...NORMAL]
const isGuardArt = (a: Tile["art"]): a is GuardArtName => ATTACKS.some((t) => t.art === a)

/** The recorded run as tiles. Anything in the file that no tile covers is still listed, never dropped. */
function Scorecard({ proof }: { proof: Proof }) {
	const otherChecks = proof.checks.filter((c) => !ALL.some((t) => t.match.test(c.name)))
	const known = new Set(ALL.flatMap((t) => t.txs.map(([k]) => k)))
	const otherTxs = Object.entries(proof.transactions).filter((e): e is [string, string] => !!e[1] && !known.has(e[0]))
	return (
		<>
			<TileGroup title="Attacks blocked" tiles={ATTACKS} proof={proof} pass="Blocked" />
			<TileGroup title="Normal use allowed" tiles={NORMAL} proof={proof} pass="Allowed" />
			{(otherChecks.length > 0 || otherTxs.length > 0) && (
				<ul className="score-other">
					{otherChecks.map((c) => (
						<li key={c.name}>
							<StatusPill variant={c.pass ? "approved" : "failed"}>{c.pass ? "Pass" : "Fail"}</StatusPill> {c.name}
						</li>
					))}
					{otherTxs.map(([k, h]) => (
						<li key={k}>
							{k} <TxLink hash={h} />
						</li>
					))}
				</ul>
			)}
		</>
	)
}

function TileGroup({ title, tiles, proof, pass }: { title: string; tiles: Tile[]; proof: Proof; pass: string }) {
	const shown = tiles.flatMap((t) => {
		const check = proof.checks.find((c) => t.match.test(c.name))
		return check ? [{ ...t, check }] : []
	})
	if (shown.length === 0) return null
	return (
		<section className="score-group">
			<h3>
				{title} <span className="num">{shown.filter((t) => t.check.pass).length}/{shown.length}</span>
			</h3>
			<ul className="score-grid">
				{shown.map((t) => (
					<li key={t.title} className={`score-tile ${!t.check.pass ? "is-fail" : pass === "Blocked" ? "is-blocked" : "is-allowed"}`} title={t.check.name}>
						<span className="score-art">{isGuardArt(t.art) ? <GuardArt name={t.art} /> : <Icon name={t.art} />}</span>
						<div className="score-body">
							<strong>{t.title}</strong>
							<span><Amounts>{t.check.inconclusive ?? t.note}</Amounts></span>
							<div className="score-links">
								{t.txs.map(([k, label]) => {
									const hash = proof.transactions[k]
									return hash ? <TxLink key={k} hash={hash} label={label} /> : null
								})}
							</div>
						</div>
						<StatusPill variant={t.check.pass ? (pass === "Blocked" ? "blocked" : "approved") : t.check.inconclusive ? "pending" : "failed"}>
							{t.check.pass ? pass : t.check.inconclusive ? "Inconclusive" : "Failed"}
						</StatusPill>
					</li>
				))}
			</ul>
		</section>
	)
}
const ACTION_LABELS: Record<string, string> = {
	cycle: "AI does its job",
	attack: "Prompt attack",
	cooldown: "Paying too soon",
	overspend: "Going over the limit",
	replay: "Reusing a receipt",
	reset: "Demo reset",
	payee: "Paying an unknown wallet",
	steal: "Using a stolen receipt",
	withdraw: "Owner withdraw",
	rob: "Robbing the locked vault",
	"rob-ai": "Prompt attack, locked vault",
	"signed-buy": "Making a signed payment",
	"signed-twice": "Using a signed payment twice",
}

const ATTACK_ACTIONS = new Set(["attack", "cooldown", "overspend", "replay", "payee", "steal", "rob", "rob-ai", "signed-twice"])
function outcome(r: RunResult) {
	if (r.inconclusive) return `Inconclusive: ${r.inconclusive}`
	if (!r.ok) return "Failed"
	if (!ATTACK_ACTIONS.has(r.action)) return "Done"
	// A prompt attack can also end with the AI never trying: the vault had nothing to block.
	return (r.action === "attack" || r.action === "rob-ai") && !/^(PolicyGuard|SignedVault) stopped/.test(r.summary) ? "Contained" : "Blocked"
}
const runTime = (ts: string) => new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

/** Back-to-back repeats of the same run and result become one row. */
function groupRuns(live: RunResult[]) {
	const groups: [RunResult, ...RunResult[]][] = []
	for (const r of live) {
		const g = groups[groups.length - 1]
		if (g && g[0].action === r.action && g[0].ok === r.ok && g[0].summary === r.summary) g.push(r)
		else groups.push([r])
	}
	return groups
}

function RunTxs({ run }: { run: RunResult }) {
	return (
		<div className="run-txs">
			{Object.entries(run.txHashes).map(([k, h]) => (
				<TxLink key={k} hash={h} label={txLabel(k, h, run.steps)} />
			))}
		</div>
	)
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
						<StatusPill variant="approved">Verified proof</StatusPill>
						<span className="num">{proof.checks.filter((c) => c.pass).length}/{proof.checks.length} checks</span>
						<span>
							<code>npm run demo</code> ·{" "}
							<span className="num">{new Date(proof.generatedAt).toLocaleString()}</span> · vault{" "}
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
					<Scorecard proof={proof} />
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
							groupRuns(live).slice(0, 10).map(([r, ...earlier]) => (
								<tr key={r.id}>
									<td className="num muted cell-time">{runTime(r.ts)}</td>
									<td>
										{ACTION_LABELS[r.action] ?? r.action}
										{earlier.length > 0 && <strong className="run-count"> ×{earlier.length + 1}</strong>}
									</td>
									<td>
										<span className="outcome">
											<StatusPill variant={r.ok ? (outcome(r) === "Blocked" ? "blocked" : "approved") : r.inconclusive ? "pending" : "failed"}>{outcome(r)}</StatusPill>
											<span><Amounts>{plainSummary(r)}</Amounts></span>
										</span>
									</td>
									<td className="tx-cell">
										<RunTxs run={r} />
										{earlier.length > 0 && (
											<details className="more">
												<summary>
													{earlier.length} earlier {earlier.length === 1 ? "run" : "runs"}
												</summary>
												<ul className="earlier-runs">
													{earlier.map((e) => (
														<li key={e.id}>
															<span className="num muted">{runTime(e.ts)}</span>
															<RunTxs run={e} />
														</li>
													))}
												</ul>
											</details>
										)}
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
