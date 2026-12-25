/**
 * Live schematic of OrbitGuard. Eight routing layers are the system's real
 * signal paths; a packet pulse runs only when a real event happens (a trace
 * step streamed from the server, or a completed RPC poll).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { type Step } from "../lib/bench"
import { type OracleState, type VaultState } from "../lib/chain"
import { fmtXlm, type AppConfig } from "../lib/config"
import { plainLabel } from "../lib/plain"
import { onSignal } from "../lib/signals"
import { Amounts, StatusPill } from "./ui"

type NodeId = "model" | "agent" | "owner" | "oracle" | "vault" | "swap" | "ledger" | "merchant"
type LayerId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
type Pt = readonly [number, number]
type Box = { x: number; y: number; l: number; r: number; t: number; b: number }

const LAYERS: { id: LayerId; name: string; what: string }[] = [
	{ id: 1, name: "Signing", what: "agent signs a payment or swap" },
	{ id: 2, name: "Payments", what: "agent pays for data" },
	{ id: 3, name: "Swaps", what: "XLM to USDC" },
	{ id: 4, name: "Prices", what: "live price feed" },
	{ id: 5, name: "Owner", what: "sets rules, withdraws" },
	{ id: 6, name: "AI model", what: "AI picks its next step" },
	{ id: 7, name: "Rejections", what: "requests the vault refused" },
	{ id: 8, name: "Ledger", what: "reads from Stellar" },
]

const NAMES: Record<NodeId, string> = {
	model: "AI MODEL",
	agent: "AGENT",
	owner: "OWNER",
	oracle: "PRICES",
	vault: "VAULT GUARD",
	swap: "EXCHANGE",
	ledger: "LEDGER",
	merchant: "PAID API",
}

/** The story at rest: the agent asks, the vault answers, the ledger records. Other routes appear while they carry a signal. */
const MAIN_ROUTES = new Set(["auth", "guardVault", "ledger"])
const MAIN_NODES = new Set<NodeId>(["agent", "vault", "ledger"])

// ------------------------------------------------------------------ geometry (two layouts)
type Layout = {
	w: number
	h: number
	nw: number
	nh: number
	/** Board plane → screen. WIDE tilts the floor into 2.5D; TALL stays flat. */
	iso: boolean
	proj: (p: Pt) => Pt
	unproj: (p: Pt) => Pt
	/** Radius of the guard barrier around POLICYGUARD, in board units. */
	barrier: number
	at: Record<NodeId, Pt>
	routes: (n: Record<NodeId, Box>) => Record<string, Route>
}
type Route = { layer: LayerId; from: NodeId; to: NodeId; pts: Pt[] }

