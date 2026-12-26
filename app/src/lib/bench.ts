/** Client for the server-bridged agent bench (NDJSON step stream). */
import { SERVER_URL } from "./config"

export type StepStatus = "running" | "ok" | "fail" | "blocked" | "info"
export type Step = {
	id: string
	label: string
	status: StepStatus
	ms?: number
	txHash?: string
	detail?: string
	data?: unknown
}
export type RunResult = {
	id: string
	ts: string
	action: string
	vault: string
	ok: boolean
	/** The run proved nothing either way; this says why. */
	inconclusive?: string
	summary: string
	txHashes: Record<string, string>
	steps: Step[]
	ms?: number
}
export type AttackMode = "hijack" | "inject"
export type BenchAction =
	| "cycle"
	| "attack"
	| "cooldown"
	| "overspend"
	| "payee"
	| "steal"
	| "replay"
	| "reset"
	| "withdraw"
	| "rob"
	| "rob-ai"
	| "signed-buy"
	| "signed-twice"

export async function runBench(
	action: BenchAction,
	vault: string,
	onStep: (s: Step) => void,
	attack?: { prompt: string; mode: AttackMode },
): Promise<RunResult> {
	const res = await fetch(`${SERVER_URL}/api/control/${action}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ vault, ...attack }),
	})
	if (!res.ok || !res.body) {
		const body = (await res.json().catch(() => ({}))) as { error?: string }
		throw new Error(body.error ?? `HTTP ${res.status}`)
	}
	const reader = res.body.getReader()
	const decoder = new TextDecoder()
	let buf = ""
	let result: RunResult | undefined
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		buf += decoder.decode(value, { stream: true })
		let nl: number
		while ((nl = buf.indexOf("\n")) >= 0) {
			const line = buf.slice(0, nl)
			buf = buf.slice(nl + 1)
			if (!line.trim()) continue
			const msg = JSON.parse(line) as { type: string } & Step & RunResult
			if (msg.type === "step") onStep(msg)
			else if (msg.type === "done") result = msg
		}
	}
	if (!result) throw new Error("Stream ended without a result")
	return result
}

export type Proof = {
	generatedAt: string
	policyGuardContractId: string
	transactions: Record<string, string | undefined>
	checks: { name: string; pass: boolean; inconclusive?: string }[]
}

export async function loadAudit(): Promise<{
	proof: Proof | null
	live: RunResult[]
}> {
	const res = await fetch(`${SERVER_URL}/api/audit`)
	if (!res.ok) throw new Error(`HTTP ${res.status}`)
	return (await res.json()) as { proof: Proof | null; live: RunResult[] }
}
