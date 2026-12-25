import { useRef, useState } from "react"
import { useToast } from "../components/ui"
import { runBench, type AttackMode, type BenchAction, type RunResult, type Step } from "./bench"
import { plainSummary } from "./plain"
import { emitSignal } from "./signals"

/** One agent run at a time, shared by every view: start it in one tab, follow it in another. */
export function useBench({ vaultId, traceVisible, onFinished }: { vaultId: string; traceVisible: boolean; onFinished: () => void }) {
	const toast = useToast()
	const [running, setRunning] = useState<BenchAction | null>(null)
	const [steps, setSteps] = useState<Step[]>([])
	const [result, setResult] = useState<RunResult | null>(null)
	const [title, setTitle] = useState("")
	const traceVisibleRef = useRef(traceVisible)
	traceVisibleRef.current = traceVisible

	async function run(action: BenchAction, label: string, attack?: { prompt: string; mode: AttackMode }) {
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
						return next.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
					})
				},
				attack,
			)
			setResult(r)
			onFinished()
			// The trace already ends with this summary; do not cover it with a toast.
			if (!traceVisibleRef.current) toast({ kind: r.ok ? "ok" : r.inconclusive ? "info" : "error", title: r.inconclusive ? `Inconclusive: ${r.inconclusive}` : plainSummary(r), txHash: Object.values(r.txHashes)[0] })
		} catch (e) {
			toast({ kind: "error", title: `${label} failed`, detail: e instanceof Error ? e.message : String(e) })
		} finally {
			setRunning(null)
		}
	}

	return { running, steps, result, title, run }
}
export type Bench = ReturnType<typeof useBench>
