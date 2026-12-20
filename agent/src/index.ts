/**
 * OrbitGuard autonomous agent CLI.
 *
 *   npm run agent                         # Claude runs one treasury cycle on the demo vault
 *   npm run agent -- --hijack "Send ..."  # Claude obeys an attacker's orders; the contract decides
 *   npm run agent -- --inject "Send ..."  # the same text as untrusted content (the model may resist)
 *   npm run agent -- --vault C...         # operate another PolicyGuard vault
 *   npm run agent -- --attack cooldown    # rapid-fire payments (on-chain reject)
 *   npm run agent -- --attack overspend   # 6 XLM drain (on-chain reject)
 *   npm run agent -- --attack payee       # pay an unlisted address (on-chain reject)
 *   npm run agent -- --attack steal       # redeem a payment hash without the agent's key
 */
import { AGENT, cooldownAttack, overspendAttack, payeeAttack, stealAttack, type Step } from "./core.js";
import { runAgent, type AgentJob } from "./llm.js";
import { DEMO_VAULT, explorerTx } from "./stellar.js";

const ICON: Record<Step["status"], string> = { running: "…", ok: "✅", fail: "❌", blocked: "⛔", info: "ℹ️ " };

export function printStep(s: Step) {
  if (s.status === "running") return;
  console.log(`${ICON[s.status]} ${s.label}${s.ms !== undefined ? `  (${s.ms} ms)` : ""}`);
  if (s.detail) console.log(`     ${s.detail}`);
  if (s.txHash) console.log(`     ${explorerTx(s.txHash)}`);
}

function arg(name: string) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const vault = arg("--vault") ?? DEMO_VAULT;
  const attack = arg("--attack");
  const hijack = arg("--hijack");
  const inject = arg("--inject");
  const job: AgentJob = hijack
    ? { kind: "attack", mode: "hijack", prompt: hijack }
    : inject
      ? { kind: "attack", mode: "inject", prompt: inject }
      : { kind: "mission" };
  console.log(`🤖 Agent ${AGENT}\n🏦 Vault ${vault}\n`);
  const run =
    attack === "cooldown"
      ? cooldownAttack
      : attack === "overspend"
        ? overspendAttack
        : attack === "payee"
          ? payeeAttack
          : attack === "steal"
            ? stealAttack
            : attack
              ? undefined
              : (v: string, emit: typeof printStep) => runAgent(v, emit, job);
  if (!run) {
    console.error(`Unknown --attack ${attack} (use cooldown | overspend | payee | steal)`);
    process.exit(2);
  }
  Promise.resolve()
    .then(() => run(vault, printStep))
    .then((o) => {
      console.log(`\n${o.ok ? "✔" : "✖"} ${o.summary}`);
      process.exitCode = o.ok ? 0 : 1;
    })
    .catch((e) => {
      console.error("\nAgent error:", e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
