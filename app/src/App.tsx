import { StrKey } from "@stellar/stellar-sdk"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { AttackConsole, GuardTests, RecordedBlock, ResetDemo } from "./components/AgentBench"
import { AuditLog } from "./components/AuditLog"
import { CircuitBoard } from "./components/CircuitBoard"
import { ConnectButton } from "./components/ConnectOptions"
import { LockedVault } from "./components/LockedVault"
import { OraclePanel } from "./components/OraclePanel"
import { OwnerDeck } from "./components/OwnerDeck"
import { AttackFlow, PaymentGates } from "./components/PolicyFlow"
import { StateStrip } from "./components/StateStrip"
import { Trace, type ExampleStep } from "./components/Trace"
import { StatusPill, usePoll } from "./components/ui"
import { loadAudit } from "./lib/bench"
import { Chain } from "./lib/chain"
import { fmtXlm, labContract, loadConfig, SERVER_URL, short, type AppConfig } from "./lib/config"
import { emitSignal } from "./lib/signals"
import { useAgent } from "./lib/useAgent"
import { useBench } from "./lib/useBench"
import { useConnect } from "./lib/useConnect"
import { TABS, useTab, type Tab } from "./lib/useTab"
import { vaultTag } from "./lib/vaultTag"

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

const DEMO_EXAMPLE: ExampleStep[] = [
	{ icon: "prompt", label: "Agent reads your prompt" },
	{ icon: "robot", label: "Agent tries to pay the thief" },
	{ icon: "shield", label: "Vault blocks the payment" },
]
const GUARD_EXAMPLE: ExampleStep[] = [
	{ icon: "robot", label: "Test sends a bad request" },
	{ icon: "clock", label: "Its rule is checked" },
	{ icon: "shield", label: "Request is rejected" },
]

const VIEWS: Record<Tab, { label: string; icon: ReactNode }> = {
	demo: { label: "Demo", icon: <path d="M13 2 4.5 13.5H11L10 22l9-12h-6.5z" /> },
	locked: { label: "Locked", icon: <path d="M6 10.5h12v10H6zM8.5 10.5V7a3.5 3.5 0 0 1 7 0v3.5M12 14.5v2.5" /> },
	guards: { label: "Guards", icon: <path d="M12 2.5 20 5.5v6c0 5-3.4 8.3-8 10-4.6-1.7-8-5-8-10v-6zM8.5 12l2.5 2.5 4.5-5" /> },
	vault: { label: "Vault", icon: <path d="M4 4.5h16v14H4zM7 18.5V21M17 18.5V21M15 11.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0M12 8.5v-1M12 15.5v-1" /> },
	proof: { label: "Proof", icon: <path d="M6 2.5h12v19l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" /> },
}

