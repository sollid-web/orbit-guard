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
