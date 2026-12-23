import { useState, type ReactNode } from "react"
import {
	runBench,
	type AttackMode,
	type BenchAction,
	type RunResult,
	type Step,
} from "../lib/bench"
import { type AppConfig } from "../lib/config"
import { emitSignal } from "../lib/signals"
import { AttackBox } from "./AttackBox"
import { StatusDot, TxLink, useToast } from "./ui"

/** Scripted tests: no AI involved, same result every time. */
const ACTIONS: { id: BenchAction; title: string; sub: string }[] = [
	{
		id: "cooldown",
		title: "Test cooldown guardrail",
		sub: "Burst of 2 signed payments → #2 dies on-chain: CooldownActive",
	},
	{
		id: "overspend",
		title: "Test overspend guardrail",
		sub: "6 XLM drain, forced past preflight → on-chain: ExceedsSpendLimit",
	},
	{
		id: "payee",
		title: "Test payee allowlist",
		sub: "Pay an address outside the policy, forced past preflight → on-chain: PayeeNotAllowed",
	},
	{
		id: "steal",
		title: "Test stolen payment hash",
		sub: "Third party presents a fresh tx hash without the agent's signature → 402",
	},
	{
		id: "replay",
		title: "Test replay protection",
		sub: "Re-present a spent X-Payment-Tx → server answers 409 Conflict",
	},
]

export function AgentBench({
	cfg,
	vaultId,
	isDemo,
	agentAuthorized,
	onFinished,
	board,
}: {
	cfg: AppConfig
	vaultId: string
	isDemo: boolean
	agentAuthorized: boolean
	onFinished: (r: RunResult) => void
	/** Live schematic shown between the console and the trace. */
	board?: ReactNode
}) {
	const toast = useToast()
	const [running, setRunning] = useState<BenchAction | null>(null)
	const [steps, setSteps] = useState<Step[]>([])
	const [result, setResult] = useState<RunResult | null>(null)
	const [title, setTitle] = useState<string>("")

	async function run(
		action: BenchAction,
		label: string,
		attack?: { prompt: string; mode: AttackMode },
	) {
		setRunning(action)
		setSteps([])
		setResult(null)
		setTitle(label)
		const order: string[] = []
		try {
			const r = await runBench(
				action,
				vaultId,
				(s) => {
					emitSignal({ type: "step", step: s })
					setSteps((prev) => {
						if (!order.includes(s.id)) order.push(s.id)
						const next = prev.filter((p) => p.id !== s.id)
						next.push(s)
						return next.sort(
							(a, b) => order.indexOf(a.id) - order.indexOf(b.id),
						)
					})
				},
				attack,
			)
			setResult(r)
			onFinished(r)
			toast({
				kind: r.ok ? "ok" : "error",
				title: r.summary,
				txHash: Object.values(r.txHashes)[0],
			})
		} catch (e) {
			toast({
				kind: "error",
				title: `${label} failed`,
				detail: e instanceof Error ? e.message : String(e),
			})
		} finally {
			setRunning(null)
		}
	}

	const totalMs = steps.reduce((a, s) => a + (s.ms ?? 0), 0)

	return (
		<section className="panel bench">
			<header className="panel-head">
				<div>
					<div className="eyebrow eyebrow-attack">Attack console</div>
					<h2>Try to rob the agent</h2>
				</div>
				<span className="chip">real Testnet transactions</span>
			</header>
			{!agentAuthorized && (
				<p className="notice small">
					The agent has no policy on this vault — authorize it in the owner deck
					{isDemo ? " or reset the demo session" : ""}.
				</p>
			)}
			<AttackBox
				cfg={cfg}
				busy={!!running}
				running={running === "attack"}
				onAttack={(attack) => void run("attack", "Prompt attack", attack)}
			/>
			<button
				className={`bench-btn bench-primary ${running === "cycle" ? "is-running" : ""}`}
				disabled={!!running || !cfg.llm.enabled}
				onClick={() => void run("cycle", "AI treasury cycle")}
			>
				<span className="bench-title">
					{running === "cycle" ? "Running…" : "Or watch it do its real job"}
				</span>
				<span className="bench-sub">
					{cfg.llm.name ?? "The agent"} pays 1 XLM for a price feed over HTTP 402, reads it, decides
					how much to hedge and swaps on Soroswap
				</span>
			</button>

			{board}

			<div className="trace" aria-live="polite">
				<div className="trace-head">
					<span className="trace-title">
						<span className={`trace-led ${running ? "is-live" : ""}`} aria-hidden />
						Execution trace{title ? <span className="trace-run"> · {title}</span> : ""}
					</span>
					{steps.length > 0 && (
						<span className="mono">{running ? "streaming · " : ""}{(totalMs / 1000).toFixed(2)} s</span>
					)}
				</div>
				{steps.length === 0 ? (
					<div className="trace-empty">
						Launch an attack above. Every decision and Testnet transaction
						appears here as it happens.
					</div>
				) : (
					<ol className="trace-list">
						{steps.map((s) => (
							<li key={s.id} className={`trace-step step-${s.status}`}>
								<StatusDot status={s.status} />
								<div className="trace-body">
									<div className="trace-label">
										{s.label}
										{s.status === "blocked" && (
											<span className="badge badge-bad">
												{s.txHash ? "BLOCKED ON-CHAIN" : "BLOCKED IN PREFLIGHT"}
											</span>
										)}
										{s.status === "ok" && s.txHash && (
											<span className="badge badge-ok">SETTLED</span>
										)}
									</div>
									{s.detail && <div className="trace-detail">{s.detail}</div>}
								</div>
								<div className="trace-meta">
									{s.ms !== undefined && (
										<span className="mono muted">{s.ms} ms</span>
									)}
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

			<div className="eyebrow bench-sub-head">Scripted guardrail tests</div>
			<p className="muted small bench-sub-note">
				Fixed attacks with no AI involved, so the result is the same every time.
			</p>
			<div className="bench-grid">
				{ACTIONS.map((a) => (
					<button
						key={a.id}
						className={`bench-btn bench-attack ${running === a.id ? "is-running" : ""}`}
						disabled={!!running}
						onClick={() => void run(a.id, a.title)}
					>
						<span className="bench-title">
							{running === a.id ? "Running…" : a.title}
						</span>
						<span className="bench-sub">{a.sub}</span>
					</button>
				))}
			</div>
			{isDemo && (
				<div className="row reset-row">
					<button
						className="btn btn-ghost small"
						disabled={!!running}
						onClick={() => void run("reset", "Reset demo session")}
					>
						↺ Reset demo session
					</button>
					<span className="muted small">
						Renews the 5 XLM budget and tops the vault up. This also happens
						automatically when the budget runs low.
					</span>
				</div>
			)}
		</section>
	)
}
