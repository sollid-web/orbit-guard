import { type RefObject } from "react"
import { short } from "../lib/config"
import  { type Connection, type ConnectKind } from "../lib/useConnect"
import { goTo } from "../lib/useTab"
import { Spinner, StatusPill } from "./ui"

/** The two ways to become an owner. Used by the header sheet and the owner deck. */
export function ConnectOptions({ connecting, onPick }: { connecting: ConnectKind | null; onPick: (kind: ConnectKind) => void }) {
	return (
		<div className="connect-grid">
			<div className="connect-card">
				<div className="connect-card-head">
					<h3>Browser wallet</h3>
					{connecting === "wallet" && <StatusPill variant="pending">Pending</StatusPill>}
				</div>
				<p className="muted">Freighter, xBull, Albedo, Lobstr and others. You pay your own fees.</p>
				<button className="btn btn-primary" type="button" disabled={!!connecting} onClick={() => onPick("wallet")}>
					{connecting === "wallet" ? <><Spinner /> Connecting…</> : "Connect wallet"}
				</button>
			</div>
			<div className="connect-card">
				<div className="connect-card-head">
					<h3>Passkey smart account</h3>
					{connecting?.startsWith("passkey") && <StatusPill variant="pending">Pending</StatusPill>}
				</div>
				<p className="muted">No seed phrase. Your fingerprint or face signs, and OrbitGuard pays the network fees.</p>
				<div className="row">
					<button className="btn btn-primary" type="button" disabled={!!connecting} onClick={() => onPick("passkey-new")}>
						{connecting === "passkey-new" ? <><Spinner /> Creating…</> : "Create passkey"}
					</button>
					<button className="btn" type="button" disabled={!!connecting} onClick={() => onPick("passkey-in")}>
						{connecting === "passkey-in" ? <><Spinner /> Signing in…</> : "Sign in"}
					</button>
				</div>
			</div>
		</div>
	)
}

/** Header button: opens the sheet, or leads to the owner deck once connected. The hero opens the same sheet. */
export function ConnectButton({ session, connecting, connect, sheetRef }: Connection & { sheetRef: RefObject<HTMLDialogElement | null> }) {
	if (session) {
		return (
			<a className="btn small connect-btn mono" href="#vault" title={session.address}>
				{short(session.address)}
			</a>
		)
	}
	return (
		<>
			<button className="btn small connect-btn" type="button" disabled={!!connecting} onClick={() => sheetRef.current?.showModal()}>
				{connecting ? <><Spinner /> Connecting…</> : "Connect"}
			</button>
			<dialog
				ref={sheetRef}
				className="sheet"
				aria-labelledby="sheet-title"
				onClick={(e) => {
					if (e.target === e.currentTarget) e.currentTarget.close()
				}}
			>
				<div className="sheet-body">
					<div className="sheet-head">
						<h2 id="sheet-title">Own a vault</h2>
						<button className="btn btn-ghost small" type="button" onClick={() => sheetRef.current?.close()}>
							Close
						</button>
					</div>
					<p className="muted">Optional. The demo needs no wallet; connect only to run your own vault.</p>
					<ConnectOptions
						connecting={connecting}
						onPick={(kind) => {
							// Close first: a modal dialog would sit on top of the wallet picker and the toasts.
							sheetRef.current?.close()
							void connect(kind).then((ok) => ok && goTo("vault"))
						}}
					/>
				</div>
			</dialog>
		</>
	)
}
