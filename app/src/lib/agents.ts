/**
 * Which agent a vault's rules are for. The contract keeps rules per agent address, so an owner
 * can give their own agent an allowance. The choice is remembered in this browser only.
 */
import { StrKey } from "@stellar/stellar-sdk"
import { SECRET_KEY_ERROR, type Checked } from "./payees"

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">
const key = (vaultId: string) => `orbitguard.agent.${vaultId}`

export function checkAgent(raw: string, owner: string | undefined): Checked {
	const address = raw.trim()
	if (/^S[A-Z2-7]{55}$/.test(address)) return { error: SECRET_KEY_ERROR }
	if (!StrKey.isValidEd25519PublicKey(address)) return { error: "That isn’t an agent’s address. It starts with G and has 56 characters." }
	// The owner's key can change the rules, so an agent holding it would not be limited by them.
	if (address === owner) return { error: "That’s your own wallet. Give the agent its own address, so it can’t change your rules." }
	return { address }
}

export function savedAgent(vaultId: string, demoAgent: string, store: Store = localStorage): string {
	const saved = store.getItem(key(vaultId))
	return saved && StrKey.isValidEd25519PublicKey(saved) ? saved : demoAgent
}

export function saveAgent(vaultId: string, agent: string, demoAgent: string, store: Store = localStorage) {
	if (agent === demoAgent) store.removeItem(key(vaultId))
	else store.setItem(key(vaultId), agent)
}