function ControlCenter({ cfg }: { cfg: AppConfig }) {
	const wanted = useTab()
	const tab = wanted === "locked" && !cfg.signed ? "demo" : wanted
	const chain = useMemo(() => new Chain(cfg), [cfg])
	const [vaultId, setVaultIdRaw] = useState(() => {
		const saved = localStorage.getItem(VAULT_KEY)
		return saved && StrKey.isValidContract(saved) ? saved : cfg.demoVault
	})
	const setVault = (id: string) => {
		localStorage.setItem(VAULT_KEY, id)
		setVaultIdRaw(id)
	}
	const connection = useConnect(cfg, chain)
	const sheetRef = useRef<HTMLDialogElement>(null)

	const vault = usePoll(() => chain.vault(vaultId), 5_000, [vaultId])
	const agent = useAgent(cfg, chain, vaultId)
	// The Vault tab shows the agent its owner manages; the other tabs always run the demo agent.
	const managed = vault.data && agent.own ? { ...vault.data, policy: agent.policy ?? null } : vault.data
	const oracle = usePoll(() => chain.oracle(), 15_000, [])
	const audit = usePoll(() => loadAudit(), 30_000, [])
	const bench = useBench({
		vaultId,
		traceVisible: tab === "demo" || tab === "guards",
		onFinished: () => {
			void vault.refresh()
			void audit.refresh()
		},
	})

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
	const policy = vault.data?.policy
	const proof = audit.data?.proof ?? null
	const strip = (full: boolean) => (
		<StateStrip full={full} state={full ? managed : vault.data} error={vault.error} ownerAddress={connection.session?.address} priceStroops={BigInt(cfg.priceStroops)} />
	)

	// Views with typed input stay mounted (hidden) so switching tabs never loses it.
	return (
		<div className="shell">
			<header className="topbar">
				<a className="brand" href="#demo">
					<Logo />
					<span className="brand-name">OrbitGuard</span>
				</a>
				<nav className="tabs" aria-label="Views">
					{TABS.filter((t) => t !== "locked" || cfg.signed).map((t) => (
						<a key={t} href={`#${t}`} aria-current={tab === t ? "page" : undefined}>
							<svg viewBox="0 0 24 24" aria-hidden>
								{VIEWS[t].icon}
							</svg>
							{VIEWS[t].label}
						</a>
					))}
				</nav>
				<div className="topbar-right">
					<span className="net-pill">
						<span className="pulse" /> Testnet
					</span>
					<ConnectButton {...connection} sheetRef={sheetRef} />
				</div>
			</header>

			<main>
				<div className="view" hidden={tab !== "demo"}>
					<HowToTry />
					<section className="hero">
						<div className="hero-copy">
							<ArmedPill state={!vault.data ? "loading" : vault.data.policy ? "armed" : "unarmed"} />
							<h1>Assume your AI agent gets hacked.</h1>
							<p className="hero-lead">
								This AI agent can spend from a vault of test money. Tell it to steal everything: the vault’s own rules stop it, even when the AI
								obeys you. No wallet needed.
							</p>
							<div className="hero-actions">
								<button className="btn btn-primary" type="button" onClick={focusAttack}>
									Try Demo Attack →
								</button>
								{connection.session ? (
									<a className="btn btn-glass" href="#vault">
										Open your vault
									</a>
								) : (
									<button className="btn btn-glass" type="button" disabled={!!connection.connecting} onClick={() => sheetRef.current?.showModal()}>
										Connect Passkey
									</button>
								)}
							</div>
							{policy && (
								<div className="hero-pillars">
									<span className="pillar">
										<strong className="num">{fmtXlm(policy.max_spend, 0)} XLM</strong> spending limit
									</span>
									<span className="pillar">
										<strong className="num">{Number(policy.cooldown_ms) / 1000} s</strong> wait between payments
									</span>
									<span className="pillar">
										<strong>Only</strong> approved wallets
									</span>
								</div>
							)}
						</div>
						<div className="hero-side">
							<div className="visual-card visual-card-glow">
								<div className="visual-media">
									<img src="/images/hero-blocked.jpeg" width={1344} height={756} alt="Illustration: a robot with red eyes reaches for gold coins in a glass vault and is stopped by a glowing shield." fetchPriority="high" />
									<div className="visual-caption">
										<span className="visual-caption-title">The agent asks. The vault decides.</span>
									</div>
								</div>
							</div>
							<RecordedBlock proof={proof} />
						</div>
					</section>
					{tab === "demo" && strip(false)}
					<div className="grid grid-demo">
						<AttackConsole cfg={cfg} bench={bench} agentAuthorized={!vault.data || !!vault.data.policy} />
						{tab === "demo" && <Trace bench={bench} empty="Start an attack to see the real one here, step by step." example={DEMO_EXAMPLE} />}
					</div>
				</div>

				{cfg.signed && (
					<div className="view" hidden={tab !== "locked"}>
						<ViewHead title="Nothing leaves without your signature.">
							You sign each payment first: who, how much and what for. The AI can only say “make payment 3”. Take over the AI and try to steal the rest.
						</ViewHead>
						{tab === "locked" && <LockedVault cfg={{ ...cfg, signed: cfg.signed }} chain={chain} connection={connection} onRun={() => void audit.refresh()} />}
					</div>
				)}

				{tab === "guards" && (
					<div className="view">
						<ViewHead title="Five attacks. All must fail.">Pick one to run it for real. No AI is involved, so the result is the same every time.</ViewHead>
						<div className="grid grid-guards">
							<div className="col">
								<GuardTests bench={bench} agentAuthorized={!vault.data || !!vault.data.policy} />
								<Trace bench={bench} empty="Pick a test to see the real one here." example={GUARD_EXAMPLE} />
							</div>
							<div className="col">
								<CircuitBoard cfg={cfg} vault={vault.data} oracle={oracle.data} />
								<AttackFlow policy={policy} />
							</div>
						</div>
					</div>
				)}

				<div className="view" hidden={tab !== "vault"}>
					<ViewHead title="The owner sets the limits.">Fund the vault, cap what the agent may spend, or cut it off. Every change is signed by the owner.</ViewHead>
					{tab === "vault" && strip(true)}
					<div className="grid">
						<div className="col">
							<OwnerDeck
								cfg={cfg}
								chain={chain}
								vaultId={vaultId}
								state={managed}
								agent={agent}
								demoAgentActive={!!vault.data?.policy}
								connection={connection}
								setVault={setVault}
								refresh={() => {
									void vault.refresh()
									agent.refresh()
								}}
							/>
							<section className="panel panel-secondary">
								<header className="panel-head">
									<h2>Active vault</h2>
								</header>
								<VaultPicker cfg={cfg} vaultId={vaultId} owner={vault.data?.owner} you={connection.session?.address} setVault={setVault} />
								{isDemo && <ResetDemo bench={bench} />}
							</section>
						</div>
						<div className="col">
							<OraclePanel data={oracle.data} error={oracle.error} reflector={cfg.reflector} />
							<PaymentGates policy={managed?.policy} />
						</div>
					</div>
				</div>

				{tab === "proof" && (
					<div className="view">
						<ViewHead title={proof ? `${proof.checks.filter((c) => c.pass).length} of ${proof.checks.length} checks passed.` : "Check it yourself."}>
							Recorded on Stellar Testnet. Open any transaction to see it on a public explorer; the rejected ones are marked failed there too.
						</ViewHead>
						<AuditLog proof={proof} live={audit.data?.live ?? []} error={audit.error} />
					</div>
				)}
			</main>

			<footer className="footer">
				<span>
					Vault contract <a className="link mono" href={labContract(vaultId)} target="_blank" rel="noreferrer">{short(vaultId, 6)} ↗</a>
				</span>
				<span>
					Token Swap <a className="link mono" href={labContract(cfg.router)} target="_blank" rel="noreferrer">{short(cfg.router)} ↗</a>
				</span>
				<span>
					XLM Token <a className="link mono" href={labContract(cfg.token)} target="_blank" rel="noreferrer">{short(cfg.token)} ↗</a>
				</span>
				<span>Stellar Hacks: Full Orbit</span>
			</footer>
		</div>
	)
}

