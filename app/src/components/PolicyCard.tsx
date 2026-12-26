import { useEffect, useState } from "react"
import { type VaultState } from "../lib/chain"
import { type AppConfig } from "../lib/config"
import { PayeeList } from "./PayeeList"
import { Addr, Spinner } from "./ui"

type Limits = { max_spend: bigint; cooldown_ms: bigint; payees: string[] }

/** The owner's limits: set them, see in plain words what they allow, then sign. */
export function PolicyCard({
	cfg,
	vaultId,
	agent,
	policy,
	busy,
	signer,
	onSave,
	onRevoke,
}: {
	cfg: AppConfig
	vaultId: string
	/** Address of the agent these limits are for. */
	agent: string
	policy: VaultState["policy"] | undefined
	busy: string | null
	signer: string
	onSave: (limits: Limits) => void
	onRevoke: () => void
}) {
	const [spend, setSpend] = useState("5")
	const [wait, setWait] = useState("10")
	const [payees, setPayees] = useState([cfg.merchant])
	const [draft, setDraft] = useState("")

	// Prefill the form from the live policy whenever the vault changes.
	useEffect(() => {
		if (!policy) return
		setSpend(String(Number(policy.max_spend) / 1e7))
		setWait(String(Number(policy.cooldown_ms) / 1000))
		setPayees(policy.payees)
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [vaultId, policy === null])

	const stroops = Math.round(Number(spend) * 1e7)
	const spendOk = Number.isSafeInteger(stroops) && stroops > 0
	const draftOk = !draft.trim()
	const waitOk = /^\d{1,9}(\.\d{1,3})?$/.test(wait.trim())

	return (
		<form
			className="policy-form"
			onSubmit={(e) => {
				e.preventDefault()
				if (spendOk && waitOk && draftOk) onSave({ max_spend: BigInt(stroops), cooldown_ms: BigInt(Math.round(Number(wait) * 1000)), payees })
			}}
		>
			<Dial label="Spending limit (XLM)" name="spend" value={spend} onChange={setSpend} min={1} top={20} />
			<Dial label="Wait between payments (seconds)" name="wait" value={wait} onChange={setWait} min={0} top={60} />
			<PayeeList cfg={cfg} vaultId={vaultId} payees={payees} saved={policy?.payees} draft={draft} onDraft={setDraft} onChange={setPayees} />
			<p className="policy-preview" aria-live="polite">
				{!draftOk ? (
					"You typed a wallet address but haven’t added it. Press Add, or clear it, before you save."
				) : spendOk && waitOk ? (
					<>
						The agent can spend at most <strong className="num">{Number(spend)} XLM</strong> until you renew it
						{Number(wait) > 0 ? (
							<>
								, with <strong className="num">{Number(wait)} s</strong> between payments
							</>
						) : (
							<>
								, with <strong>no wait</strong> between payments
							</>
						)}
						. Even if hijacked, it cannot go past this.
					</>
				) : (
					"Enter a limit above 0 and a wait of 0 seconds or more."
				)}
			</p>
			<div className="row">
				<button className="btn btn-primary" type="submit" disabled={!!busy || !spendOk || !waitOk || !draftOk}>
					{busy === "set_policy" ? <><Spinner /> Signing…</> : policy ? "Save limits" : "Turn on rules"}
				</button>
				<button
					className="btn"
					type="button"
					disabled={!!busy || !policy}
					title={policy ? "Stop the agent from spending" : "The agent isn’t active"}
					onClick={onRevoke}
				>
					{busy === "revoke" ? <><Spinner /> Signing…</> : "Turn off agent"}
				</button>
			</div>
			<p className="muted small">
				These rules are for {agent === cfg.agent ? "the demo agent" : "your own agent"} <Addr value={agent} />. Saving gives it a fresh limit. Signing with {signer}.
			</p>
		</form>
	)
}

/** A slider for the usual range and a box for any exact value; both edit the same number. */
function Dial({ label, name, value, onChange, min, top }: { label: string; name: string; value: string; onChange: (v: string) => void; min: number; top: number }) {
	const n = Number(value)
	const max = Number.isFinite(n) ? Math.max(top, Math.ceil(n)) : top
	return (
		<div className="dial">
			<label htmlFor={`policy-${name}`}>{label}</label>
			<input id={`policy-${name}`} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
			<input type="range" aria-label={`${label}, slider`} min={min} max={max} step={1} value={Number.isFinite(n) ? n : min} onChange={(e) => onChange(e.target.value)} />
		</div>
	)
}
