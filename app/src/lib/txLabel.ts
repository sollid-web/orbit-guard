import { type Step } from "./bench"

/** What a run's transaction is called. One that the vault refused moved no money, whatever its key says. */
export function txLabel(key: string, hash: string, steps: Step[]): string {
	if (/Violation$/.test(key) || steps.some((s) => s.txHash === hash && s.status === "blocked")) return "Rejected"
	if (/^pay/.test(key)) return "Payment"
	if (/^swap/.test(key)) return "Swap"
	return { acceptedInCooldown: "Accepted", setPolicy: "Rules set", topUp: "Top-up", withdraw: "Withdrawal" }[key] ?? key
}
