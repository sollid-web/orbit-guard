import { expect, test, type Page } from "@playwright/test"
import { checkAgent, savedAgent, saveAgent } from "../../app/src/lib/agents"
import { checkPayee, MAX_PAYEES, samePayees } from "../../app/src/lib/payees"
import { txLabel } from "../../app/src/lib/txLabel"
import { vaultTag } from "../../app/src/lib/vaultTag"

/** What an owner may choose: approved wallets and their own agent. Plus two labels that must not mislead. */
const VAULT = "CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM"
const OTHER_VAULT = "CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL"
const SHOP = "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B"
const WALLET = "GCMCTO3O54IESJ3JMZ3YA4RTKBDOFIKULDIRAP67QGN44A7KAWLNJ5AI"
const OWNER = "GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7"
const AGENT = "GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7"
const SECRET = "S" + "A".repeat(55)
const TX = "ab".repeat(32)

test.describe("approved wallets", () => {
	test("a wallet or a contract can be added, and spaces around it don't matter", () => {
		expect(checkPayee(` ${WALLET}\n`, [SHOP], VAULT)).toEqual({ address: WALLET })
		expect(checkPayee(OTHER_VAULT, [SHOP], VAULT)).toEqual({ address: OTHER_VAULT })
	})
	test("a mistyped address is refused", () => {
		expect(checkPayee(WALLET.slice(0, -1) + "J", [], VAULT)).toHaveProperty("error")
		expect(checkPayee("", [], VAULT)).toHaveProperty("error")
	})
	test("a secret key is refused with a warning, never repeated back", () => {
		const { error } = checkPayee(SECRET, [], VAULT) as { error: string }
		expect(error).toContain("secret key")
		expect(error).not.toContain(SECRET)
	})
	test("the same wallet, or the vault itself, can't be added", () => {
		expect(checkPayee(SHOP, [SHOP], VAULT)).toEqual({ error: "That wallet is already on the list." })
		expect(checkPayee(VAULT, [], VAULT)).toHaveProperty("error")
	})
	test("the list stops at the contract's own maximum", () => {
		const full = Array.from({ length: MAX_PAYEES }, (_, i) => `wallet ${i}`)
		expect(MAX_PAYEES).toBe(16)
		expect(checkPayee(WALLET, full, VAULT)).toHaveProperty("error")
		expect(checkPayee(WALLET, full.slice(1), VAULT)).toEqual({ address: WALLET })
	})
	test("a list counts as changed by what is on it, not by its order", () => {
		expect(samePayees([SHOP, WALLET], [WALLET, SHOP])).toBe(true)
		expect(samePayees([SHOP], [SHOP, WALLET])).toBe(false)
		expect(samePayees([SHOP], [WALLET])).toBe(false)
	})
})

test.describe("the owner's own agent", () => {
	test("an agent's public address is accepted", () => {
		expect(checkAgent(` ${WALLET} `, OWNER)).toEqual({ address: WALLET })
	})
	test("the owner's own wallet can't be the agent: a hijacked agent could then change the rules", () => {
		expect(checkAgent(OWNER, OWNER)).toHaveProperty("error")
	})
	test("secret keys, contracts and typos are refused", () => {
		expect((checkAgent(SECRET, OWNER) as { error: string }).error).toContain("secret key")
		expect(checkAgent(OTHER_VAULT, OWNER)).toHaveProperty("error")
		expect(checkAgent("my agent", OWNER)).toHaveProperty("error")
	})
	test("each vault remembers its own agent, and the demo agent is the default", () => {
		const data = new Map<string, string>()
		const store = {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
			removeItem: (k: string) => void data.delete(k),
		}
		expect(savedAgent(VAULT, AGENT, store)).toBe(AGENT)
		saveAgent(VAULT, WALLET, AGENT, store)
		expect(savedAgent(VAULT, AGENT, store)).toBe(WALLET)
		expect(savedAgent(OTHER_VAULT, AGENT, store)).toBe(AGENT)
		saveAgent(VAULT, AGENT, AGENT, store)
		expect(data.size).toBe(0)
	})
	test("a damaged saved address falls back to the demo agent", () => {
		expect(savedAgent(VAULT, AGENT, { getItem: () => "nonsense", setItem: () => {}, removeItem: () => {} })).toBe(AGENT)
	})
})

