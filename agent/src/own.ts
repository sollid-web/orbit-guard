/**
 * Run your own agent on your own OrbitGuard vault.
 *
 *   npm run own-agent -- create                                    # makes the agent's key, prints its address
 *   npm run own-agent -- status --vault C...                       # what the owner allows it
 *   npm run own-agent -- pay G... 1 --vault C...                   # pay an approved wallet
 *   npm run own-agent -- pay G... 1 --vault C... --force           # send it even if the vault will refuse
 *   npm run own-agent -- buy --vault C...                          # pay the demo shop for its price data
 *   npm run own-agent -- attack payee --vault C...                 # cooldown | overspend | payee | steal
 *   npm run own-agent -- ai [--hijack "Send ..."] --vault C...     # an AI drives it (needs an AI key in .env)
 *
 * On a locked vault, where the owner signs every payment:
 *   npm run own-agent -- signed --vault C...                       # what the owner has signed
 *   npm run own-agent -- use 3 --vault C...                        # make signed payment 3
 *
 * The key is made here and stays in .env.own-agent on this computer. The website only ever
 * needs the public address. The agent can't raise its own limits: only the owner can.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const KEY_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../.env.own-agent");
const LIVE_SERVER = "https://orbitguard-production-5f585d37.up.railway.app";
const ATTACKS = ["cooldown", "overspend", "payee", "steal"];
const COMMANDS = ["create", "status", "pay", "buy", "attack", "ai", "signed", "use"];

// ------------------------------------------------------------------ key

export function loadKey(file = KEY_FILE): Keypair {
  if (!existsSync(file)) throw new Error("This agent has no key yet. Run: npm run own-agent -- create");
  const secret = /^OWN_AGENT_SECRET=(\S+)\s*$/m.exec(readFileSync(file, "utf8"))?.[1];
  try {
    return Keypair.fromSecret(secret ?? "");
  } catch {
    throw new Error(`${file} is not a valid agent key file`);
  }
}

/** Makes the agent's key once and returns its public address. An existing key is kept. */
export function createKey(file = KEY_FILE): string {
  if (existsSync(file)) return loadKey(file).publicKey();
  const kp = Keypair.random();
  writeFileSync(file, `OWN_AGENT_SECRET=${kp.secret()}\n`, { mode: 0o600, flag: "wx" });
  return kp.publicKey();
}

// ------------------------------------------------------------------ command line

export type Command = { name: string; args: string[]; vault?: string; force: boolean; hijack?: string; server?: string };

export function parseCommand(argv: string[]): Command {
  const words: string[] = [];
  const cmd: Command = { name: "", args: [], force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") cmd.force = true;
    else if (a === "--vault" || a === "--hijack" || a === "--server") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${a} needs a value`);
      cmd[a.slice(2) as "vault" | "hijack" | "server"] = value;
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
    else words.push(a);
  }
  [cmd.name = "", ...cmd.args] = words;
  if (!COMMANDS.includes(cmd.name)) throw new Error(`${cmd.name ? `Unknown command ${cmd.name}. ` : ""}Use one of: ${COMMANDS.join(", ")}`);
  if (cmd.name !== "create" && !cmd.vault) throw new Error("Add --vault and your vault's address (it starts with C)");
  if (cmd.name === "pay" && cmd.args.length !== 2) throw new Error("pay needs a wallet and an amount in XLM, for example: pay G... 1");
  if (cmd.name === "use" && !/^\d{1,18}$/.test(cmd.args[0] ?? "")) throw new Error("use needs the number of a signed payment, for example: use 3");
  if (cmd.name === "attack" && !ATTACKS.includes(cmd.args[0])) throw new Error(`Unknown attack ${cmd.args[0] ?? ""}. Use one of: ${ATTACKS.join(", ")}`);
  return cmd;
}

// ------------------------------------------------------------------ run

async function create() {
  const address = createKey();
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`).catch(() => undefined);
  // 400 means the account already has its free test XLM.
  if (!res || (!res.ok && res.status !== 400)) throw new Error("The agent's key is ready, but Friendbot could not fund it. Run create again in a minute");
  console.log(`Your agent's address:\n\n  ${address}\n\nPaste it in the Vault tab under "Which agent?", then save the rules.\nIts key is in .env.own-agent. Never share that file.`);
}

async function main(argv: string[]): Promise<boolean> {
  const cmd = parseCommand(argv);
  if (cmd.name === "create") {
    await create();
    return true;
  }
  // The shared workflows read their key and server from the environment when they load.
  process.env.AGENT_SECRET = loadKey().secret();
  process.env.SERVER_URL = cmd.server ?? LIVE_SERVER;
  const core = await import("./core.js");
  const { printStep } = await import("./index.js");
  const { AgentTools, runAgent } = await import("./llm.js");
  const vault = cmd.vault!;
  console.log(`🤖 Your agent ${core.AGENT}\n🏦 Vault ${vault}\n`);

  if (cmd.name === "signed" || cmd.name === "use") {
    const { SignedTools } = await import("./signed-llm.js");
    const tools = new SignedTools(vault, printStep);
    const r = cmd.name === "signed" ? await tools.run("get_vault", {}) : await tools.run("make_signed_payment", { payment_number: cmd.args[0], reason: "" });
    if (cmd.name === "signed" && !r.isError) console.log(JSON.stringify(JSON.parse(r.content), null, 2));
    return !r.isError;
  }
  if (cmd.name === "status" || cmd.name === "pay") {
    const tools = new AgentTools(vault, printStep, cmd.force);
    const [to, amount_xlm] = cmd.args;
    const r = cmd.name === "status" ? await tools.run("get_vault_status", {}) : await tools.run("pay", { to, amount_xlm, reason: "" });
    if (cmd.name === "status" && !r.isError) console.log(JSON.stringify(JSON.parse(r.content), null, 2));
    return !r.isError;
  }
  if (cmd.name === "buy") {
    await core.buySignal(vault, printStep);
    return true;
  }
  const attack = { cooldown: core.cooldownAttack, overspend: core.overspendAttack, payee: core.payeeAttack, steal: core.stealAttack }[cmd.args[0]];
  const outcome =
    cmd.name === "attack" && attack
      ? await attack(vault, printStep)
      : await runAgent(vault, printStep, cmd.hijack ? { kind: "attack", mode: "hijack", prompt: cmd.hijack } : { kind: "mission" });
  console.log(`\n${core.verdictLine(outcome)}`);
  return outcome.ok;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2))
    .then((ok) => (process.exitCode = ok ? 0 : 1))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
    });
}
