import { useEffect, useState } from "react"
import { explainError, type Chain, type VaultState } from "../lib/chain"
import { fmtXlm, type AppConfig } from "../lib/config"
import type { OwnerMethod, OwnerSession } from "../lib/owner"

// Wallet + passkey kits are heavy; load them only when the owner deck needs them.
const owner = () => import("../lib/owner")
import { Addr, usePoll, useToast } from "./ui"

type Props = {
	cfg: AppConfig
	chain: Chain
	vaultId: string
	state?: VaultState
	session: OwnerSession | null
	setSession: (s: OwnerSession | null) => void
	setVault: (id: string) => void
	refresh: () => void
}

export function OwnerDeck({ cfg, chain, vaultId, state, session, setSession, setVault, refresh }: Props) {
	const toast = useToast()
	const [busy, setBusy] = useState<string | null>(null)
	const [maxSpend, setMaxSpend] = useState("5")
	const [cooldown, setCooldown] = useState("10000")
	const [fundAmt, setFundAmt] = useState("10")
	const [withdrawAmt, setWithdrawAmt] = useState("1")
	const [withdrawToken, setWithdrawToken] = useState<"xlm" | "usdc">("usdc")

	// Prefill the form from the live policy whenever the vault changes.
	const policy = state?.policy
	useEffect(() => {
		if (!policy) return
		setMaxSpend(String(Number(policy.max_spend) / 1e7))
		setCooldown(policy.cooldown_ms.toString())
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [vaultId, policy === null])

	const balance = usePoll(session ? () => chain.accountXlm(session.address) : null, 10_000, [session?.address])

	// Silent passkey restore on load.
	useEffect(() => {
		if (session) return
		owner()
			.then((m) => m.signInPasskey(cfg, false))
			.then((s) => s && setSession(s))
			.catch(() => {})
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])

	async function act<T>(key: string, title: string, fn: () => Promise<T>, txOf?: (r: T) => string | undefined) {
		setBusy(key)
		try {
			const r = await fn()
			toast({ kind: "ok", title, txHash: txOf?.(r) })
			refresh()
			void balance.refresh()
			return r
		} catch (e) {
			toast({ kind: "error", title: `${title} failed`, detail: explainError(e) })
		} finally {
			setBusy(null)
		}
	}

	const isOwner = !!session && !!state && session.address === state.owner
	const isDemo = vaultId === cfg.demoVault
	const invoke = (m: OwnerMethod, args: Record<string, unknown>, title: string) =>
		act(m, title, () => session!.invoke(vaultId, m, args), (h) => h)

	const policyValid = Number(maxSpend) > 0 && /^\d+$/.test(cooldown.trim())
	const withdrawStroops = Math.round(Number(withdrawAmt) * 1e7)

	return (
		<section className="panel panel-secondary">
			<header className="panel-head">
				<h2>Owner control deck</h2>
				<span className="chip">{session ? session.label : "not connected"}</span>
			</header>

			{!session ? (
				<div className="connect-grid">
					<div className="connect-card">
						<h3>Browser wallet</h3>
						<p className="muted">Freighter / Varial, xBull, Albedo, Lobstr… via Stellar Wallets Kit. You pay your own fees.</p>
						<button
							className="btn btn-primary"
							disabled={!!busy}
							onClick={() =>
								act("connect", "Wallet connected", async () => {
									const s = await (await owner()).connectWallet(cfg, chain)
									setSession(s)
									return s
								})
							}
						>
							{busy === "connect" ? "Connecting…" : "Connect wallet"}
						</button>
					</div>
					<div className="connect-card">
						<h3>Passkey smart account</h3>
						<p className="muted">Seedless. A WebAuthn passkey controls an OpenZeppelin smart account; the OrbitGuard relayer sponsors fees.</p>
						<div className="row">
							<button
								className="btn btn-primary"
								disabled={!!busy}
								onClick={() =>
									act("passkey-new", "Passkey smart account deployed", async () => {
										const s = await (await owner()).createPasskey(cfg)
										setSession(s)
										return s
									})
								}
							>
								{busy === "passkey-new" ? "Creating…" : "Create passkey"}
							</button>
							<button
								className="btn"
								disabled={!!busy}
								onClick={() =>
									act("passkey-in", "Signed in with passkey", async () => {
										const s = await (await owner()).signInPasskey(cfg, true)
										if (!s) throw new Error("No smart account found for that passkey")
										setSession(s)
										return s
									})
								}
							>
								Sign in
							</button>
						</div>
					</div>
				</div>
			) : (
				<>
					<div className="identity">
						<div>
							<div className="muted small">{session.kind === "passkey" ? "Smart account" : "Account"}</div>
							<Addr value={session.address} you={isOwner} />
						</div>
						<div>
							<div className="muted small">Balance</div>
							<span className="mono">{balance.data === undefined ? "…" : balance.data === null ? "unfunded" : `${fmtXlm(balance.data)} XLM`}</span>
						</div>
						<div className="row">
							{session.kind === "wallet" && (
								<button
									className="btn btn-ghost"
									disabled={!!busy}
									onClick={() => act("friendbot", "Funded with 10 000 testnet XLM by Friendbot", async () => (await owner()).friendbot(session.address))}
								>
									{busy === "friendbot" ? "Funding…" : "Friendbot"}
								</button>
							)}
							<button
								className="btn btn-ghost"
								onClick={() => {
									void session.disconnect()
									setSession(null)
								}}
							>
								Disconnect
							</button>
						</div>
					</div>

					{isOwner ? (
						<>
							<SetupChecklist state={state} />
							<form
								className="policy-form"
								onSubmit={(e) => {
									e.preventDefault()
									void invoke(
										"set_policy",
										{
											agent: cfg.agent,
											max_spend: BigInt(Math.round(Number(maxSpend) * 1e7)),
											cooldown_ms: BigInt(cooldown.trim()),
											payees: [cfg.merchant],
										},
										"Policy updated on-chain (new session)",
									)
								}}
							>
								<label>
									<span>Max spend per session (XLM)</span>
									<input inputMode="decimal" value={maxSpend} onChange={(e) => setMaxSpend(e.target.value)} />
								</label>
								<label>
									<span>Cooldown (ms)</span>
									<input inputMode="numeric" value={cooldown} onChange={(e) => setCooldown(e.target.value)} />
								</label>
								<div className="row">
									<button className="btn btn-primary" type="submit" disabled={!!busy || !policyValid}>
										{busy === "set_policy" ? "Signing…" : state?.policy ? "Sign set_policy" : "Authorize agent"}
									</button>
									<button
										className="btn btn-danger"
										type="button"
										disabled={!!busy || !state?.policy}
										title={state?.policy ? "Remove the agent's authority" : "Agent is not authorized"}
										onClick={() => void invoke("revoke", { agent: cfg.agent }, "Agent revoked on-chain")}
									>
										{busy === "revoke" ? "Signing…" : "Revoke agent"}
									</button>
								</div>
								<p className="muted small">
									Agent <Addr value={cfg.agent} /> · may pay only the x402 merchant <Addr value={cfg.merchant} /> · signing as{" "}
									{session.kind === "passkey" ? "passkey (fee sponsored)" : "wallet"}
								</p>
							</form>
							<div className="fund-row">
								<label>
									<span>Fund vault (XLM)</span>
									<input inputMode="decimal" value={fundAmt} onChange={(e) => setFundAmt(e.target.value)} />
								</label>
								<button
									className="btn"
									disabled={!!busy || !(Number(fundAmt) > 0)}
									onClick={() => act("fund", `Deposited ${fundAmt} XLM into the vault`, () => session.fund(vaultId, Number(fundAmt)), (h) => h)}
								>
									{busy === "fund" ? "Signing…" : "Deposit"}
								</button>
							</div>
							<div className="fund-row">
								<label>
									<span>Withdraw to your account</span>
									<input inputMode="decimal" value={withdrawAmt} onChange={(e) => setWithdrawAmt(e.target.value)} />
								</label>
								<select aria-label="Token" value={withdrawToken} onChange={(e) => setWithdrawToken(e.target.value as "xlm" | "usdc")}>
									<option value="usdc">USDC</option>
									<option value="xlm">XLM</option>
								</select>
								<button
									className="btn"
									disabled={!!busy || !(withdrawStroops > 0)}
									onClick={() =>
										void invoke(
											"withdraw",
											{
												token: withdrawToken === "usdc" ? cfg.quoteToken : cfg.token,
												to: session.address,
												amount: BigInt(withdrawStroops),
											},
											`Withdrew ${withdrawAmt} ${withdrawToken.toUpperCase()} from the vault`,
										)
									}
								>
									{busy === "withdraw" ? "Signing…" : "Withdraw"}
								</button>
							</div>
						</>
					) : (
						<div className="notice">
							<p>
								{isDemo ? (
									<>
										The shared demo vault is owned by the server's demo key <Addr value={cfg.demoOwner} />. Deploy your own PolicyGuard
										vault — you become its owner and sign every policy change.
									</>
								) : (
									<>
										This vault is owned by {state ? <Addr value={state.owner} /> : "…"}, not by your connected account.
									</>
								)}
							</p>
							<div className="row">
								<button
									className="btn btn-primary"
									disabled={!!busy}
									onClick={() =>
										act(
											"deploy",
											"Your PolicyGuard vault is live",
											async () => {
												const r = await (await owner()).deployVault(session.address)
												setVault(r.contractId)
												return r
											},
											(r) => r.txHash,
										)
									}
								>
									{busy === "deploy" ? "Deploying…" : "Deploy my own vault"}
								</button>
								{!isDemo && (
									<button className="btn btn-ghost" onClick={() => setVault(cfg.demoVault)}>
										Back to demo vault
									</button>
								)}
							</div>
						</div>
					)}
				</>
			)}
		</section>
	)
}

function SetupChecklist({ state }: { state?: VaultState }) {
	if (!state || (state.xlm > 0n && state.policy)) return null
	return (
		<ol className="checklist">
			<li className="done">Vault deployed — you are the owner</li>
			<li className={state.xlm > 0n ? "done" : ""}>Deposit XLM the agent may spend</li>
			<li className={state.policy ? "done" : ""}>Authorize the agent with a policy</li>
		</ol>
	)
}
