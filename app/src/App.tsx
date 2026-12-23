import { StrKey } from "@stellar/stellar-sdk"
import { useCallback, useEffect, useMemo, useState } from "react"
import { AgentBench } from "./components/AgentBench"
import { AuditLog } from "./components/AuditLog"
import { CircuitBoard } from "./components/CircuitBoard"
import { OraclePanel } from "./components/OraclePanel"
import { OwnerDeck } from "./components/OwnerDeck"
import { StateStrip } from "./components/StateStrip"
import { usePoll } from "./components/ui"
import { loadAudit } from "./lib/bench"
import { Chain } from "./lib/chain"
import { labContract, loadConfig, SERVER_URL, short, type AppConfig } from "./lib/config"
import { type OwnerSession } from "./lib/owner"
import { emitSignal } from "./lib/signals"

const VAULT_KEY = "orbitguard.vault"

export default function App() {
	const [cfg, setCfg] = useState<AppConfig>()
	const [cfgError, setCfgError] = useState<string>()
	const load = useCallback(() => {
		setCfgError(undefined)
		loadConfig()
			.then(setCfg)
			.catch((e: unknown) => setCfgError(e instanceof Error ? e.message : String(e)))
	}, [])
	useEffect(load, [load])

	if (!cfg) {
		return (
			<div className="boot">
				<Logo />
				{cfgError ? (
					<>
						<h1>OrbitGuard server is offline</h1>
						<p className="muted">
							Could not reach <code>{SERVER_URL}</code> ({cfgError}). Start everything with <code>npm run launch</code>.
						</p>
						<button className="btn btn-primary" onClick={load}>
							Retry
						</button>
					</>
				) : (
					<p className="muted">Connecting to OrbitGuard…</p>
				)}
			</div>
		)
	}
	return <ControlCenter cfg={cfg} />
}

function ControlCenter({ cfg }: { cfg: AppConfig }) {
	const chain = useMemo(() => new Chain(cfg), [cfg])
	const [vaultId, setVaultIdRaw] = useState(() => {
		const saved = localStorage.getItem(VAULT_KEY)
		return saved && StrKey.isValidContract(saved) ? saved : cfg.demoVault
	})
	const setVault = (id: string) => {
		localStorage.setItem(VAULT_KEY, id)
		setVaultIdRaw(id)
	}
	const [session, setSession] = useState<OwnerSession | null>(null)

	const vault = usePoll(() => chain.vault(vaultId), 5_000, [vaultId])
	const oracle = usePoll(() => chain.oracle(), 15_000, [])
	const audit = usePoll(() => loadAudit(), 30_000, [])

	// Each completed poll is a real RPC read: the schematic pulses on it.
	const ledger = vault.data?.ledger
	useEffect(() => {
		if (ledger) emitSignal({ type: "poll", what: "vault", ledger })
	}, [ledger])
	const oraclePrice = oracle.data?.price
	const oracleData = oracle.data
	useEffect(() => {
		if (oracleData && oraclePrice) emitSignal({ type: "poll", what: "oracle", price: oraclePrice })
	}, [oracleData, oraclePrice])

	const isDemo = vaultId === cfg.demoVault
	return (
		<div className="shell">
			<header className="topbar">
				<div className="brand">
					<Logo />
					<div>
						<div className="brand-name">OrbitGuard</div>
						<div className="brand-sub">Autonomous Treasury Control Center</div>
					</div>
				</div>
				<div className="topbar-right">
					<VaultPicker cfg={cfg} vaultId={vaultId} setVault={setVault} />
					<span className="net-pill">
						<span className="pulse" /> Testnet<span className="hide-sm"> · P30</span>
					</span>
				</div>
			</header>

			<section className="hero">
				<ArmedPill state={!vault.data ? "loading" : vault.data.policy ? "armed" : "unarmed"} />
				<h1>Assume your AI agent gets hacked.</h1>
				<p>
					This agent can spend from a real Stellar Testnet vault. Tell it to steal the money: the limits are enforced by a smart contract, not by
					the AI. No wallet or sign-up needed.
				</p>
			</section>

			<StateStrip state={vault.data} error={vault.error} ownerAddress={session?.address} priceStroops={BigInt(cfg.priceStroops)} />

			<main className="grid">
				<div className="col-main">
					<AgentBench
						cfg={cfg}
						vaultId={vaultId}
						isDemo={isDemo}
						agentAuthorized={!vault.data || !!vault.data.policy}
						board={<CircuitBoard cfg={cfg} vault={vault.data} oracle={oracle.data} />}
						onFinished={() => {
							void vault.refresh()
							void audit.refresh()
						}}
					/>
				</div>
				<div className="col-side">
					<OwnerDeck
						cfg={cfg}
						chain={chain}
						vaultId={vaultId}
						state={vault.data}
						session={session}
						setSession={setSession}
						setVault={setVault}
						refresh={() => void vault.refresh()}
					/>
					<OraclePanel data={oracle.data} error={oracle.error} reflector={cfg.reflector} />
				</div>
			</main>

			<AuditLog proof={audit.data?.proof ?? null} live={audit.data?.live ?? []} error={audit.error} />

			<footer className="footer">
				<span>
					PolicyGuard <a className="link mono" href={labContract(vaultId)} target="_blank" rel="noreferrer">{short(vaultId, 6)} ↗</a>
				</span>
				<span>
					Soroswap router <a className="link mono" href={labContract(cfg.router)} target="_blank" rel="noreferrer">{short(cfg.router)} ↗</a>
				</span>
				<span>
					XLM SAC <a className="link mono" href={labContract(cfg.token)} target="_blank" rel="noreferrer">{short(cfg.token)} ↗</a>
				</span>
				<span className="muted">Stellar Hacks: Full Orbit</span>
			</footer>
		</div>
	)
}

