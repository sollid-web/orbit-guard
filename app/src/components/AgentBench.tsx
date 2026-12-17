import { useState } from "react"
import { runBench, type BenchAction, type RunResult, type Step } from "../lib/bench"
import { StatusDot, TxLink, useToast } from "./ui"

const ACTIONS: { id: BenchAction; title: string; sub: string; tone: "primary" | "attack" }[] = [
	{ id: "cycle", title: "Execute autonomous cycle", sub: "402 → PolicyGuard.pay → verify → Reflector → oracle-guarded Soroswap swap", tone: "primary" },
	{ id: "cooldown", title: "Test cooldown guardrail", sub: "Burst of 2 signed payments → #2 dies on-chain: CooldownActive", tone: "attack" },
	{ id: "overspend", title: "Test overspend guardrail", sub: "6 XLM drain, forced past preflight → on-chain: ExceedsSpendLimit", tone: "attack" },
	{ id: "payee", title: "Test payee allowlist", sub: "Pay an address outside the policy, forced past preflight → on-chain: PayeeNotAllowed", tone: "attack" },
	{ id: "steal", title: "Test stolen payment hash", sub: "Third party presents a fresh tx hash without the agent's signature → 402", tone: "attack" },
	{ id: "replay", title: "Test replay protection", sub: "Re-present a spent X-Payment-Tx → server answers 409 Conflict", tone: "attack" },
]

export function AgentBench({
	vaultId,
	isDemo,
	agentAuthorized,
	onFinished,
}: {
	vaultId: string
	isDemo: boolean
	agentAuthorized: boolean
	onFinished: (r: RunResult) => void
}) {
	const toast = useToast()
	const [running, setRunning] = useState<BenchAction | null>(null)
	const [steps, setSteps] = useState<Step[]>([])
	const [result, setResult] = useState<RunResult | null>(null)
	const [title, setTitle] = useState<string>("")

	async function run(action: BenchAction, label: string) {
		setRunning(action)
		setSteps([])
		setResult(null)
		setTitle(label)
		const order: string[] = []
		try {
			const r = await runBench(action, vaultId, (s) => {
				setSteps((prev) => {
					if (!order.includes(s.id)) order.push(s.id)
					const next = prev.filter((p) => p.id !== s.id)
					next.push(s)
					return next.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
				})
			})
			setResult(r)
			onFinished(r)
			toast({ kind: r.ok ? "ok" : "error", title: r.summary, txHash: Object.values(r.txHashes)[0] })
		} catch (e) {
			toast({ kind: "error", title: `${label} failed`, detail: e instanceof Error ? e.message : String(e) })
		} finally {
			setRunning(null)
		}
	}

	const totalMs = steps.reduce((a, s) => a + (s.ms ?? 0), 0)

	return (
		<section className="panel bench">
			<header className="panel-head">
				<h2>Live agent &amp; attack bench</h2>
				<span className="chip">real Stellar Testnet transactions</span>
			</header>
			{!agentAuthorized && (
				<p className="notice small">The agent has no policy on this vault — authorize it in the owner deck{isDemo ? " or reset the demo session" : ""}.</p>
			)}
			<div className="bench-grid">
				{ACTIONS.map((a) => (
					<button
						key={a.id}
						className={`bench-btn bench-${a.tone} ${running === a.id ? "is-running" : ""}`}
						disabled={!!running}
						onClick={() => void run(a.id, a.title)}
					>
						<span className="bench-title">{running === a.id ? "Running…" : a.title}</span>
						<span className="bench-sub">{a.sub}</span>
					</button>
				))}
			</div>
			{isDemo && (
				<div className="row reset-row">
					<button className="btn btn-ghost small" disabled={!!running} onClick={() => void run("reset", "Reset demo session")}>
						↺ Reset demo session
					</button>
					<span className="muted small">Server-held demo owner key re-issues the 5 XLM / 10 000 ms policy and tops the vault up.</span>
				</div>
			)}

			<div className="trace" aria-live="polite">
				<div className="trace-head">
					<span>Execution trace{title ? ` · ${title}` : ""}</span>
					{steps.length > 0 && <span className="mono muted">{(totalMs / 1000).toFixed(2)} s</span>}
				</div>
				{steps.length === 0 ? (
					<div className="trace-empty">Pick an action above. Each step streams here live with its latency and Testnet transaction.</div>
				) : (
					<ol className="trace-list">
						{steps.map((s) => (
							<li key={s.id} className={`trace-step step-${s.status}`}>
								<StatusDot status={s.status} />
								<div className="trace-body">
									<div className="trace-label">
										{s.label}
										{s.status === "blocked" && <span className="badge badge-guard">GUARDRAIL</span>}
									</div>
									{s.detail && <div className="trace-detail">{s.detail}</div>}
								</div>
								<div className="trace-meta">
									{s.ms !== undefined && <span className="mono muted">{s.ms} ms</span>}
									{s.txHash && <TxLink hash={s.txHash} />}
								</div>
							</li>
						))}
					</ol>
				)}
				{result && (
					<div className={`trace-result ${result.ok ? "ok" : "bad"}`}>
						{result.ok ? "✔" : "✖"} {result.summary}
					</div>
				)}
			</div>
		</section>
	)
}
