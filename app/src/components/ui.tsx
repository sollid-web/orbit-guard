import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { explorerAccount, explorerTx, short } from "../lib/config"
import type { StepStatus } from "../lib/bench"

// ------------------------------------------------------------------ polling
export function usePoll<T>(fn: (() => Promise<T>) | null, intervalMs: number, deps: unknown[]) {
	const [data, setData] = useState<T>()
	const [error, setError] = useState<string>()
	const [loading, setLoading] = useState(false)
	const fnRef = useRef(fn)
	fnRef.current = fn
	const refresh = useCallback(async () => {
		const f = fnRef.current
		if (!f) return
		setLoading(true)
		try {
			setData(await f())
			setError(undefined)
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e))
		} finally {
			setLoading(false)
		}
	}, [])
	useEffect(() => {
		if (!fn) return
		void refresh()
		const id = setInterval(() => void refresh(), intervalMs)
		return () => clearInterval(id)
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [intervalMs, refresh, ...deps])
	return { data, error, loading, refresh }
}

export function useNow(tickMs = 100) {
	const [now, setNow] = useState(Date.now())
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), tickMs)
		return () => clearInterval(id)
	}, [tickMs])
	return now
}

// ------------------------------------------------------------------ toasts
type Toast = { id: number; kind: "ok" | "error" | "info"; title: string; detail?: string; txHash?: string }
const ToastCtx = createContext<(t: Omit<Toast, "id">) => void>(() => {})
export const useToast = () => use(ToastCtx)

export function ToastProvider({ children }: { children: ReactNode }) {
	const [toasts, setToasts] = useState<Toast[]>([])
	const push = useCallback((t: Omit<Toast, "id">) => {
		const id = Date.now() + Math.random()
		setToasts((xs) => [...xs, { ...t, id }])
		setTimeout(() => setToasts((xs) => xs.filter((x) => x.id !== id)), t.kind === "error" ? 9000 : 7000)
	}, [])
	return (
		<ToastCtx value={push}>
			{children}
			<div className="toasts" role="status" aria-live="polite">
				{toasts.map((t) => (
					<div key={t.id} className={`toast toast-${t.kind}`}>
						<div className="toast-title">
							<StatusDot status={t.kind === "ok" ? "ok" : t.kind === "error" ? "fail" : "info"} />
							{t.title}
						</div>
						{t.detail && <div className="toast-detail">{t.detail}</div>}
						{t.txHash && <TxLink hash={t.txHash} />}
						<button className="toast-close" aria-label="Dismiss" onClick={() => setToasts((xs) => xs.filter((x) => x.id !== t.id))}>
							×
						</button>
					</div>
				))}
			</div>
		</ToastCtx>
	)
}

// ------------------------------------------------------------------ atoms
export function TxLink({ hash, label }: { hash: string; label?: string }) {
	return (
		<a className={label ? "link" : "mono link"} href={explorerTx(hash)} target="_blank" rel="noreferrer" title={hash}>
			{label ?? short(hash, 6)} ↗
		</a>
	)
}

const AMOUNT = /(\$\d[\d.,]*\d|[+−-]?\d[\d.,]*(?:\s(?:XLM|USDC|ms|s)\b|%))/
/** Sets the exact values in a sentence ("Paid 1 XLM") in the mono face. */
export function Amounts({ children }: { children: string }) {
	return children.split(AMOUNT).map((part, i) => (i % 2 ? <span key={i} className="num">{part}</span> : part))
}

export function Addr({ value, you }: { value: string; you?: boolean }) {
	return (
		<a className="mono link" href={explorerAccount(value)} target="_blank" rel="noreferrer" title={value}>
			{short(value, 5)}
			{you && <span className="you">you</span>}
		</a>
	)
}

export function StatusDot({ status }: { status: StepStatus | "idle" }) {
	return <span className={`dot dot-${status}`} aria-hidden />
}

/** Decorative: the button or label next to it says what is happening. */
export function Spinner() {
	return <span className="spinner" aria-hidden />
}

export type PillVariant = "approved" | "blocked" | "failed" | "pending" | "neutral"
export function StatusPill({ variant, children }: { variant: PillVariant; children: ReactNode }) {
	return <span className={`status-pill status-pill-${variant}`}>{children}</span>
}

export function Countdown({ lastMs, cooldownMs }: { lastMs: bigint; cooldownMs: bigint }) {
	const now = useNow()
	if (lastMs === 0n) return <span className="ready">READY<span className="ready-note"> · never used</span></span>
	const readyAt = Number(lastMs) + Number(cooldownMs)
	const left = readyAt - now
	const pct = Math.min(100, Math.max(0, 100 - (left / Math.max(1, Number(cooldownMs))) * 100))
	return left <= 0 ? (
		<span className="ready">READY</span>
	) : (
		<span className="countdown">
			<span className="num">{(left / 1000).toFixed(1)} s</span>
			<span className="bar">
				<span style={{ width: `${pct}%` }} />
			</span>
		</span>
	)
}

export function Sparkline({ points, height = 56 }: { points: number[]; height?: number }) {
	if (points.length < 2) return <div className="spark-empty">awaiting oracle history…</div>
	const w = 280
	const min = Math.min(...points)
	const max = Math.max(...points)
	const span = max - min || max * 0.001 || 1
	const xy = points.map((p, i) => [(i / (points.length - 1)) * w, height - 4 - ((p - min) / span) * (height - 8)] as const)
	const d = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ")
	const last = xy[xy.length - 1]!
	const up = points[points.length - 1]! >= points[0]!
	return (
		<svg className={`spark ${up ? "up" : "down"}`} viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" role="img" aria-label="XLM/USD price, last hour">
			<path d={`${d} L${w},${height} L0,${height} Z`} className="spark-fill" />
			<path d={d} className="spark-line" />
			<circle cx={last[0]} cy={last[1]} r="3" className="spark-dot" />
		</svg>
	)
}
