/** The owner's list of approved wallets: the only addresses the vault lets an agent pay. */
import { StrKey } from "@stellar/stellar-sdk"

/** The contract's own maximum (MAX_PAYEES in policy-guard). */
export const MAX_PAYEES = 16

export type Checked = { address: string } | { error: string }

export const SECRET_KEY_ERROR = "That’s a secret key. Never paste it anywhere. Use the public address, which starts with G."

export function checkPayee(raw: string, list: string[], vaultId: string): Checked {
	const address = raw.trim()
	if (StrKey.isValidEd25519SecretSeed(address) || /^S[A-Z2-7]{55}$/.test(address)) return { error: SECRET_KEY_ERROR }
	if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address))
		return { error: "That isn’t a Stellar address. Copy the whole address: it starts with G or C and has 56 characters." }
	if (address === vaultId) return { error: "That’s this vault’s own address. Add the wallet that should receive payments." }
	if (list.includes(address)) return { error: "That wallet is already on the list." }
	if (list.length >= MAX_PAYEES) return { error: `The vault holds at most ${MAX_PAYEES} approved wallets. Remove one first.` }
	return { address }
}

export const samePayees = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
