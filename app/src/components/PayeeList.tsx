import { useState } from "react"
import { type AppConfig } from "../lib/config"
import { checkPayee, MAX_PAYEES } from "../lib/payees"
import { Addr } from "./ui"
import "../owner-choices.css"

/** The wallets the agent may pay. Nothing changes on the vault until the owner saves the rules. */
export function PayeeList({
	cfg,
	vaultId,
	payees,
	saved,
	draft,
	onDraft,
	onChange,
}: {
	cfg: AppConfig
	vaultId: string
	payees: string[]
	/** The list the vault holds now, if it has rules. */
	saved: string[] | undefined
	/** Text typed but not added yet. The form can't be saved while there is any. */
	draft: string
	onDraft: (text: string) => void
	onChange: (payees: string[]) => void
}) {
	const [error, setError] = useState<string>()
	const add = () => {
		const r = checkPayee(draft, payees, vaultId)
		if ("error" in r) return setError(r.error)
		onChange([...payees, r.address])
		onDraft("")
		setError(undefined)
	}
	const removed = (saved ?? []).filter((p) => !payees.includes(p)).length

	return (
		<div className="payees" role="group" aria-labelledby="payees-title">
			<div className="payees-head">
				<span id="payees-title">Approved wallets</span>
				<span className="num muted">
					{payees.length}/{MAX_PAYEES}
				</span>
			</div>
			<ul>
				{payees.map((p) => (
					<li key={p}>
						<Addr value={p} />
						{p === cfg.merchant && <span className="muted small">demo shop</span>}
						{p === cfg.attacker && <span className="bad-text small">the demo thief: attacks on your vault will get through</span>}
						{saved && !saved.includes(p) && <span className="live-text small">not saved yet</span>}
						<button type="button" className="btn btn-ghost small" aria-label={`Remove ${p}`} onClick={() => onChange(payees.filter((x) => x !== p))}>
							Remove
						</button>
					</li>
				))}
			</ul>
			{payees.length === 0 && <p className="muted small">No approved wallets: the agent can’t pay anyone. It may still swap inside the vault.</p>}
			{removed > 0 && (
				<p className="live-text small">
					{removed === 1 ? "1 wallet is" : `${removed} wallets are`} removed here but still approved on the vault until you save.
				</p>
			)}
			<div className="payees-add">
				<input
					aria-label="Wallet address to approve"
					aria-invalid={!!error}
					aria-describedby="payees-note"
					placeholder="G… or C… address"
					autoComplete="off"
					spellCheck={false}
					value={draft}
					onChange={(e) => {
						onDraft(e.target.value)
						setError(undefined)
					}}
					onKeyDown={(e) => {
						if (e.key !== "Enter") return
						e.preventDefault() // Enter adds the wallet; it must not sign the whole form.
						add()
					}}
				/>
				<button type="button" className="btn small" disabled={!draft.trim()} onClick={add}>
					Add
				</button>
			</div>
			<p id="payees-note" className={`small ${error ? "bad-text" : "muted"}`} role={error ? "alert" : undefined}>
				{error ?? "The agent can only pay wallets on this list. Check each address: a payment can’t be taken back."}
			</p>
		</div>
	)
}
