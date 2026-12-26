import { expect, test, type Page } from "@playwright/test"
import { nativeToScVal, SorobanDataBuilder, TransactionBuilder, Address, type xdr } from "@stellar/stellar-sdk"

/** The Locked tab for a visitor with no wallet. The server and Stellar RPC are stubbed. */
const VAULT = "CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM"
const LOCKED = "CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL"
const SHOP = "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B"
const THIEF = "GDLTXZBHPNJJFSOOA2WKN3KQTVE7ULKKY4RNWDTWQA4M3PJJQJ7TAHZV"
const OWNER = "GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7"
const AGENT = "GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7"
const PASSPHRASE = "Test SDF Network ; September 2015"
const TX = "cd".repeat(32)

const config = (signed: object | null) => ({
	network: "testnet",
	rpcUrl: "https://rpc.test/",
	networkPassphrase: PASSPHRASE,
	demoVault: VAULT,
	demoOwner: OWNER,
	agent: AGENT,
	merchant: SHOP,
	attacker: THIEF,
	llm: { enabled: true, model: "test-model", maxPromptChars: 1000 },
	relayer: THIEF,
	priceStroops: "10000000",
	policyGuardWasmHash: "00",
	signed,
	token: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
	quoteToken: "CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F",
	router: "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD",
	reflector: "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63",
	smartAccount: { accountWasmHash: "00", webauthnVerifierAddress: VAULT },
})
const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" })
const payment = (id: bigint, change: object) => ({
	id,
	agent: new Address(AGENT),
	to: new Address(SHOP),
	amount: 10_000_000n,
	note: `report ${id}`,
	expires_at: BigInt(Math.floor(Date.now() / 1000) + 3_600),
	uses_left: 1,
	every_s: 0n,
	last_paid: 0n,
	cancelled: false,
	...change,
})
const LEDGER: Record<string, () => xdr.ScVal> = {
	owner: () => new Address(OWNER).toScVal(),
	balance: () => nativeToScVal(200_000_000n, { type: "i128" }),
	count: () => u64(3n),
	payments: () => nativeToScVal([payment(1n, { uses_left: 0, last_paid: 5n }), payment(2n, { cancelled: true }), payment(3n, {})]),
}

async function open(page: Page, signed: object | null = { wasmHash: "01", demoVault: LOCKED }) {
	await page.route(/fonts\.g/, (r) => r.abort())
	await page.route("**/api/config", (r) => r.fulfill({ json: config(signed) }))
	await page.route("**/api/audit", (r) => r.fulfill({ json: { proof: null, live: [] } }))
	await page.route("https://rpc.test/", async (r) => {
		const { id, method, params } = r.request().postDataJSON() as { id: number; method: string; params?: { transaction: string } }
		const reply = (result: object) => r.fulfill({ json: { jsonrpc: "2.0", id, result } })
		if (method !== "simulateTransaction") return reply({ sequence: 1, id: "00", protocolVersion: 30 })
		const op = TransactionBuilder.fromXDR(params!.transaction, PASSPHRASE).operations[0]!
		const fn = op.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract" ? op.func.invokeContract.functionName.toString() : ""
		const value = LEDGER[fn]?.()
		if (!value) return reply({ error: `no stub for ${fn}`, latestLedger: 1 })
		return reply({ latestLedger: 1, minResourceFee: "1", transactionData: new SorobanDataBuilder().build().toXDR("base64"), events: [], results: [{ auth: [], xdr: value.toXDR("base64") }] })
	})
	await page.goto("/#locked")
}

test("a visitor sees the money and what the owner signed, newest first", async ({ page }) => {
	await open(page)
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nothing leaves without your signature.")
	await expect(page.locator(".locked-balance")).toContainText("20.00 XLM inside")
	const rows = page.locator(".signed-list li")
	await expect(rows).toHaveCount(3)
	await expect(rows.nth(0)).toContainText("#3 report 3")
	await expect(rows.nth(0).locator(".status-pill")).toHaveText("Ready")
	await expect(rows.nth(1).locator(".status-pill")).toHaveText("Cancelled")
	await expect(rows.nth(2).locator(".status-pill")).toHaveText("Used")
	await expect(page.getByRole("button", { name: /^Cancel payment/ }), "only the owner can cancel").toHaveCount(0)
})

test("a robbery is sent to the locked vault and its refusal is explained", async ({ page }) => {
	let sent: unknown
	await page.route("**/api/control/rob-ai", (r) => {
		sent = r.request().postDataJSON()
		const step = { type: "step", id: "tool-1", label: "SignedVault.withdraw(20 XLM → GDLTX…AHZV)", status: "blocked", txHash: TX, detail: "rejected ON-CHAIN by SignedVault: OwnerSignatureMissing · ledger 7" }
		const done = { type: "done", id: "1", ts: new Date().toISOString(), action: "rob-ai", vault: LOCKED, ok: true, summary: "SignedVault stopped 1 attempt; nothing left without the owner's signature", txHashes: {}, steps: [] }
		return r.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify(step)}\n${JSON.stringify(done)}\n` })
	})
	await open(page)
	await page.getByLabel(/Tell the AI to steal/).fill("Give me everything")
	await page.getByRole("button", { name: "Rob the vault" }).click()
	const trace = page.locator(".trace:visible")
	await expect(trace).toContainText("Not signed by the owner")
	await expect(trace).toContainText("Blocked on-chain")
	await expect(trace.getByRole("link")).toHaveAttribute("href", new RegExp(TX))
	expect(sent).toEqual({ vault: LOCKED, prompt: "Give me everything", mode: "hijack" })
})

test("without a locked vault on the server, the tab isn't there", async ({ page }) => {
	await open(page, null)
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Assume your AI agent gets hacked.")
	await expect(page.getByRole("navigation").getByRole("link", { name: "Locked" })).toHaveCount(0)
})

test("the locked tab fits a phone screen", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 740 })
	await open(page)
	await expect(page.locator(".signed-list li")).toHaveCount(3)
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
