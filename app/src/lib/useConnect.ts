import { useEffect, useState } from "react"
import { useToast } from "../components/ui"
import { explainError, type Chain } from "./chain"
import { type AppConfig } from "./config"
import  { type OwnerSession } from "./owner"

export type ConnectKind = "wallet" | "passkey-new" | "passkey-in"
const TITLES: Record<ConnectKind, string> = {
	wallet: "Wallet connected",
	"passkey-new": "Passkey smart account deployed",
	"passkey-in": "Signed in with passkey",
}
// Wallet + passkey kits are heavy: load them on demand.
const owner = () => import("./owner")

/** Owner session, shared by the header sheet and the owner deck. */
export function useConnect(cfg: AppConfig, chain: Chain) {
	const toast = useToast()
	const [session, setSession] = useState<OwnerSession | null>(null)
	const [connecting, setConnecting] = useState<ConnectKind | null>(null)

	// Silent passkey restore on load.
	useEffect(() => {
		owner()
			.then((m) => m.signInPasskey(cfg, false))
			.then((s) => s && setSession((current) => current ?? s))
			.catch(() => {})
	}, [cfg])

	/** Resolves to true once a session is open. Failures are shown as a toast. */
	async function connect(kind: ConnectKind): Promise<boolean> {
		setConnecting(kind)
		try {
			const m = await owner()
			const s = kind === "wallet" ? await m.connectWallet(cfg, chain) : kind === "passkey-new" ? await m.createPasskey(cfg) : await m.signInPasskey(cfg, true)
			if (!s) throw new Error("No smart account found for that passkey")
			setSession(s)
			toast({ kind: "ok", title: TITLES[kind] })
			return true
		} catch (e) {
			toast({ kind: "error", title: "Could not connect", detail: explainError(e) })
			return false
		} finally {
			setConnecting(null)
		}
	}
	function disconnect() {
		void session?.disconnect()
		setSession(null)
	}
	return { session, connecting, connect, disconnect }
}
export type Connection = ReturnType<typeof useConnect>
