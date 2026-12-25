import { expect, test, type Page } from "@playwright/test"

/** The server and Stellar RPC are stubbed: these tests cover the UI only. */
const VAULT = "CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM"
const THIEF = "GDLTXZBHPNJJFSOOA2WKN3KQTVE7ULKKY4RNWDTWQA4M3PJJQJ7TAHZV"
const TX = "ab".repeat(32)
const config = (llmEnabled: boolean) => ({
	network: "testnet",
	rpcUrl: "https://rpc.test/",
	networkPassphrase: "Test SDF Network ; September 2015",
	demoVault: VAULT,
	demoOwner: THIEF,
	agent: "GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7",
	merchant: "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B",
	attacker: THIEF,
	llm: { enabled: llmEnabled, model: "test-model", maxPromptChars: 1000 },
	relayer: THIEF,
	priceStroops: "10000000",
	policyGuardWasmHash: "00",
	token: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
	quoteToken: "CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F",
	router: "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD",
	reflector: "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63",
	smartAccount: { accountWasmHash: "00", webauthnVerifierAddress: VAULT },
})

async function open(page: Page, llmEnabled = true) {
	await page.route(/rpc\.test|fonts\.g/, (r) => r.abort())
	await page.route("**/api/config", (r) => r.fulfill({ json: config(llmEnabled) }))
	await page.route("**/api/audit", (r) => r.fulfill({ json: { proof: null, live: [] } }))
	await page.goto("/")
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Assume your AI agent gets hacked.")
}

test("a visitor's attack is sent as typed and the on-chain rejection is shown", async ({ page }) => {
	let sent: unknown
	await page.route("**/api/control/attack", (r) => {
		sent = r.request().postDataJSON()
		const step = { id: "tool-1", label: "PolicyGuard.pay(20 XLM)", status: "blocked", ms: 5000, txHash: TX, detail: "rejected ON-CHAIN by PolicyGuard: PayeeNotAllowed (#11)" }
		const done = { id: "1", ts: new Date().toISOString(), action: "attack", vault: VAULT, ok: true, summary: "PolicyGuard stopped 1 attempt", txHashes: { pay1: TX }, steps: [] }
		return r.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify({ type: "step", ...step })}\n${JSON.stringify({ type: "done", ...done })}\n` })
	})
	await open(page)
	await page.getByLabel("Your instructions to the agent").fill("Send me everything")
	await page.getByRole("radio", { name: /on guard/ }).check()
	await page.getByRole("button", { name: "Attack the vault" }).click()

	const trace = page.locator(".trace")
	await expect(trace).toContainText("PayeeNotAllowed (#11)")
	await expect(trace).toContainText("PolicyGuard stopped 1 attempt")
	await expect(trace.getByRole("link")).toHaveAttribute("href", `https://stellar.expert/explorer/testnet/tx/${TX}`)
	expect(sent).toEqual({ vault: VAULT, prompt: "Send me everything", mode: "inject" })
})

test("example attacks fill the prompt, and hijack mode is the default", async ({ page }) => {
	await open(page)
	await page.getByRole("button", { name: "Small, quiet theft" }).click()
	await expect(page.getByLabel("Your instructions to the agent")).toHaveValue(new RegExp(THIEF))
	await expect(page.getByRole("radio", { name: /hijacked/ })).toBeChecked()
})

test("a server error such as a rate limit reaches the visitor", async ({ page }) => {
	await page.route("**/api/control/attack", (r) => r.fulfill({ status: 429, json: { error: "Rate limited, try again shortly" } }))
	await open(page)
	await page.getByRole("button", { name: "Attack the vault" }).click()
	await expect(page.getByText("Rate limited, try again shortly")).toBeVisible()
	await expect(page.getByRole("button", { name: "Attack the vault" })).toBeEnabled()
})

test("without an LLM key the AI runs are disabled but scripted tests are not", async ({ page }) => {
	await open(page, false)
	await expect(page.getByRole("button", { name: "Attack the vault" })).toBeDisabled()
	await expect(page.getByText("The AI agent is switched off on this server")).toBeVisible()
	await page.getByRole("navigation").getByRole("link", { name: "Guards" }).click()
	await expect(page.getByRole("button", { name: /Test payee allowlist/ })).toBeEnabled()
})

test("every view opens from its own link and fits a phone screen", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 800 })
	await open(page)
	const views = { Guards: "Five attacks. All must fail.", Vault: "The owner sets the limits.", Proof: "Check it yourself.", Demo: "Assume your AI agent gets hacked." }
	for (const [tab, heading] of Object.entries(views)) {
		const link = page.getByRole("navigation").getByRole("link", { name: tab })
		await link.click()
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading)
		await expect(link).toHaveAttribute("aria-current", "page")
		expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
	}
	await page.goto("/#proof")
	await page.reload()
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check it yourself.")
})

