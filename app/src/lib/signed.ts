/** Payments an owner signs one by one, on a SignedVault. */
import { Address, nativeToScVal } from "@stellar/stellar-sdk"
import { checkAgent } from "./agents"
import { type Chain } from "./chain"
import { checkPayee } from "./payees"

export type SignedPayment = {
	id: bigint
	agent: string
	to: string
	amount: bigint
	note: string
	expires_at: bigint
	uses_left: number
	every_s: bigint
	last_paid: bigint
	cancelled: boolean
}
export type SignedVaultState = { owner: string; xlm: bigint; payments: SignedPayment[] }

const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" })

/** The vault's balance, owner and newest 20 payments, newest first. */
export async function readSignedVault(chain: Chain, vault: string): Promise<SignedVaultState> {
	const [owner, xlm, count] = (await Promise.all([
		chain.read(vault, "owner"),
		chain.read(chain.cfg.token, "balance", [new Address(vault).toScVal()]),
		chain.read(vault, "count"),
	])) as [string, bigint, bigint]
	const from = count > 20n ? count - 19n : 1n
	const payments = (await chain.read(vault, "payments", [u64(from), u64(20n)])) as SignedPayment[]
	return { owner, xlm, payments: payments.reverse() }
}

export type PaymentStatus = "Ready" | "Waiting" | "Used" | "Expired" | "Cancelled"
export function statusOf(p: SignedPayment, nowS: number): PaymentStatus {
	const now = BigInt(nowS)
	if (p.uses_left === 0) return "Used"
	if (p.cancelled) return "Cancelled"
	if (now >= p.expires_at) return "Expired"
	return p.last_paid !== 0n && now - p.last_paid < p.every_s ? "Waiting" : "Ready"
}

// ------------------------------------------------------------------ signing

const SECONDS = { hour: 3_600, day: 86_400, week: 604_800, month: 2_592_000 } as const
export type Span = keyof typeof SECONDS
/** Limits of the contract (contracts/signed-vault/src/lib.rs). */
const MAX_USES = 366
const MAX_LIFETIME_S = 366 * 86_400
const MAX_NOTE_BYTES = 140

export type TermsForm = { agent: string; to: string; amount: string; note: string; lasts: Span; uses: string; every: Span }
/** Exactly what the owner's signature covers. */
export type Terms = { agent: string; to: string; amount: bigint; note: string; expires_at: bigint; uses: number; every_s: bigint }

export function checkTerms(f: TermsForm, vault: string, owner: string | undefined, nowS: number): { terms: Terms } | { error: string } {
	const agent = checkAgent(f.agent, owner)
	if ("error" in agent) return agent
	const to = checkPayee(f.to, [], vault)
	if ("error" in to) return to
	const m = /^(\d{1,11})(?:\.(\d{1,7}))?$/.exec(f.amount.trim())
	const amount = m ? BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0")) : 0n
	if (amount <= 0n) return { error: "Enter an amount above 0, with at most 7 decimals." }
	const note = f.note.trim()
	if (!note) return { error: "Say what the payment is for." }
	if (new TextEncoder().encode(note).length > MAX_NOTE_BYTES) return { error: "Shorten what the payment is for." }
	const uses = Number(f.uses)
	if (!Number.isInteger(uses) || uses < 1 || uses > MAX_USES) return { error: `Choose between 1 and ${MAX_USES} payments.` }
	const every = uses === 1 ? 0 : SECONDS[f.every]
	const lifetime = Math.max(SECONDS[f.lasts], uses * every)
	if (lifetime > MAX_LIFETIME_S) return { error: "A signed payment can stay open for a year at most. Choose fewer payments." }
	return { terms: { agent: agent.address, to: to.address, amount, note, expires_at: BigInt(nowS + lifetime), uses, every_s: BigInt(every) } }
}

/** The exact amount: a signature must never be shown rounded. */
export function exactXlm(stroops: bigint): string {
	const rest = (stroops % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "")
	return `${(stroops / 10_000_000n).toLocaleString("en-US")}${rest && `.${rest}`} XLM`
}

export function summary(t: Terms): string {
	const one = `${exactXlm(t.amount)} to ${t.to.slice(0, 5)}…${t.to.slice(-5)}`
	if (t.uses === 1) return `${one}, once.`
	const span = (Object.keys(SECONDS) as Span[]).find((s) => BigInt(SECONDS[s]) === t.every_s)
	return `${one}, up to ${t.uses} times, at most once ${span === "hour" ? "an" : "a"} ${span}. ${exactXlm(t.amount * BigInt(t.uses))} in all.`
}
