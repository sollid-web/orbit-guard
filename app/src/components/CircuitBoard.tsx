/**
 * Live schematic of OrbitGuard. Eight routing layers are the system's real
 * signal paths; a packet pulse runs only when a real event happens (a trace
 * step streamed from the server, or a completed RPC poll).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { type Step } from "../lib/bench"
import { type OracleState, type VaultState } from "../lib/chain"
import { fmtXlm, short, type AppConfig } from "../lib/config"
import { onSignal } from "../lib/signals"

type NodeId = "model" | "agent" | "owner" | "oracle" | "vault" | "swap" | "ledger" | "merchant"
type LayerId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
type Pt = readonly [number, number]
type Box = { x: number; y: number; l: number; r: number; t: number; b: number }

const LAYERS: { id: LayerId; name: string; what: string }[] = [
	{ id: 1, name: "AUTH", what: "agent signs pay / swap" },
	{ id: 2, name: "X402", what: "402 request and settlement" },
	{ id: 3, name: "SWAP", what: "Soroswap quote and swap" },
	{ id: 4, name: "ORACLE", what: "Reflector price feed" },
	{ id: 5, name: "OWNER", what: "set_policy, withdraw" },
	{ id: 6, name: "MODEL", what: "LLM chooses a tool" },
	{ id: 7, name: "GUARD", what: "rejections" },
	{ id: 8, name: "LEDGER", what: "RPC reads" },
]

const NAMES: Record<NodeId, string> = {
	model: "LLM",
	agent: "AGENT",
	owner: "OWNER",
	oracle: "REFLECTOR",
	vault: "POLICYGUARD",
	swap: "SOROSWAP",
	ledger: "LEDGER",
	merchant: "X402 API",
}

// ------------------------------------------------------------------ geometry (two layouts)
type Layout = {
	w: number
	h: number
	nw: number
	nh: number
	at: Record<NodeId, Pt>
	routes: (n: Record<NodeId, Box>) => Record<string, Route>
}
type Route = { layer: LayerId; from: NodeId; to: NodeId; pts: Pt[] }

const WIDE: Layout = {
	w: 800,
	h: 360,
	nw: 132,
	nh: 46,
	at: {
		model: [130, 52],
		agent: [130, 180],
		owner: [130, 308],
		oracle: [400, 52],
		vault: [400, 180],
		swap: [400, 308],
		ledger: [670, 52],
		merchant: [670, 180],
	},
	routes: ({ model: Mo, agent: A, owner: Ow, oracle: O, vault: V, swap: S, ledger: Le, merchant: M }) => ({
		auth: { layer: 1, from: "agent", to: "vault", pts: [[A.r, A.y - 8], [V.l, V.y - 8]] },
		guardVault: { layer: 7, from: "vault", to: "agent", pts: [[V.l, V.y + 8], [A.r, A.y + 8]] },
		x402: { layer: 2, from: "agent", to: "merchant", pts: [[A.x + 34, A.t], [A.x + 34, 116], [M.x - 34, 116], [M.x - 34, M.t]] },
		settle: { layer: 2, from: "vault", to: "merchant", pts: [[V.r, V.y - 8], [M.l, M.y - 8]] },
		guardApi: { layer: 7, from: "merchant", to: "agent", pts: [[M.x - 34, M.b], [M.x - 34, 244], [A.x + 34, 244], [A.x + 34, A.b]] },
		swap: { layer: 3, from: "vault", to: "swap", pts: [[V.x - 12, V.b], [V.x - 12, S.t]] },
		quote: { layer: 3, from: "swap", to: "agent", pts: [[S.x - 40, S.t], [S.x - 40, 262], [A.x + 50, 262], [A.x + 50, A.b]] },
		feed: { layer: 4, from: "oracle", to: "vault", pts: [[O.x + 12, O.b], [V.x + 12, V.t]] },
		feedApi: { layer: 4, from: "oracle", to: "merchant", pts: [[O.x + 30, O.b], [O.x + 30, 128], [M.x - 10, 128], [M.x - 10, M.t]] },
		owner: { layer: 5, from: "owner", to: "vault", pts: [[Ow.r, Ow.y - 6], [290, Ow.y - 6], [290, V.y + 16], [V.l, V.y + 16]] },
		model: { layer: 6, from: "model", to: "agent", pts: [[Mo.x - 20, Mo.b], [Mo.x - 20, A.t]] },
		ledger: { layer: 8, from: "ledger", to: "vault", pts: [[Le.x - 40, Le.b], [Le.x - 40, 100], [V.x + 48, 100], [V.x + 48, V.t]] },
		ledgerAgent: { layer: 8, from: "ledger", to: "agent", pts: [[Le.x + 20, Le.t], [Le.x + 20, 12], [40, 12], [40, A.y], [A.l, A.y]] },
	}),
}

const TALL: Layout = {
	w: 360,
	h: 600,
	nw: 120,
	nh: 40,
	at: {
		model: [92, 40],
		oracle: [268, 40],
		agent: [92, 170],
		merchant: [268, 170],
		vault: [180, 310],
		owner: [92, 440],
		swap: [268, 440],
		ledger: [180, 560],
	},
	routes: ({ model: Mo, agent: A, owner: Ow, oracle: O, vault: V, swap: S, ledger: Le, merchant: M }) => ({
		model: { layer: 6, from: "model", to: "agent", pts: [[Mo.x, Mo.b], [Mo.x, A.t]] },
		auth: { layer: 1, from: "agent", to: "vault", pts: [[A.x + 20, A.b], [A.x + 20, 246], [V.x - 30, 246], [V.x - 30, V.t]] },
		guardVault: { layer: 7, from: "vault", to: "agent", pts: [[V.l, V.y], [72, V.y], [72, A.b]] },
		x402: { layer: 2, from: "agent", to: "merchant", pts: [[A.r, A.y - 7], [M.l, M.y - 7]] },
		guardApi: { layer: 7, from: "merchant", to: "agent", pts: [[M.l, M.y + 7], [A.r, A.y + 7]] },
		settle: { layer: 2, from: "vault", to: "merchant", pts: [[V.x + 30, V.t], [V.x + 30, 258], [M.x, 258], [M.x, M.b]] },
		feedApi: { layer: 4, from: "oracle", to: "merchant", pts: [[O.x, O.b], [O.x, M.t]] },
		feed: { layer: 4, from: "oracle", to: "vault", pts: [[O.r, O.y], [346, O.y], [346, V.y - 8], [V.r, V.y - 8]] },
		swap: { layer: 3, from: "vault", to: "swap", pts: [[V.x + 30, V.b], [V.x + 30, 386], [S.x, 386], [S.x, S.t]] },
		quote: { layer: 3, from: "swap", to: "agent", pts: [[S.x - 30, S.t], [S.x - 30, 398], [20, 398], [20, A.y], [A.l, A.y]] },
		owner: { layer: 5, from: "owner", to: "vault", pts: [[Ow.x, Ow.t], [Ow.x, V.y + 10], [V.l, V.y + 10]] },
		ledger: { layer: 8, from: "ledger", to: "vault", pts: [[Le.x, Le.t], [Le.x, V.b]] },
		ledgerAgent: { layer: 8, from: "ledger", to: "agent", pts: [[Le.l, Le.y], [8, Le.y], [8, A.y + 10], [A.l, A.y + 10]] },
	}),
}

function boxes(L: Layout): Record<NodeId, Box> {
	const out = {} as Record<NodeId, Box>
	for (const [id, [x, y]] of Object.entries(L.at) as [NodeId, Pt][]) {
		out[id] = { x, y, l: x - L.nw / 2, r: x + L.nw / 2, t: y - L.nh / 2, b: y + L.nh / 2 }
	}
	return out
}
const toD = (pts: Pt[]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x},${y}`).join(" ")

// ------------------------------------------------------------------ events → hops
type Hop = { route: string; reverse?: boolean; bad?: boolean; delay?: number }
type Pulse = { id: number; route: string; reverse: boolean; bad: boolean; t0: number; dur: number }

function hopsFor(s: Step): Hop[] {
	const l = s.label
	if (/PolicyGuard\.(pay|swap)/.test(l)) {
		const swap = /swap/.test(l)
		if (s.status === "running") return [{ route: "auth" }]
		if (s.status === "blocked" || s.status === "fail") return [{ route: "guardVault", bad: true }]
		if (s.status === "ok") return [{ route: swap ? "swap" : "settle" }]
		return []
	}
	if (s.status === "blocked" || s.status === "fail") {
		// A refusal from the paywall (stolen hash, replay) or the contract's simulation.
		return /402|409|replay|hash|paywall|signature/i.test(l + (s.detail ?? "")) ? [{ route: "guardApi", bad: true }] : [{ route: "guardVault", bad: true }]
	}
	if (s.status === "running") return []
	if (/premium-signal|402/i.test(l)) return [{ route: "x402" }]
	if (/signal unlocked|verified/i.test(l)) return [{ route: "feedApi" }, { route: "x402", reverse: true, delay: 500 }]
	if (/quote/i.test(l)) return [{ route: "quote" }]
	if (/chose|report/i.test(l)) return [{ route: "model" }]
	if (/set_policy|withdraw|owner|renew/i.test(l)) return [{ route: "owner" }]
	if (/vault_status|vault check|balance/i.test(l)) return [{ route: "ledgerAgent" }]
	return []
}

function describe(s: Step) {
	return `${s.status.toUpperCase()} · ${s.label}`
}

// ------------------------------------------------------------------ component
export function CircuitBoard({ cfg, vault, oracle }: { cfg: AppConfig; vault?: VaultState; oracle?: OracleState }) {
	const wrap = useRef<HTMLDivElement>(null)
	const [tall, setTall] = useState(false)
	useLayoutEffect(() => {
		const el = wrap.current
		if (!el) return
		const ro = new ResizeObserver(([e]) => setTall((e?.contentRect.width ?? 800) < 560))
		ro.observe(el)
		return () => ro.disconnect()
	}, [])
	const L = tall ? TALL : WIDE
	const n = boxes(L)
	const routes = L.routes(n)

	const [shown, setShown] = useState<Set<LayerId>>(() => new Set(LAYERS.map((x) => x.id)))
	const [pulses, setPulses] = useState<Pulse[]>([])
	const [now, setNow] = useState(() => performance.now())
	const [last, setLast] = useState<{ layer: LayerId; text: string; bad: boolean } | null>(null)
	const seq = useRef(0)
	const pathEls = useRef<Record<string, SVGPathElement | null>>({})
	const routesRef = useRef(routes)
	routesRef.current = routes
	const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches

	useEffect(
		() =>
			onSignal((sig) => {
				let hops: Hop[] = []
				let text = ""
				if (sig.type === "step") {
					hops = hopsFor(sig.step)
					text = describe(sig.step)
				} else if (sig.what === "vault") {
					hops = [{ route: "ledger" }]
					text = `SYNC · vault state read at ledger ${sig.ledger}`
				} else {
					hops = [{ route: "feed" }]
					text = `SYNC · Reflector XLM/USD $${sig.price.toFixed(5)}`
				}
				if (!hops.length) return
				const t = performance.now()
				const first = routesRef.current[hops[0]!.route]
				if (first) setLast({ layer: first.layer, text, bad: !!hops[0]!.bad })
				setPulses((ps) => [
					...ps.slice(-24),
					...hops.map((h) => ({ id: ++seq.current, route: h.route, reverse: !!h.reverse, bad: !!h.bad, t0: t + (h.delay ?? 0), dur: 900 })),
				])
			}),
		[],
	)

	// Animate only while pulses are in flight.
	useEffect(() => {
		if (!pulses.length) return
		let raf = 0
		const tick = () => {
			const t = performance.now()
			setNow(t)
			setPulses((ps) => {
				const alive = ps.filter((p) => t < p.t0 + p.dur + 700)
				return alive.length === ps.length ? ps : alive
			})
			raf = requestAnimationFrame(tick)
		}
		raf = requestAnimationFrame(tick)
		return () => cancelAnimationFrame(raf)
	}, [pulses.length > 0]) // eslint-disable-line react-hooks/exhaustive-deps

	// A route is "hot" while a pulse is on it or just passed.
	const hot = new Map<string, "live" | "bad">()
	for (const p of pulses) {
		if (now >= p.t0 && now < p.t0 + p.dur + 700) hot.set(p.route, p.bad ? "bad" : hot.get(p.route) === "bad" ? "bad" : "live")
	}

	const toggle = (id: LayerId) =>
		setShown((s) => {
			const next = new Set(s)
			if (next.has(id)) next.delete(id)
			else next.add(id)
			return next
		})

	const p = vault?.policy
	const callouts: Record<NodeId, string> = {
		model: cfg.llm.enabled ? (cfg.llm.name ?? "on").slice(0, 16) : "off",
		agent: short(cfg.agent, 4),
		owner: vault ? short(vault.owner, 4) : "…",
		oracle: oracle ? `$${oracle.price.toFixed(5)} · ${oracle.ageSeconds}s` : "…",
		vault: vault ? `${fmtXlm(vault.xlm)} XLM · ${p ? `${fmtXlm(p.max_spend - p.spent)}/${fmtXlm(p.max_spend)}` : "no policy"}` : "…",
		swap: oracle?.poolPrice ? `pool $${oracle.poolPrice.toFixed(5)}` : "XLM/USDC",
		ledger: vault ? `#${vault.ledger}` : "…",
		merchant: `${fmtXlm(BigInt(cfg.priceStroops))} XLM / call`,
	}

	return (
		<div className="circuit" ref={wrap}>
			<div className="circuit-head">
				<span className="eyebrow">System schematic · live</span>
				<div className="layer-toggles" role="group" aria-label="Routing layers">
					{LAYERS.map((ly) => (
						<button
							key={ly.id}
							type="button"
							className={`layer-btn ly-${ly.id}`}
							aria-pressed={shown.has(ly.id)}
							title={`L${ly.id} ${ly.name}: ${ly.what}`}
							onClick={() => toggle(ly.id)}
						>
							L{ly.id}
							<span className="layer-name"> {ly.name}</span>
						</button>
					))}
				</div>
			</div>
			<svg className="board" viewBox={`0 0 ${L.w} ${L.h}`} role="img" aria-label="OrbitGuard signal paths. Pulses mark live transactions and reads.">
				<defs>
					<pattern id="pcb-grid" width="20" height="20" patternUnits="userSpaceOnUse">
						<path d="M20 0H0V20" fill="none" className="grid-line" />
					</pattern>
				</defs>
				<rect width={L.w} height={L.h} fill="url(#pcb-grid)" />

				{Object.entries(routes).map(([key, r]) => {
					if (!shown.has(r.layer)) return null
					const state = hot.get(key)
					const d = toD(r.pts)
					return (
						<g key={key} className={`trace-g ly-${r.layer} ${state ? `is-${state}` : ""}`}>
							<path d={d} className="trace-halo" />
							<path d={d} className="trace-path" ref={(el) => void (pathEls.current[key] = el)} />
							{r.pts.slice(1, -1).map(([x, y], i) => (
								<circle key={i} cx={x} cy={y} r={3.2} className="via" />
							))}
							{[r.pts[0]!, r.pts[r.pts.length - 1]!].map(([x, y], i) => (
								<rect key={`p${i}`} x={x - 3} y={y - 3} width={6} height={6} className="pad" />
							))}
						</g>
					)
				})}

				{(Object.keys(n) as NodeId[]).map((id) => {
					const b = n[id]
					return (
						<g key={id} className={`chip chip-${id}`}>
							<rect x={b.l} y={b.t} width={L.nw} height={L.nh} rx={3} className="chip-body" />
							<text x={b.l + 9} y={b.t + 17} className="chip-name">
								{NAMES[id]}
							</text>
							<text x={b.l + 9} y={b.t + (tall ? 31 : 34)} className="chip-val">
								{callouts[id]}
							</text>
						</g>
					)
				})}

				{!reduce &&
					pulses.map((pl) => {
						const el = pathEls.current[pl.route]
						const r = routes[pl.route]
						const k = (now - pl.t0) / pl.dur
						if (!el || !r || k < 0 || k > 1 || !shown.has(r.layer)) return null
						const len = el.getTotalLength()
						const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2
						const at = el.getPointAtLength((pl.reverse ? 1 - e : e) * len)
						return (
							<g key={pl.id} className={`packet ${pl.bad ? "is-bad" : ""}`}>
								<circle cx={at.x} cy={at.y} r={7} className="packet-halo" />
								<circle cx={at.x} cy={at.y} r={3.4} className="packet-core" />
							</g>
						)
					})}
			</svg>
			<div className={`circuit-log mono ${last?.bad ? "is-bad" : ""}`} aria-live="off">
				{last ? (
					<>
						<span className="circuit-log-layer">L{last.layer}</span> {last.text}
					</>
				) : (
					<span className="muted">Waiting for the next transaction or ledger read…</span>
				)}
			</div>
		</div>
	)
}
