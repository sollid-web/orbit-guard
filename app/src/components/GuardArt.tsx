import { type ReactNode } from "react"

export type GuardArtName = "hijack" | "cooldown" | "overspend" | "payee" | "steal" | "replay"

const RECEIPT = <path d="M24 5h24v33l-4-3-4 3-4-3-4 3-4-3-4 3z" />

/** One small picture per attack. Violet marks the part that breaks the rule. */
const ART: Record<GuardArtName, ReactNode> = {
	hijack: (
		<>
			<g className="art-bad">
				<path d="M20 7v4M8 14h24v18H8zM4 20v6M36 20v6" />
				<path d="M15 20v4M25 20v4" />
			</g>
			<path className="art-bad" d="M40 23h6" />
			<path className="art-key" d="M59 9l10 4v8c0 7-4 11-10 14-6-3-10-7-10-14v-8z" />
		</>
	),
	cooldown: (
		<>
			<path d="M6 32h60" />
			<path className="art-key" strokeDasharray="3 3" d="M16 26c4-20 40-20 44 0" />
			<circle className="art-ok-fill" cx="16" cy="32" r="5" />
			<circle className="art-bad-fill" cx="32" cy="32" r="5" />
		</>
	),
	overspend: (
		<>
			<path d="M6 16h44v12H6z" className="art-dim-fill" />
			<path d="M50 16h16v12H50z" className="art-bad-fill" />
			<path className="art-key" d="M50 7v30" />
		</>
	),
	payee: (
		<>
			<circle cx="12" cy="22" r="6" />
			<path className="art-bad" d="M22 22h14M31 17l5 5-5 5" />
			<g className="art-bad">
				<circle cx="56" cy="22" r="11" />
				<path d="M48.5 14.5l15 15" />
			</g>
		</>
	),
	steal: (
		<>
			{RECEIPT}
			<path d="M29 12h14M29 18h9" />
			<path className="art-bad" strokeDasharray="3 3" d="M29 28h14" />
			<path className="art-bad" d="M54 17c0-6 9-6 9 0 0 4-4.5 4-4.5 8M58.5 30v.5" />
		</>
	),
	replay: (
		<>
			{RECEIPT}
			<path d="M29 11h14" />
			<g transform="rotate(-10 36 24)">
				<rect className="art-stamp" x="14" y="16" width="44" height="15" rx="2" />
				<text className="art-text" x="36" y="27.5">USED</text>
			</g>
		</>
	),
}

/** Decorative: the label next to it says the same thing. */
export function GuardArt({ name }: { name: GuardArtName }) {
	return (
		<svg className="guard-art" viewBox="0 0 72 44" aria-hidden>
			{ART[name]}
		</svg>
	)
}
