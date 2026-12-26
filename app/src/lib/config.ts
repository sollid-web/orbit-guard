/** Runtime deployment config, served by /server so there is one source of truth. */
export const SERVER_URL: string =
	(import.meta.env.PUBLIC_SERVER_URL as string | undefined) ??
	// In production the server also serves this app, so the API is same-origin.
	(import.meta.env.DEV ? "http://localhost:4021" : window.location.origin)

export type AppConfig = {
	network: "testnet"
	rpcUrl: string
	networkPassphrase: string
	demoVault: string
	demoOwner: string
	agent: string
	merchant: string
	/** Stand-in thief wallet used by the attack presets. */
	attacker: string
	llm: { enabled: boolean; provider?: string | null; model: string; name?: string; maxPromptChars: number }
	relayer: string
	priceStroops: string
	policyGuardWasmHash: string
	/** Owner-signed payments. Missing or null when the server has none. */
	signed?: { wasmHash: string; demoVault: string | null } | null
	token: string
	quoteToken: string
	router: string
	reflector: string
	smartAccount: { accountWasmHash: string; webauthnVerifierAddress: string }
}

export async function loadConfig(): Promise<AppConfig> {
	const res = await fetch(`${SERVER_URL}/api/config`)
	if (!res.ok) throw new Error(`server answered ${res.status}`)
	return (await res.json()) as AppConfig
}

export const explorerTx = (h: string) =>
	`https://stellar.expert/explorer/testnet/tx/${h}`
export const explorerAccount = (a: string) =>
	a.startsWith("C")
		? `https://stellar.expert/explorer/testnet/contract/${a}`
		: `https://stellar.expert/explorer/testnet/account/${a}`
export const labContract = (id: string) =>
	`https://lab.stellar.org/r/testnet/contract/${id}`
export const short = (s: string, n = 4) =>
	s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s
export const fmtXlm = (stroops: bigint | number | undefined, digits = 2) =>
	stroops === undefined
		? "—"
		: (Number(stroops) / 1e7).toLocaleString("en-US", {
				minimumFractionDigits: digits,
				maximumFractionDigits: Math.max(digits, 2),
			})
