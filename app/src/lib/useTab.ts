import { useEffect, useState } from "react"

/** The views. "locked" shows only when the server has signed payments. The URL hash is the only state, so a view can be linked to (`/#proof`). */
export const TABS = ["demo", "locked", "guards", "vault", "proof"] as const
export type Tab = (typeof TABS)[number]

const read = (): Tab => TABS.find((t) => `#${t}` === window.location.hash) ?? "demo"

export function useTab(): Tab {
	const [tab, setTab] = useState(read)
	useEffect(() => {
		const onHash = () => {
			setTab(read())
			window.scrollTo(0, 0)
		}
		window.addEventListener("hashchange", onHash)
		return () => window.removeEventListener("hashchange", onHash)
	}, [])
	return tab
}

export const goTo = (tab: Tab) => {
	window.location.hash = tab
}
