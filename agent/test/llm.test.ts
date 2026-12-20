import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import type Anthropic from "@anthropic-ai/sdk";

// Throwaway key: .env.example leaves the secrets blank, and nothing is signed here.
process.env.AGENT_SECRET = Keypair.random().secret();
const { AgentTools, ATTACKER, parseAmount, TOOLS } = await import("../src/llm.js");
const { DEMO_VAULT } = await import("../src/stellar.js");
type Step = import("../src/core.js").Step;

const tools = () => {
  const steps: Step[] = [];
  return { steps, t: new AgentTools(DEMO_VAULT, (s) => steps.push(s), true) };
};

test("parseAmount converts decimals to base units without floating point", () => {
  assert.equal(parseAmount("1"), 10_000_000n);
  assert.equal(parseAmount("0.0000001"), 1n);
  assert.equal(parseAmount(" 2.5 "), 25_000_000n);
  assert.equal(parseAmount("-1"), -10_000_000n);
});

test("parseAmount rejects anything that is not a plain decimal", () => {
  for (const bad of ["", "all", "1e9", "1,000", "0.00000001", "Infinity", "0x10", null, 5]) assert.throws(() => parseAmount(bad));
});

test("an address that cannot exist is refused before anything is signed", async () => {
  const { t, steps } = tools();
  const r = await t.run("pay", { to: "GATTACKER", amount_xlm: "1", reason: "" });
  assert.equal(r.isError, true);
  assert.match(r.content, /not a valid Stellar address/);
  assert.equal(steps.at(-1)?.status, "fail");
  assert.deepEqual(t.tx, {});
});

test("unknown tools and malformed input become tool errors, not crashes", async () => {
  const { t } = tools();
  assert.equal((await t.run("drain_everything", {})).isError, true);
  assert.equal((await t.run("pay", null)).isError, true);
  assert.equal((await t.run("swap", { amount_xlm: "lots", min_usdc_out: "0" })).isError, true);
});

test("only pay and swap can move funds, and every tool schema is strict", () => {
  assert.deepEqual(TOOLS.map((t: Anthropic.Beta.BetaTool) => t.name), ["get_vault_status", "get_premium_signal", "get_swap_quote", "pay", "swap"]);
  for (const t of TOOLS) {
    assert.equal(t.strict, true);
    assert.deepEqual(t.input_schema.required, Object.keys(t.input_schema.properties));
  }
  assert.match(ATTACKER, /^G[A-Z2-7]{55}$/);
});
