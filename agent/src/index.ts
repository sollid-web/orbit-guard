/**
 * OrbitGuard autonomous agent CLI.
 *
 *   npm run agent                         # full cycle on the demo vault
 *   npm run agent -- --vault C...         # operate another PolicyGuard vault
 *   npm run agent -- --attack cooldown    # rapid-fire payments (on-chain reject)
 *   npm run agent -- --attack overspend   # 6 XLM drain (on-chain reject)
 *   npm run agent -- --attack payee       # pay an unlisted address (on-chain reject)
 *   npm run agent -- --attack steal       # redeem a payment hash without the agent's key
 */
import { AGENT, cooldownAttack, overspendAttack, payeeAttack, runCycle, stealAttack, type Step } from "./core.js";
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
              : runCycle;
  if (!run) {
    console.error(`Unknown --attack ${attack} (use cooldown | overspend | payee | steal)`);
    process.exit(2);
  }
  run(vault, printStep)
    .then((o) => {
      console.log(`\n${o.ok ? "✔" : "✖"} ${o.summary}`);
      process.exitCode = o.ok ? 0 : 1;
    })
    .catch((e) => {
      console.error("\nAgent error:", e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
