import { useEffect, useRef, type CSSProperties, type ReactNode } from "react"
import { type VaultState } from "../lib/chain"
import { fmtXlm } from "../lib/config"
import { Amounts } from "./ui"

type Policy = VaultState["policy"] | undefined
const XLM = 10_000_000n
/** The demo policy, used until the live one is read (or when the vault has none). */
const DEFAULT_CAP = 5n * XLM

const ICON = {
	prompt: <path d="M4 5h16v11H11l-4.5 3.5V16H4zM8 9h8M8 12h5" />,
	shield: <path d="M12 2.5 20 5.5v6c0 5-3.4 8.3-8 10-4.6-1.7-8-5-8-10v-6zM9 9l6 6M15 9l-6 6" />,
	robot: <path d="M12 3v3M6 8.5h12v9H6zM3.5 12v3M20.5 12v3M9.5 12v1.5M14.5 12v1.5" />,
	payee: <path d="M15 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M4.5 20c.6-3.8 3.4-6 7-6 1.2 0 2.3.2 3.2.7M15 18l2 2 4-4.5" />,
	clock: <path d="M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0M12 7v5l3.5 2" />,
	cap: <path d="M4 17a8.5 8.5 0 1 1 16 0M12 15l4-5M4 17h2M18 17h2" />,
	price: <path d="M3.5 17 9 11l4 3.5 7.5-8M15.5 6.5h5v5" />,
	coins: <path d="M18.5 7c0 1.7-2.9 3-6.5 3S5.5 8.7 5.5 7 8.4 4 12 4s6.5 1.3 6.5 3M5.5 7v5c0 1.7 2.9 3 6.5 3s6.5-1.3 6.5-3V7M5.5 12v5c0 1.7 2.9 3 6.5 3s6.5-1.3 6.5-3v-5" />,
	swap: <path d="M4 8.5h15l-3.5-3.5M20 15.5H5l3.5 3.5" />,
}

export type IconName = keyof typeof ICON
export function Icon({ name }: { name: IconName }) {
	return (
		<svg className="flow-icon" viewBox="0 0 24 24" aria-hidden>
			{ICON[name]}
		</svg>
	)
}

/** A lit wire between two steps. The line redraws itself down the page when the steps stack.
 *  `cut`: the request was stopped, so the wire breaks and nothing travels past it. */
export function Wire({ cut, i }: { cut?: boolean; i: number }) {
	const line = (cls: string) => (
		<>
			<line className={`${cls} is-across`} x1="0" y1="50%" x2="100%" y2="50%" pathLength={100} />
			<line className={`${cls} is-down`} x1="50%" y1="0" x2="50%" y2="100%" pathLength={100} />
		</>
	)
	return (
		<span className={`flow-link ${cut ? "is-cut" : ""}`} style={at(i)} aria-hidden>
			<svg>
				{line("wire-glow")}
				{line("wire")}
				{!cut && line("wire-pulse")}
			</svg>
			{cut && (
				<svg className="wire-break" viewBox="0 0 16 16">
					<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
				</svg>
			)}
		</span>
	)
}

/** Position in the sequence: the stylesheet turns it into an animation delay. */
export const at = (i: number) => ({ "--i": i }) as CSSProperties

/** Plays the sequence once each time the element scrolls into view. At rest it shows the outcome.
 *  Pass `ready` when the element mounts later than the component. */
export function useReplay<T extends HTMLElement = HTMLElement>(ready = true) {
	const ref = useRef<T>(null)
	useEffect(() => {
		const el = ref.current
		if (!el) return
		const io = new IntersectionObserver(([e]) => el.classList.toggle("is-playing", !!e?.isIntersecting), { threshold: 0.35 })
		io.observe(el)
		return () => io.disconnect()
	}, [ready])
	return ref
}

/** Guards: one over-limit request, checked rule by rule in the contract's own order. */
export function AttackFlow({ policy }: { policy: Policy }) {
	const ref = useReplay()
	const cap = policy?.max_spend ?? DEFAULT_CAP
	const checks: { icon: IconName; name: string; verdict: string; bad?: boolean }[] = [
		{ icon: "payee", name: "Wallet", verdict: "Approved" },
		{ icon: "clock", name: "Wait time", verdict: "Ready" },
		{ icon: "cap", name: `${fmtXlm(cap, 0)} XLM limit`, verdict: "Over", bad: true },
	]
	return (
		<figure className="visual-card flow" ref={ref}>
			<figcaption className="flow-head">
				<span className="visual-caption-title">How an attack is stopped</span>
				<span className="chip">Example</span>
			</figcaption>
			<div className="attack-flow">
				<div className="flow-stage">
					<span className="flow-step">1. Request</span>
					<div className="flow-box is-threat">
						<Icon name="robot" />
						<strong>Pay <span className="num">{fmtXlm(cap + XLM, 0)} XLM</span></strong>
						<span>Hijacked agent</span>
					</div>
				</div>
				<Wire i={0} />
				<div className="flow-stage">
					<span className="flow-step">2. Check</span>
					<ul className="flow-box flow-checks">
						{checks.map((c, i) => (
							<li key={c.name} className={c.bad ? "is-bad" : "is-ok"} style={at(i + 1)}>
								<Icon name={c.icon} />
								<span><Amounts>{c.name}</Amounts></span>
								<strong>{c.verdict}</strong>
							</li>
						))}
					</ul>
				</div>
				<Wire i={4} cut />
				<div className="flow-stage">
					<span className="flow-step">3. Verdict</span>
					<div className="flow-box is-safe" style={at(5)}>
						<Icon name="coins" />
						<strong>Blocked</strong>
						<span>No money moves</span>
					</div>
				</div>
			</div>
		</figure>
	)
}

/** Vault: the checks in front of each way the agent can spend. */
export function PaymentGates({ policy }: { policy: Policy }) {
	const ref = useReplay()
	const cooldown = { icon: "clock" as const, name: "Wait", note: policy ? `${Number(policy.cooldown_ms) / 1000} s` : "—" }
	const cap = { icon: "cap" as const, name: "Limit", note: policy ? `${fmtXlm(policy.max_spend, 0)} XLM` : "—" }
	return (
		<figure className="visual-card flow" ref={ref}>
			<figcaption className="flow-head">
				<span className="visual-caption-title">The agent must pass every check</span>
			</figcaption>
			<div className="gate-rows">
				<GateRow title="Payment" gates={[{ icon: "payee", name: "Wallet", note: "Approved" }, cooldown, cap]} end={{ icon: "coins", name: "Paid" }} />
				<GateRow title="Swap" gates={[cooldown, cap, { icon: "price", name: "Price", note: "Fresh, fair" }]} end={{ icon: "swap", name: "Swapped" }} />
			</div>
		</figure>
	)
}

type Gate = { icon: IconName; name: ReactNode; note: string }
function GateRow({ title, gates, end }: { title: string; gates: Gate[]; end: { icon: IconName; name: string } }) {
	return (
		<div className="gate-row">
			<h3>{title}</h3>
			<ol>
				{gates.map((g, i) => (
					<li key={g.icon} className="gate" style={at(i)}>
						{i > 0 && <Wire i={i} />}
						<Icon name={g.icon} />
						<strong>{g.name}</strong>
						<span><Amounts>{g.note}</Amounts></span>
					</li>
				))}
				<li className="gate is-end" style={at(gates.length)}>
					<Wire i={gates.length} />
					<Icon name={end.icon} />
					<strong>{end.name}</strong>
					<span>On-chain</span>
				</li>
			</ol>
		</div>
	)
}