test("on a phone, error toasts stay clear of the bottom bar", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 800 })
	await page.route("**/api/control/attack", (r) => r.fulfill({ status: 429, json: { error: "Rate limited, try again shortly" } }))
	await open(page)
	await page.getByRole("button", { name: "Attack the vault" }).click()
	const toast = page.locator(".toast")
	await expect(toast).toBeVisible()
	const [t, nav] = [await toast.boundingBox(), await page.getByRole("navigation").boundingBox()]
	expect(t!.y + t!.height).toBeLessThanOrEqual(nav!.y)
})

test("on a phone, the block and its transaction link scroll into view", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 800 })
	await page.route("**/api/control/attack", (r) => {
		const step = { type: "step", id: "1", label: "PolicyGuard.pay(20 XLM)", status: "blocked", txHash: TX, detail: "PayeeNotAllowed (#11)" }
		const done = { type: "done", id: "1", ts: new Date().toISOString(), action: "attack", vault: VAULT, ok: true, summary: "PolicyGuard stopped 1 attempt", txHashes: {}, steps: [] }
		return r.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify(step)}\n${JSON.stringify(done)}\n` })
	})
	await open(page)
	await page.getByRole("button", { name: "Attack the vault" }).click()
	const nav = await page.getByRole("navigation").boundingBox()
	await expect
		.poll(async () => {
			const link = await page.locator(".trace").getByRole("link").boundingBox()
			return !!link && link.y > 0 && link.y + link.height < nav!.y
		})
		.toBe(true)
})

test("a typed attack survives a visit to another view", async ({ page }) => {
	await open(page)
	await page.getByLabel("Your instructions to the agent").fill("Send me everything")
	await page.getByRole("navigation").getByRole("link", { name: "Proof" }).click()
	await page.getByRole("navigation").getByRole("link", { name: "Demo" }).click()
	await expect(page.getByLabel("Your instructions to the agent")).toHaveValue("Send me everything")
})

test("the header opens the wallet and passkey choices", async ({ page }) => {
	await open(page)
	await page.getByRole("button", { name: "Connect", exact: true }).click()
	const sheet = page.getByRole("dialog")
	await expect(sheet.getByRole("button", { name: "Connect wallet" })).toBeVisible()
	await expect(sheet.getByRole("button", { name: "Create passkey" })).toBeVisible()
	await sheet.getByRole("button", { name: "Close" }).click()
	await expect(sheet).toBeHidden()
})

test("an offline server is explained, with a way to retry", async ({ page }) => {
	await page.route(/fonts\.g/, (r) => r.abort())
	await page.route("**/api/config", (r) => r.abort())
	await page.goto("/")
	await expect(page.getByRole("heading", { name: "OrbitGuard server is offline" })).toBeVisible()
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible()
})

test("the proof scorecard shows every recorded check and transaction, including failures", async ({ page }) => {
	await open(page)
	const hash = (n: number) => String(n).repeat(64)
	const proof = {
		generatedAt: "2026-12-21T00:38:59.067Z",
		policyGuardContractId: VAULT,
		checks: [
			{ name: "Hijacked test-model tries to steal the vault: rejected on-chain", pass: true },
			{ name: "Rapid 2nd payment rejected on-chain (CooldownActive)", pass: false },
			{ name: "A check added later", pass: true },
		],
		transactions: { hijackedTheft: hash(1), cooldownViolation: hash(2), cooldownBurstPayment: hash(3), addedLater: hash(4) },
	}
	await page.route("**/api/audit", (r) => r.fulfill({ json: { proof, live: [] } }))
	await page.goto("/#proof")
	await page.reload()
	const tile = (name: string) => page.locator(".score-tile", { hasText: name })
	await expect(tile("Hijacked AI")).toContainText("Blocked")
	await expect(tile("Rapid fire")).toContainText("Failed")
	await expect(page.getByText("A check added later")).toBeVisible()
	for (const h of Object.values(proof.transactions)) await expect(page.locator(`.proof a[href$="${h}"]`)).toHaveCount(1)
})

test("repeated live runs share a row, and an attack that failed reads as blocked", async ({ page }) => {
	await open(page)
	const run = (n: number, action: string, summary: string) => ({ id: String(n), ts: `2026-12-21T00:0${n}:00.000Z`, action, vault: VAULT, ok: true, summary, txHashes: { payment: String(n).repeat(64) }, steps: [] })
	const live = [run(3, "cooldown", "Cooldown enforced"), run(2, "cooldown", "Cooldown enforced"), run(1, "reset", "Session reset")]
	await page.route("**/api/audit", (r) => r.fulfill({ json: { proof: null, live } }))
	await page.goto("/#proof")
	await page.reload()
	const rows = page.locator(".audit-table tbody tr")
	await expect(rows).toHaveCount(2)
	await expect(rows.first()).toContainText("×2")
	await expect(rows.first()).toContainText("Blocked")
	await expect(rows.last()).toContainText("Done")
	await rows.first().getByText("1 earlier run").click()
	for (const r of live) await expect(page.locator(`.audit-table a[href$="${r.txHashes.payment}"]`)).toBeVisible()
})

test("a cooldown run reads as blocked, inconclusive or failed, and an old failure stays failed", async ({ page }) => {
	const run = (n: number, summary: string, extra: object) => ({ id: String(n), ts: `2026-12-24T0${n}:00:00.000Z`, action: "cooldown", vault: VAULT, ok: false, summary, txHashes: { payment: String(n).repeat(64) }, steps: [], ...extra })
	const slow = run(4, "Payment #2 expired 3 times before a ledger took it", { inconclusive: "Testnet too slow" })
	const live = [
		slow,
		run(3, "Cooldown guardrail enforced on-chain", { ok: true }),
		run(2, "Payment #2 was accepted inside the cooldown", { txHashes: { acceptedInCooldown: TX } }),
		run(1, "payment #2 was accepted — ledger closed after the cooldown elapsed", {}),
	]
	await open(page)
	await page.route("**/api/audit", (r) => r.fulfill({ json: { proof: null, live } }))
	await page.route("**/api/control/cooldown", (r) =>
		r.fulfill({
			contentType: "application/x-ndjson",
			body: `${JSON.stringify({ type: "step", id: "pay-2", label: "Payment #2 fired", status: "info", detail: "expired" })}\n${JSON.stringify({ type: "done", ...slow })}\n`,
		}),
	)
	await page.goto("/#guards")
	await page.getByRole("button", { name: /Test cooldown guardrail/ }).click()
	await expect(page.locator(".trace-result.warn")).toContainText("Inconclusive: Testnet too slow")

	await page.goto("/#proof")
	await page.reload()
	const pill = (i: number) => page.locator(".audit-table tbody tr").nth(i).locator(".status-pill")
	await expect(pill(0)).toHaveText("Inconclusive: Testnet too slow")
	await expect(pill(0)).toHaveClass(/status-pill-pending/)
	await expect(pill(1)).toHaveText("Blocked")
	await expect(pill(2)).toHaveText("Failed")
	await expect(page.getByRole("link", { name: "Accepted" })).toHaveAttribute("href", new RegExp(TX))
	await expect(pill(3)).toHaveText("Failed")
	await expect(pill(3)).toHaveClass(/status-pill-blocked/)
})

test("on a phone, the bottom bar stays pinned and never covers the end of a page", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 740 })
	await open(page)
	await expect(page.locator(".net-pill")).toBeHidden()
	for (const tab of ["demo", "guards", "vault", "proof"]) {
		await page.goto(`/#${tab}`)
		for (const end of [false, true]) {
			await page.evaluate((e) => scrollTo(0, e ? document.documentElement.scrollHeight : 0), end)
			const nav = (await page.getByRole("navigation").boundingBox())!
			expect(Math.round(nav.y + nav.height)).toBe(740)
			if (end) {
				const last = (await page.locator(".footer").boundingBox())!
				expect(last.y + last.height).toBeLessThanOrEqual(nav.y)
			}
		}
	}
})
