/** Whose vault is open. "Yours" needs a connected account that the ledger says is the owner. */
export function vaultTag({ isDemo, owner, you }: { isDemo: boolean; owner?: string; you?: string }): "Demo" | "Yours" | "View only" {
	if (isDemo) return "Demo"
	return you && you === owner ? "Yours" : "View only"
}