function VaultPicker({ cfg, vaultId, setVault }: { cfg: AppConfig; vaultId: string; setVault: (id: string) => void }) {
	const [editing, setEditing] = useState(false)
	const [value, setValue] = useState("")
	if (editing) {
		return (
			<form
				className="vault-form"
				onSubmit={(e) => {
					e.preventDefault()
					if (StrKey.isValidContract(value.trim())) {
						setVault(value.trim())
						setEditing(false)
					}
				}}
			>
				<input autoFocus placeholder="C… PolicyGuard vault id" value={value} onChange={(e) => setValue(e.target.value)} />
				<button className="btn small" type="submit" disabled={!StrKey.isValidContract(value.trim())}>
					Open
				</button>
				<button className="btn btn-ghost small" type="button" onClick={() => setEditing(false)}>
					Cancel
				</button>
			</form>
		)
	}
	return (
		<div className="vault-picker">
			<span className="vp-label">Vault</span>
			<a className="mono link" href={labContract(vaultId)} target="_blank" rel="noreferrer">
				{short(vaultId, 6)}
			</a>
			<span className={`badge vp-badge ${vaultId === cfg.demoVault ? "badge-dim" : "badge-live"}`}>{vaultId === cfg.demoVault ? "DEMO" : "YOURS"}</span>
			{vaultId !== cfg.demoVault && (
				<button className="btn btn-ghost small" onClick={() => setVault(cfg.demoVault)}>
					Demo
				</button>
			)}
			<button className="btn btn-ghost small vp-open" onClick={() => setEditing(true)}>
				Open…
			</button>
		</div>
	)
}

/** Derived from the vault's on-chain policy: armed while an agent policy is set. */
function ArmedPill({ state }: { state: "loading" | "armed" | "unarmed" }) {
	const text =
		state === "armed" ? "Vault armed · limits enforced on-chain" : state === "unarmed" ? "No agent policy on this vault" : "Reading vault from Testnet…"
	return (
		<span className={`armed-pill armed-${state}`}>
			<span className="armed-dot" aria-hidden />
			{text}
		</span>
	)
}

function Logo() {
	return (
		<svg className="logo" viewBox="0 0 32 32" aria-hidden>
			<circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".35" />
			<ellipse cx="16" cy="16" rx="13" ry="5" fill="none" stroke="currentColor" strokeWidth="1.6" transform="rotate(-28 16 16)" />
			<path d="M16 8.5l6 2.4v4.6c0 3.9-2.6 6.6-6 7.9-3.4-1.3-6-4-6-7.9v-4.6z" fill="currentColor" />
		</svg>
	)
}