test.describe("labels", () => {
	const step = (status: "ok" | "blocked") => ({ id: "tool-1", label: "", status, txHash: TX })
	test("a payment the vault refused is never called a payment", () => {
		expect(txLabel("pay1", TX, [step("blocked")])).toBe("Rejected")
		expect(txLabel("swap2", TX, [step("blocked")])).toBe("Rejected")
		expect(txLabel("cooldownViolation", TX, [])).toBe("Rejected")
	})
	test("transactions that went through keep their names", () => {
		expect(txLabel("pay1", TX, [step("ok")])).toBe("Payment")
		expect(txLabel("swap2", TX, [])).toBe("Swap")
		expect(txLabel("setPolicy", TX, [])).toBe("Rules set")
		expect(txLabel("somethingNew", TX, [])).toBe("somethingNew")
	})
	test("a vault is only yours when the connected account owns it", () => {
		expect(vaultTag({ isDemo: true, owner: OWNER, you: OWNER })).toBe("Demo")
		expect(vaultTag({ isDemo: false, owner: OWNER, you: OWNER })).toBe("Yours")
		expect(vaultTag({ isDemo: false, owner: OWNER, you: WALLET })).toBe("View only")
		expect(vaultTag({ isDemo: false, owner: OWNER, you: undefined })).toBe("View only")
		expect(vaultTag({ isDemo: false, owner: undefined, you: undefined })).toBe("View only")
	})
})

test.describe("on the page", () => {
	const config = {
		network: "testnet",
		rpcUrl: "https://rpc.test/",
		networkPassphrase: "Test SDF Network ; September 2015",
		demoVault: VAULT,
		demoOwner: OWNER,
		agent: AGENT,
		merchant: SHOP,
		attacker: WALLET,
		llm: { enabled: true, model: "test-model", maxPromptChars: 1000 },
		relayer: WALLET,
		priceStroops: "10000000",
		policyGuardWasmHash: "00",
		token: VAULT,
		quoteToken: VAULT,
		router: VAULT,
		reflector: VAULT,
		smartAccount: { accountWasmHash: "00", webauthnVerifierAddress: VAULT },
	}
	async function open(page: Page, hash: string, live: unknown[] = []) {
		await page.route(/rpc\.test|fonts\.g/, (r) => r.abort())
		await page.route("**/api/config", (r) => r.fulfill({ json: config }))
		await page.route("**/api/audit", (r) => r.fulfill({ json: { proof: null, live } }))
		await page.goto(`/#${hash}`)
	}
	test("a blocked theft in Live runs links to a rejected transaction", async ({ page }) => {
		const run = {
			id: "1",
			ts: "2026-12-26T09:13:00.000Z",
			action: "attack",
			vault: VAULT,
			ok: true,
			summary: "PolicyGuard stopped 1 attempt",
			txHashes: { pay1: TX },
			steps: [{ id: "tool-1", label: "PolicyGuard.pay(20 XLM)", status: "blocked", txHash: TX }],
		}
		await open(page, "proof", [run])
		await expect(page.locator(".run-txs a")).toHaveText(/^Rejected/)
	})
	test("a vault opened by its address isn't called yours when nobody is connected", async ({ page }) => {
		await open(page, "vault")
		await page.getByRole("button", { name: "Open another…" }).click()
		await page.getByPlaceholder(/PolicyGuard vault id/).fill(OTHER_VAULT)
		await page.getByRole("button", { name: "Open", exact: true }).click()
		await expect(page.locator(".vault-picker .status-pill")).toHaveText("View only")
	})
})
