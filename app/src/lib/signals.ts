/**
 * In-page event channel for the circuit board. Only real events are sent:
 * trace steps streamed from the server and completed RPC polls.
 */
import { type Step } from "./bench"

export type Signal = { type: "step"; step: Step } | { type: "poll"; what: "vault"; ledger: number } | { type: "poll"; what: "oracle"; price: number }

const listeners = new Set<(s: Signal) => void>()

export function emitSignal(s: Signal) {
	for (const l of listeners) l(s)
}

export function onSignal(l: (s: Signal) => void) {
	listeners.add(l)
	return () => {
		listeners.delete(l)
	}
}
