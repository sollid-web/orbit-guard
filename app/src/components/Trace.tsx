import { useEffect, useRef } from "react"
import  { type Bench } from "../lib/useBench"
import { StatusDot, TxLink } from "./ui"

export function Trace({ bench, empty }: { bench: Bench; empty: string }) {
	const { running, steps, result, title } = bench
	const totalMs = steps.reduce((a, s) => a + (s.ms ?? 0), 0)

	// On the first step of a new run, bring the trace into view if it is low on the screen.
	// A run that was already there when this view opened does not move the page.
	const ref = useRef<HTMLDivElement>(null)
	const started = steps.length > 0
	const wasStarted = useRef(started)
	useEffect(() => {
		const el = ref.current
		const isNew = started && !wasStarted.current
		wasStarted.current = started
		if (!isNew || !el || el.getBoundingClientRect().top < window.innerHeight * 0.4) return
		const calm = matchMedia("(prefers-reduced-motion: reduce)").matches
		el.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" })
	}, [started])

	return (
		<div className="trace" aria-live="polite" ref={ref}>
			<div className="trace-head">
				<span className="trace-title">
					<span className={`trace-led ${running ? "is-live" : ""}`} aria-hidden />
					Execution trace{title ? <span className="trace-run"> · {title}</span> : ""}
				</span>
				{steps.length > 0 && (
					<span className="mono">
						{running ? "live · " : ""}
						{(totalMs / 1000).toFixed(2)} s
					</span>
				)}
			</div>
			{steps.length === 0 ? (
				<div className="trace-empty">{running ? "Starting…" : empty}</div>
			) : (
				<ol className="trace-list">
					{steps.map((s) => (
						<li key={s.id} className={`trace-step step-${s.status}`}>
							<StatusDot status={s.status} />
							<div className="trace-body">
								<div className="trace-label">
									{s.label}
									{s.status === "blocked" && <span className="badge badge-bad">{s.txHash ? "BLOCKED ON-CHAIN" : "BLOCKED IN PREFLIGHT"}</span>}
									{s.status === "ok" && s.txHash && <span className="badge badge-ok">SETTLED</span>}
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
	)
}
