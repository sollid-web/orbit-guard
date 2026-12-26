import { Address } from "@stellar/stellar-sdk"
import { useState } from "react"
import { usePoll } from "../components/ui"
import { savedAgent, saveAgent } from "./agents"
import { type Chain, type Policy } from "./chain"
import { type AppConfig } from "./config"

export type AgentChoice = {
	/** Address of the agent whose rules the Vault tab shows and changes. */
	id: string
	/** False while the vault's rules are for OrbitGuard's demo agent. */
	own: boolean
	/** This vault's rules for the owner's own agent: undefined while loading, null when it has none. */
	policy: Policy | null | undefined
	pick: (agent: string) => void
	refresh: () => void
}

/** Which agent the owner is managing on this vault, and the rules it has there. */
export function useAgent(cfg: AppConfig, chain: Chain, vaultId: string): AgentChoice {
	const [, rerender] = useState(0)
	const id = savedAgent(vaultId, cfg.agent)
	const own = id !== cfg.agent
	const key = `${vaultId}:${id}`
	const read = async () => {
		const args = [new Address(id).toScVal()]
		return { key, policy: ((await chain.read(vaultId, "get_policy", args)) as Policy | undefined) ?? null }
	}
	const poll = usePoll(own ? read : null, 5_000, [key, own])
	return {
		id,
		own,
		// An answer about the previous agent or vault is not an answer about this one.
		policy: poll.data?.key === key ? poll.data.policy : undefined,
		pick: (agent) => {
			saveAgent(vaultId, agent, cfg.agent)
			rerender((n) => n + 1)
		},
		refresh: () => void poll.refresh(),
	}
}
