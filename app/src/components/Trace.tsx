import { useEffect, useRef } from "react"
import { type Step } from "../lib/bench"
import { needsSetup, plainLabel, plainReason, plainSummary } from "../lib/plain"
import  { type Bench } from "../lib/useBench"
import { Icon, type IconName } from "./PolicyFlow"
import { Amounts, Spinner, StatusDot, StatusPill, TxLink } from "./ui"

/** Who said no: the contract (a failed transaction), the paywall (HTTP 402/409) or the preflight check. */
function blockedBy(s: Step) {
	if (/^HTTP 4/.test(s.detail ?? "")) return "Blocked by paywall"
	return s.txHash ? "Blocked on-chain" : "Blocked before sending"
}

/** What a run will look like, shown until there is a real one. The last step is always the refusal. */
export type ExampleStep = { icon: IconName; label: string }

export function Trace({ bench, empty, example }: { bench: Bench; empty: string; example: ExampleStep[] }) {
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
		<div className={`trace ${started || running ? "" : "is-example"}`} aria-live="polite" ref={ref}>
			<div className="trace-head">
				<span className="trace-title">
					<span className={`trace-led ${running ? "is-live" : ""}`} aria-hidden />
					Execution trace{title ? <span className="trace-run"> · {title}</span> : ""}
				</span>
				{!started && !running && <span className="chip">Example</span>}
				{steps.length > 0 && (
					<span className="num">
						{running ? "live · " : ""}
						{(totalMs / 1000).toFixed(2)} s
					</span>
				)}
			</div>
			{steps.length === 0 ? (
				running ? (
					<div className="trace-empty"><Spinner /> Starting…</div>
				) : (
					<div className="trace-example">
						<ol>
							{example.map((s, i) => (
								<li key={s.label} className={i === example.length - 1 ? "is-stop" : ""}>
									<Icon name={s.icon} />
									{s.label}
								</li>
							))}
						</ol>
						<p>{empty}</p>
					</div>
				)
			) : (
				<ol className="trace-list">
					{steps.map((s) => (
						<li key={s.id} title={s.label} className={`trace-step step-${s.status}`}>
							<StatusDot status={s.status} />
							<div className="trace-body">
								<div className="trace-label">
									<span><Amounts>{plainLabel(s.label)}</Amounts></span>
									{s.status === "blocked" && <StatusPill variant="blocked">{blockedBy(s)}</StatusPill>}
									{s.status === "ok" && s.txHash && <StatusPill variant="approved">Approved</StatusPill>}
									{s.status === "running" && <StatusPill variant="pending">Pending</StatusPill>}
								</div>
								{plainReason(s) && (
									<div className="trace-detail">
										<strong className="trace-why">{plainReason(s)?.title}</strong> {plainReason(s)?.text}
									</div>
								)}
								{s.detail && <div className={plainReason(s) ? "trace-code" : "trace-detail"}><Amounts>{s.detail}</Amounts></div>}
							</div>
							<div className="trace-meta">
								{s.ms !== undefined && <span className="num muted">{s.ms} ms</span>}
								{s.txHash && <TxLink hash={s.txHash} />}
							</div>
						</li>
					))}
				</ol>
			)}
			{result && (
				<div className={`trace-result ${result.ok ? "ok" : result.inconclusive ? "warn" : "bad"}`}>
					{result.ok ? "✔" : result.inconclusive ? `⚠ Inconclusive: ${result.inconclusive}.` : needsSetup(result.summary) ? "⚠" : "✖"} <Amounts>{plainSummary(result)}</Amounts>
				</div>
			)}
		</div>
	)
}