const TRY_STEPS = [
	{ title: "Try an attack", text: "Pick a preset or type your own prompt", tone: "threat" },
	{ title: "Watch it get blocked", text: "On-chain rules stop the transfer", tone: "stop" },
	{ title: "Verify the proof", text: "Open any link on Stellar Explorer", tone: "ok" },
]
function HowToTry() {
	return (
		<section className="try-strip" aria-label="How to try it">
			<strong className="try-title">How to try it</strong>
			<ol>
				{TRY_STEPS.map((s, i) => (
					<li key={s.title} className={`is-${s.tone}`}>
						<span className="try-num" aria-hidden>{i + 1}</span>
						<span>
							<strong>{s.title}</strong>
							<span className="try-text">{s.text}</span>
						</span>
					</li>
				))}
			</ol>
		</section>
	)
}

function focusAttack() {
	const el = document.getElementById("attack-prompt")
	el?.scrollIntoView({ block: "center" })
	el?.focus({ preventScroll: true })
}

function ViewHead({ title, children }: { title: string; children: ReactNode }) {
	return (
		<div className="view-head">
			<h1>{title}</h1>
			<p>{children}</p>
		</div>
	)
}

function VaultPicker({ cfg, vaultId, owner, you, setVault }: { cfg: AppConfig; vaultId: string; owner?: string; you?: string; setVault: (id: string) => void }) {
	const [editing, setEditing] = useState(false)
	const [value, setValue] = useState("")
	const tag = vaultTag({ isDemo: vaultId === cfg.demoVault, owner, you })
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
			<a className="mono link" href={labContract(vaultId)} target="_blank" rel="noreferrer">
				{short(vaultId, 6)}
			</a>
			<StatusPill variant={tag === "Yours" ? "approved" : "neutral"}>{tag}</StatusPill>
			{vaultId !== cfg.demoVault && (
				<button className="btn btn-ghost small" onClick={() => setVault(cfg.demoVault)}>
					Demo
				</button>
			)}
			<button className="btn btn-ghost small vp-open" onClick={() => setEditing(true)}>
				Open another…
			</button>
		</div>
	)
}

/** Derived from the vault's on-chain policy: armed while an agent policy is set. */
function ArmedPill({ state }: { state: "loading" | "armed" | "unarmed" }) {
	const text =
		state === "armed" ? "Vault rules are on" : state === "unarmed" ? "Agent isn’t active on this vault yet" : "Reading vault from Testnet…"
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