// Oblique 2.5D projection of the 800×360 routing plane around its centre.
const M = { a: 0.78, b: -0.55, c: 0.22, d: 0.6, cx: 400, cy: 195 }
const DET = M.a * M.d - M.b * M.c
const WIDE: Layout = {
	w: 800,
	h: 392,
	nw: 132,
	nh: 46,
	iso: true,
	proj: ([x, y]) => [M.cx + M.a * (x - 400) + M.b * (y - 180), M.cy + M.c * (x - 400) + M.d * (y - 180)],
	unproj: ([X, Y]) => {
		const u = X - M.cx
		const v = Y - M.cy
		return [400 + (M.d * u - M.b * v) / DET, 180 + (-M.c * u + M.a * v) / DET]
	},
	barrier: 108,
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
	nw: 136,
	nh: 46,
	iso: false,
	proj: (p) => p,
	unproj: (p) => p,
	barrier: 74,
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


// ------------------------------------------------------------------ hardware icons (16×16, no text)
const ICONS: Record<NodeId, ReactNode> = {
	model: (
		<>
			<rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
			<path d="M6 1.5v2M10 1.5v2M6 12.5v2M10 12.5v2M1.5 6h2M1.5 10h2M12.5 6h2M12.5 10h2" />
			<path d="M6.5 6.5l3 3" />
			<circle cx="6.5" cy="6.5" r="1.1" className="ic-dot" />
			<circle cx="9.5" cy="9.5" r="1.1" className="ic-dot" />
		</>
	),
	agent: (
		<>
			<rect x="2.5" y="5" width="11" height="8.5" rx="2.2" />
			<path d="M8 5V2.6" />
			<circle cx="8" cy="2.1" r="1" className="ic-dot" />
			<circle cx="5.8" cy="9.2" r="1.1" className="ic-dot" />
			<circle cx="10.2" cy="9.2" r="1.1" className="ic-dot" />
		</>
	),
	owner: (
		<>
			<circle cx="5.3" cy="8" r="3.1" />
			<path d="M8.4 8H15M12.2 8v2.6M14.4 8v2" />
			<circle cx="5.3" cy="8" r="0.9" className="ic-dot" />
		</>
	),
	oracle: (
		<>
			<path d="M8 1.2L13.2 5.8 8 14.8 2.8 5.8z" />
			<path d="M2.8 5.8h10.4" className="ic-dim" />
			<path d="M4.6 9.6h1.6l1-2.2 1.6 3.4 1-1.8h1.7" className="ic-gold" />
		</>
	),
	vault: (
		<>
			<path d="M8 1.2l5.8 2.1v4.4c0 3.5-2.4 5.9-5.8 7.1-3.4-1.2-5.8-3.6-5.8-7.1V3.3z" />
			<path d="M5.3 8.1l1.9 1.9 3.6-3.8" className="ic-gold" />
		</>
	),
	swap: (
		<>
			<path d="M2 5.3h10.5L9.8 2.6" />
			<path d="M14 10.7H3.5l2.7 2.7" className="ic-gold" />
		</>
	),
	ledger: (
		<>
			<rect x="2.5" y="1.8" width="11" height="3.3" rx="0.9" />
			<rect x="2.5" y="6.35" width="11" height="3.3" rx="0.9" />
			<rect x="2.5" y="10.9" width="11" height="3.3" rx="0.9" className="ic-gold" />
		</>
	),
	merchant: (
		<>
			<rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.4" />
			<path d="M9 3.8L5.4 8.7h2.8l-1 3.5 3.6-4.9H8z" className="ic-fill-gold" />
		</>
	),
}

const badge = (id: NodeId) => id === "oracle" || id === "merchant"
const ease = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)

