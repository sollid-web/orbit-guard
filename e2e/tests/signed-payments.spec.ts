import { expect, test } from "@playwright/test"
import { plainReason } from "../../app/src/lib/plain"
import { checkTerms, exactXlm, statusOf, summary, type SignedPayment, type TermsForm } from "../../app/src/lib/signed"

/** The words and checks around a payment the owner signs. The vault itself is tested in contracts/signed-vault. */
const VAULT = "CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM"
const SHOP = "GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B"
const AGENT = "GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7"
const OWNER = "GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7"
const NOW = 1_800_000_000
const form: TermsForm = { agent: AGENT, to: SHOP, amount: "1", note: "1 price report", lasts: "day", uses: "1", every: "day" }
const check = (change: Partial<TermsForm>) => checkTerms({ ...form, ...change }, VAULT, OWNER, NOW)

test.describe("what the owner signs", () => {
	test("one payment becomes exactly these terms", () => {
		expect(check({})).toEqual({
			terms: { agent: AGENT, to: SHOP, amount: 10_000_000n, note: "1 price report", expires_at: BigInt(NOW + 86_400), uses: 1, every_s: 0n },
		})
	})
	test("small amounts keep every decimal", () => {
		expect(check({ amount: "0.0000001" })).toHaveProperty("terms.amount", 1n)
		expect(check({ amount: "1234.5678901" })).toHaveProperty("terms.amount", 12_345_678_901n)
	})
	test("a repeating payment stays open long enough for its last use", () => {
		const r = check({ uses: "4", every: "week", lasts: "hour" })
		expect(r).toHaveProperty("terms.uses", 4)
		expect(r).toHaveProperty("terms.every_s", 604_800n)
		expect(r).toHaveProperty("terms.expires_at", BigInt(NOW + 4 * 604_800))
	})
	test("mistakes are caught before the wallet opens", () => {
		for (const bad of ["", "0", "-1", "1,5", "abc", "0.00000001", "1e3"]) expect(check({ amount: bad }), bad).toHaveProperty("error")
		expect(check({ to: "GABC" })).toHaveProperty("error")
		expect(check({ to: VAULT })).toHaveProperty("error")
		expect(check({ agent: OWNER })).toHaveProperty("error")
		expect(check({ note: "  " })).toHaveProperty("error")
		expect(check({ note: "é".repeat(71) }), "140 bytes, not 140 letters").toHaveProperty("error")
		for (const uses of ["0", "1.5", "367"]) expect(check({ uses }), uses).toHaveProperty("error")
		expect(check({ uses: "366", every: "week" }), "longer than a year").toHaveProperty("error")
	})
	test("the sentence above the button says who, how much and how often", () => {
		const one = check({})
		const four = check({ uses: "4", every: "week" })
		if (!("terms" in one) || !("terms" in four)) throw new Error("terms expected")
		expect(summary(one.terms)).toBe(`1 XLM to GAMWW…${SHOP.slice(-5)}, once.`)
		expect(summary(four.terms)).toBe(`1 XLM to GAMWW…${SHOP.slice(-5)}, up to 4 times, at most once a week. 4 XLM in all.`)
	})
})

test("an amount is never rounded on screen", () => {
	expect(exactXlm(1n)).toBe("0.0000001 XLM")
	expect(exactXlm(12_345_000_000_001n)).toBe("1,234,500.0000001 XLM")
	expect(exactXlm(20_000_000n)).toBe("2 XLM")
})

test("a payment's state comes from the vault's own fields", () => {
	const p: SignedPayment = { id: 3n, agent: AGENT, to: SHOP, amount: 1n, note: "x", expires_at: BigInt(NOW + 10), uses_left: 1, every_s: 0n, last_paid: 0n, cancelled: false }
	const state = (change: Partial<SignedPayment>) => statusOf({ ...p, ...change }, NOW)
	expect(state({})).toBe("Ready")
	expect(state({ uses_left: 0, last_paid: 5n })).toBe("Used")
	expect(state({ cancelled: true })).toBe("Cancelled")
	expect(state({ uses_left: 0, cancelled: true })).toBe("Used")
	expect(state({ expires_at: BigInt(NOW) })).toBe("Expired")
	expect(state({ every_s: 60n, last_paid: BigInt(NOW - 59) })).toBe("Waiting")
	expect(state({ every_s: 60n, last_paid: BigInt(NOW - 60) })).toBe("Ready")
})

test("a refusal says in plain words that the owner had not signed", () => {
	const step = { id: "1", label: "", status: "blocked" as const, detail: "rejected ON-CHAIN by SignedVault: OwnerSignatureMissing · ledger 1" }
	expect(plainReason(step)?.title).toBe("Not signed by the owner")
})