// ------------------------------------------------------------------ component
export function CircuitBoard({ cfg, vault, oracle }: { cfg: AppConfig; vault?: VaultState; oracle?: OracleState }) {
	const uid = useId().replace(/[^a-zA-Z0-9]/g, "")
	const ref = (k: string) => `url(#${uid}-${k})`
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
	const flatRoutes = L.routes(n)
	const P = L.proj

	const [all, setAll] = useState(false)
	const [shown, setShown] = useState<Set<LayerId>>(() => new Set(LAYERS.map((x) => x.id)))
	const [pulses, setPulses] = useState<Pulse[]>([])
	const [now, setNow] = useState(() => performance.now())
	const [last, setLast] = useState<{ layer: LayerId; text: string; bad: boolean } | null>(null)
	const seq = useRef(0)
	const pathEls = useRef<Record<string, SVGPathElement | null>>({})
	const routesRef = useRef(flatRoutes)
	routesRef.current = flatRoutes
	const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches

	useEffect(
		() =>
			onSignal((sig) => {
				let hops: Hop[] = []
				let text = ""
				if (sig.type === "step") {
					hops = hopsFor(sig.step)
					text = describe({ ...sig.step, label: plainLabel(sig.step.label) })
				} else if (sig.what === "vault") {
					hops = [{ route: "ledger" }]
					text = `Vault read at #${sig.ledger}`
				} else {
					hops = [{ route: "feed" }]
					text = `XLM at $${sig.price.toFixed(5)}`
				}
				if (!hops.length) return
				const t = performance.now()
				const first = routesRef.current[hops[0]!.route]
				if (first) setLast({ layer: first.layer, text, bad: !!hops[0]!.bad })
				setPulses((ps) => [
					...ps.slice(-24),
					...hops.map((h) => ({
						id: ++seq.current,
						route: h.route,
						reverse: !!h.reverse,
						bad: !!h.bad,
						t0: t + (h.delay ?? 0),
						// A rejection by the vault hits the barrier and bounces back: give it time.
						dur: h.bad && h.route === "guardVault" ? 1300 : 950,
					})),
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

	// A route is "hot" while a pulse is on it or just passed; its end nodes light up too.
	const hot = new Map<string, "live" | "bad">()
	const hotNode = new Map<NodeId, "live" | "bad">()
	for (const p of pulses) {
		if (now < p.t0 || now >= p.t0 + p.dur + 700) continue
		const state = p.bad || hot.get(p.route) === "bad" ? "bad" : "live"
		hot.set(p.route, state)
		const r = flatRoutes[p.route]
		if (r) for (const id of [r.from, r.to]) hotNode.set(id, state === "bad" || hotNode.get(id) === "bad" ? "bad" : "live")
	}

	const visible = (key: string, layer: LayerId) => (all ? shown.has(layer) : MAIN_ROUTES.has(key) || hot.has(key))

	const toggle = (id: LayerId) =>
		setShown((s) => {
			const next = new Set(s)
			if (next.has(id)) next.delete(id)
			else next.add(id)
			return next
		})

	// ---------------------------------------------------------------- geometry on screen
	const V = n.vault
	const ring = (r: number) =>
		Array.from({ length: 73 }, (_, i) => {
			const a = (i / 72) * Math.PI * 2
			return P([V.x + Math.cos(a) * r, V.y + Math.sin(a) * r])
		})
	const ringD = (r: number) => toD(ring(r)) + " Z"
	const quad = (l: number, t: number, r: number, b: number, dy = 0) =>
		[P([l, t]), P([r, t]), P([r, b]), P([l, b])].map(([x, y]) => `${x},${y + dy}`).join(" ")

	// Where a pulse coming from AGENT along the guard route meets the barrier.
	const turnAt = (el: SVGPathElement, len: number) => {
		for (let s = len; s > 0; s -= len / 90) {
			const pt = el.getPointAtLength(s)
			const [x, y] = L.unproj([pt.x, pt.y])
			if (Math.hypot(x - V.x, y - V.y) <= L.barrier) return s
		}
		return len * 0.4
	}

	type Drawn = { key: string; x: number; y: number; dir: 1 | -1; seg: [number, number]; len: number; bad: boolean; hit: boolean }
	const drawn: Drawn[] = []
	if (!reduce) {
		for (const pl of pulses) {
			const el = pathEls.current[pl.route]
			const r = flatRoutes[pl.route]
			const k = (now - pl.t0) / pl.dur
			if (!el || !r || k < 0 || k > 1 || !visible(pl.route, r.layer)) continue
			const len = el.getTotalLength()
			let pos: number
			let dir: 1 | -1
			let hit = false
			if (pl.bad && pl.route === "guardVault") {
				// The route runs vault → agent. Start at AGENT, strike the barrier, bounce back.
				const turn = turnAt(el, len)
				if (k < 0.5) {
					pos = len - (len - turn) * ease(k / 0.5)
					dir = -1
				} else {
					pos = turn + (len - turn) * ease((k - 0.5) / 0.5)
					dir = 1
				}
				hit = k > 0.4 && k < 0.72
			} else {
				const e = ease(k)
				pos = (pl.reverse ? 1 - e : e) * len
				dir = pl.reverse ? -1 : 1
			}
			const tail = Math.min(52, len)
			const a = Math.max(0, Math.min(len, pos - dir * tail))
			const pt = el.getPointAtLength(pos)
			drawn.push({ key: String(pl.id), x: pt.x, y: pt.y, dir, seg: [Math.min(a, pos), Math.abs(pos - a)], len, bad: pl.bad, hit })
		}
	}
	const barrierHit = drawn.some((d) => d.hit)

	// ---------------------------------------------------------------- node faces
	const pol = vault?.policy
	const remaining = pol ? pol.max_spend - pol.spent : 0n
	const segs = 10
	const filled = pol && pol.max_spend > 0n ? Math.round(Number((remaining * BigInt(segs * 100)) / pol.max_spend) / 100) : 0
	const fresh = !!oracle && oracle.ageSeconds <= 600
	const live: Record<NodeId, boolean> = {
		model: cfg.llm.enabled,
		agent: !!pol,
		owner: !!vault,
		oracle: fresh,
		vault: !!pol,
		swap: !!oracle?.poolPrice,
		ledger: !!vault,
		merchant: true,
	}
	const tips: Record<NodeId, string> = {
		model: cfg.llm.enabled ? `LLM · ${cfg.llm.model}` : "LLM · switched off on this server",
		agent: `Agent · ${cfg.agent}${pol ? "" : " · no policy"}`,
		owner: `Owner · ${vault?.owner ?? "loading…"}`,
		oracle: oracle ? `Reflector XLM/USD $${oracle.price.toFixed(5)} · ${oracle.ageSeconds}s old` : "Reflector · loading…",
		vault: vault
			? `PolicyGuard · ${fmtXlm(vault.xlm)} XLM · ${fmtXlm(vault.usdc, 4)} USDC · budget ${pol ? `${fmtXlm(remaining)} / ${fmtXlm(pol.max_spend)} XLM` : "no policy"}`
			: "PolicyGuard · loading…",
		swap: oracle?.poolPrice ? `Soroswap XLM/USDC pool $${oracle.poolPrice.toFixed(5)}` : "Soroswap XLM/USDC",
		ledger: vault ? `Ledger #${vault.ledger}` : "Ledger · loading…",
		merchant: `x402 API · ${fmtXlm(BigInt(cfg.priceStroops))} XLM per call → ${cfg.merchant}`,
	}

	const cards = (Object.keys(n) as NodeId[])
		.map((id) => {
			const b = n[id]
			const big = id === "vault"
			let w: number, h: number, x: number, y: number
			if (L.iso) {
				w = big ? 184 : 138
				h = big ? 62 : 46
				const [ax, ay] = P([b.x, b.y])
				x = ax - w / 2
				y = ay - h - (big ? 24 : 10)
			} else {
				w = L.nw + (big ? 28 : 0)
				h = L.nh + (big ? 6 : 0)
				x = b.x - w / 2
				y = b.t - (big ? 4 : 0)
			}
			return { id, x, y, w, h, big }
		})
		.sort((p, q) => p.y + p.h - (q.y + q.h))

	const floor = L.iso ? { l: 40, t: 8, r: 760, b: 352 } : { l: 0, t: 0, r: L.w, b: L.h }
	const gridStep = L.iso ? 40 : 20

	return (
		<div className="circuit" ref={wrap}>
			<div className="circuit-head">
				<span className="eyebrow">How it connects · live</span>
				<button type="button" className="layer-btn" aria-pressed={all} onClick={() => setAll((v) => !v)}>
					Show all signals
				</button>
				{all && (
					<div className="layer-toggles" role="group" aria-label="Routing layers">
						{LAYERS.map((ly) => (
							<button
								key={ly.id}
								type="button"
								className={`layer-btn ly-${ly.id}`}
								aria-pressed={shown.has(ly.id)}
								title={ly.what}
								onClick={() => toggle(ly.id)}
							>
								{ly.name}
							</button>
						))}
					</div>
				)}
			</div>
			<svg className="board" viewBox={`0 0 ${L.w} ${L.h}`} role="img" aria-label="OrbitGuard signal paths. Pulses mark live transactions and reads.">
				<defs>
					<linearGradient id={`${uid}-floor`} x1="0" y1="0" x2="1" y2="1">
						<stop offset="0" stopColor="#0d1a2e" />
						<stop offset="1" stopColor="#060a14" />
					</linearGradient>
					<linearGradient id={`${uid}-slab`} x1="0" y1="0" x2="0" y2="1">
						<stop offset="0" stopColor="#0f2236" />
						<stop offset="1" stopColor="#05080f" />
					</linearGradient>
					<linearGradient id={`${uid}-glass`} x1="0" y1="0" x2="0" y2="1">
						<stop offset="0" stopColor="#1a2a43" stopOpacity="0.97" />
						<stop offset="1" stopColor="#0b1322" stopOpacity="0.98" />
					</linearGradient>
					<linearGradient id={`${uid}-rim`} x1="0" y1="0" x2="1" y2="1">
						<stop offset="0" stopColor="#00e5ff" stopOpacity="0.75" />
						<stop offset="0.5" stopColor="#ffffff" stopOpacity="0.12" />
						<stop offset="1" stopColor="#ffc700" stopOpacity="0.45" />
					</linearGradient>
					<linearGradient id={`${uid}-rim-vault`} x1="0" y1="0" x2="1" y2="1">
						<stop offset="0" stopColor="#ffc700" />
						<stop offset="1" stopColor="#00e5ff" />
					</linearGradient>
					<linearGradient id={`${uid}-plate`} x1="0" y1="0" x2="1" y2="1">
						<stop offset="0" stopColor="#ffc700" stopOpacity="0.22" />
						<stop offset="1" stopColor="#00e5ff" stopOpacity="0.14" />
					</linearGradient>
					<filter id={`${uid}-glow`} x="-50%" y="-50%" width="200%" height="200%">
						<feGaussianBlur stdDeviation="2" />
					</filter>
					<filter id={`${uid}-glow-sm`} x="-50%" y="-50%" width="200%" height="200%">
						<feGaussianBlur in="SourceGraphic" stdDeviation="0.9" result="b" />
						<feMerge>
							<feMergeNode in="b" />
							<feMergeNode in="SourceGraphic" />
						</feMerge>
					</filter>
					<filter id={`${uid}-lift`} x="-20%" y="-30%" width="140%" height="190%">
						<feDropShadow dx="0" dy="4" stdDeviation="3" floodColor="#000" floodOpacity="0.55" />
					</filter>
				</defs>

				{/* board floor: a PCB slab with a fine grid */}
				{L.iso && (
					<>
						<polygon points={[P([floor.l, floor.b]), P([floor.r, floor.b]), P([floor.r, floor.b]).map((v, i) => v + (i ? 10 : 0)), P([floor.l, floor.b]).map((v, i) => v + (i ? 10 : 0))].join(" ")} fill={ref("slab")} />
						<polygon points={[P([floor.r, floor.t]), P([floor.r, floor.b]), P([floor.r, floor.b]).map((v, i) => v + (i ? 10 : 0)), P([floor.r, floor.t]).map((v, i) => v + (i ? 10 : 0))].join(" ")} fill={ref("slab")} opacity="0.7" />
					</>
				)}
				<polygon points={quad(floor.l, floor.t, floor.r, floor.b)} fill={ref("floor")} className="floor-edge" />
				<g className="grid-line">
					{Array.from({ length: Math.floor((floor.r - floor.l) / gridStep) + 1 }, (_, i) => {
						const x = floor.l + i * gridStep
						const [a, b] = [P([x, floor.t]), P([x, floor.b])]
						return <line key={`v${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
					})}
					{Array.from({ length: Math.floor((floor.b - floor.t) / gridStep) + 1 }, (_, i) => {
						const y = floor.t + i * gridStep
						const [a, b] = [P([floor.l, y]), P([floor.r, y])]
						return <line key={`h${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
					})}
				</g>

				{/* sockets: each node's footprint on the board */}
				{L.iso &&
					(Object.keys(n) as NodeId[])
						.filter((id) => id !== "vault")
						.map((id) => <polygon key={id} points={quad(n[id].l, n[id].t, n[id].r, n[id].b)} className={`socket ${hotNode.get(id) ? `is-${hotNode.get(id)}` : ""}`} />)}

				{/* guard barrier around POLICYGUARD */}
				<path d={ringD(L.barrier)} className={`barrier-fill ${barrierHit ? "is-hit" : ""}`} />

				{/* traces */}
				{Object.entries(flatRoutes).map(([key, r]) => {
					if (!visible(key, r.layer)) return null
					const state = hot.get(key)
					const pts = r.pts.map(P)
					const d = toD(pts)
					return (
						<g key={key} className={`trace-g ly-${r.layer} ${state ? `is-${state}` : ""}`}>
							{state && <path d={d} className="trace-halo" filter={ref("glow")} />}
							<path d={d} className="trace-path" ref={(el) => void (pathEls.current[key] = el)} />
							{pts.slice(1, -1).map(([x, y], i) => (
								<circle key={i} cx={x} cy={y} r={3.4} className="via" />
							))}
							{[pts[0]!, pts[pts.length - 1]!].map(([x, y], i) => (
								<rect key={`p${i}`} x={x - 3.2} y={y - 3.2} width={6.4} height={6.4} rx={1} className="pad" />
							))}
						</g>
					)
				})}

				{/* POLICYGUARD platform: stacked plates */}
				<g className="platform">
					{L.iso ? (
						[0, -7, -14].map((dy, i) => (
							<polygon key={i} points={quad(V.l - 16, V.t - 16, V.r + 16, V.b + 16, dy)} className={`plate plate-${i}`} fill={i === 2 ? ref("plate") : undefined} />
						))
					) : (
						[8, 4].map((dy, i) => <rect key={i} x={V.l - 6 + i * 3} y={V.t - 4 + dy} width={L.nw + 12 - i * 6} height={L.nh} rx={6} className={`plate plate-${i}`} />)
					)}
				</g>

				<path d={ringD(L.barrier)} className={`barrier ${barrierHit ? "is-hit" : ""}`} filter={barrierHit ? ref("glow-sm") : undefined} />

				{/* nodes: frosted glass cards with hardware icons */}
				{cards.map(({ id, x, y, w, h, big }) => {
					const state = hotNode.get(id)
					return (
						<g key={id} className={`node node-${id} ${all || state || MAIN_NODES.has(id) ? "" : "is-quiet"} ${state ? `is-${state}` : ""}`}>
							<title>{tips[id]}</title>
							<rect x={x} y={y + 4} width={w} height={h} rx={6} className="node-depth" />
							<rect x={x} y={y} width={w} height={h} rx={6} fill={ref("glass")} stroke={ref(big ? "rim-vault" : "rim")} className="node-face" filter={ref("lift")} />
							<path d={`M${x + 8} ${y + 0.8}H${x + w - 8}`} className="node-sheen" />
							<g transform={`translate(${x + 11} ${big ? y + 11 : y + (badge(id) ? 8 : (h - 18) / 2)}) scale(${big ? 1.4 : 1.125})`} className="ic">
								{ICONS[id]}
							</g>
							<text x={x + (big ? 46 : 37)} y={y + (big ? 27 : badge(id) ? 20 : h / 2 + 4.5)} className="node-name">
								{NAMES[id]}
							</text>
							<circle cx={x + w - 12} cy={y + 12} r={3.5} className={`status-dot ${live[id] ? "is-on" : ""}`} />
							{big && (
								<g aria-hidden>
									{Array.from({ length: segs }, (_, i) => {
										const sw = (w - 46 - 14 - (segs - 1) * 2.5) / segs
										return <rect key={i} x={x + 46 + i * (sw + 2.5)} y={y + 38} width={sw} height={8} rx={1.5} className={`seg ${i < filled ? "is-on" : ""}`} />
									})}
								</g>
							)}
							{id === "oracle" && oracle && (
								<g>
									<rect x={x + 37} y={y + 26} width={54} height={15} rx={7.5} className="badge-pill" />
									<text x={x + 64} y={y + 37.5} className="badge-text">
										${oracle.price.toFixed(3)}
									</text>
								</g>
							)}
							{id === "merchant" && (
								<g>
									<rect x={x + 37} y={y + 26} width={50} height={15} rx={7.5} className="badge-pill" />
									<text x={x + 62} y={y + 37.5} className="badge-text">
										{fmtXlm(BigInt(cfg.priceStroops), 0)} XLM
									</text>
								</g>
							)}
						</g>
					)
				})}

				{/* packets */}
				{drawn.map((d) => (
					<g key={d.key} className={`packet ${d.bad ? "is-bad" : ""}`}>
						<path
							d={pathEls.current[[...pulses].find((p) => String(p.id) === d.key)!.route]?.getAttribute("d") ?? ""}
							className="packet-trail"
							strokeDasharray={`${d.seg[1]} ${d.len + 100}`}
							strokeDashoffset={-d.seg[0]}
						/>
						<circle cx={d.x} cy={d.y} r={7} className="packet-halo" filter={ref("glow")} />
						<circle cx={d.x} cy={d.y} r={4} className="packet-core" />
					</g>
				))}
			</svg>
			<div className={`circuit-log ${last?.bad ? "is-bad" : ""}`} aria-live="off">
				{last ? (
					<>
						<StatusPill variant={last.bad ? "blocked" : "approved"}>{last.bad ? "Blocked" : "Live"}</StatusPill>{" "}
						<span className="circuit-log-layer">{LAYERS.find((x) => x.id === last.layer)?.name}</span> <Amounts>{last.text}</Amounts>
					</>
				) : (
					<span className="muted"><StatusPill variant="pending">Pending</StatusPill> Waiting for the next transaction…</span>
				)}
			</div>
		</div>
	)
}
