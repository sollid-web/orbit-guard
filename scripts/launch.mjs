#!/usr/bin/env node
// npm run launch — preflight .env + Testnet RPC, then run /server and /app
// together with prefixed logs. Ctrl+C stops both.
import { spawn } from "node:child_process"
import { createServer } from "node:net"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const c = (n) => (s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s)
const [bold, dim, green, red, cyan, yellow] = [1, 2, 32, 31, 36, 33].map(c)
const fail = (msg) => {
	console.error(`${red("✖")} ${msg}`)
	process.exit(1)
}

console.log(bold("\n  OrbitGuard · Autonomous Treasury Control Center\n"))

// ------------------------------------------------------------ 1. Node
const [major, minor] = process.versions.node.split(".").map(Number)
if (major < 22 || (major === 22 && minor < 12)) fail(`Node ${process.versions.node} found; Node 22.12+ is required`)
console.log(`${green("✔")} Node ${process.versions.node}`)

// ------------------------------------------------------------ 2. .env
const envPath = resolve(root, ".env")
if (!existsSync(envPath)) fail(`.env not found — run ${bold("cp .env.example .env")} and fill in the secrets (see README)`)
const env = Object.fromEntries(
	readFileSync(envPath, "utf8")
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith("#") && l.includes("="))
		.map((l) => {
			const i = l.indexOf("=")
			return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"(.*)"$/, "$1")]
		}),
)
const REQUIRED = [
	"RPC_URL",
	"NETWORK_PASSPHRASE",
	"POLICY_GUARD_CONTRACT_ID",
	"POLICY_GUARD_WASM_HASH",
	"TOKEN_CONTRACT_ID",
	"QUOTE_TOKEN_CONTRACT_ID",
	"SOROSWAP_ROUTER_ID",
	"REFLECTOR_CONTRACT_ID",
	"SMART_ACCOUNT_WASM_HASH",
	"WEBAUTHN_VERIFIER_ID",
	"MERCHANT_PUBLIC",
	"PRICE_STROOPS",
	"DEPLOYER_SECRET",
	"AGENT_SECRET",
	"RELAYER_SECRET",
]
const missing = REQUIRED.filter((k) => !env[k])
if (missing.length) fail(`.env is missing: ${missing.join(", ")}`)
const badSecrets = ["DEPLOYER_SECRET", "AGENT_SECRET", "RELAYER_SECRET"].filter((k) => !/^S[A-Z2-7]{55}$/.test(env[k]))
if (badSecrets.length) fail(`${badSecrets.join(", ")} must be Stellar secret keys (S…)`)
console.log(`${green("✔")} .env complete (${REQUIRED.length} keys, secrets not printed)`)

// ------------------------------------------------------------ 3. RPC health
try {
	const rpc = async (method) => {
		const r = await fetch(env.RPC_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
			signal: AbortSignal.timeout(10_000),
		})
		return (await r.json()).result
	}
	const [health, version, ledger] = await Promise.all([rpc("getHealth"), rpc("getVersionInfo"), rpc("getLatestLedger")])
	if (health?.status !== "healthy") fail(`Testnet RPC unhealthy: ${JSON.stringify(health)}`)
	console.log(`${green("✔")} Testnet RPC healthy · protocol ${version?.protocolVersion} · ledger ${ledger?.sequence}`)
} catch (e) {
	fail(`Cannot reach ${env.RPC_URL}: ${e.message}`)
}

// ------------------------------------------------------------ 4. ports
const port = env.SERVER_PORT ?? "4021"
const free = (p) =>
	new Promise((ok) => {
		const srv = createServer()
		srv.once("error", () => ok(false))
		srv.once("listening", () => srv.close(() => ok(true)))
		srv.listen(Number(p))
	})
for (const [p, what] of [
	[port, "server (SERVER_PORT)"],
	[5173, "app"],
]) {
	if (!(await free(p))) fail(`Port ${p} for the ${what} is already in use — stop the other process first`)
}
console.log(`${green("✔")} Ports ${port} and 5173 free`)

// ------------------------------------------------------------ 5. run
const procs = []
function run(name, color, args, readyRe, onReady) {
	const p = spawn(process.platform === "win32" ? "npm.cmd" : "npm", args, {
		cwd: root,
		env: process.env,
		detached: process.platform !== "win32",
	})
	let ready = false
	const prefix = color(`[${name}]`.padEnd(9))
	const pipe = (stream, out) => {
		let buf = ""
		stream.on("data", (d) => {
			buf += d.toString()
			let nl
			while ((nl = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, nl).replace(/\x1b\[[0-9;]*m/g, "")
				buf = buf.slice(nl + 1)
				if (!line.trim() || line.startsWith(">")) continue
				out.write(`${prefix} ${line}\n`)
				if (!ready && readyRe.test(line)) {
					ready = true
					onReady(line)
				}
			}
		})
	}
	pipe(p.stdout, process.stdout)
	pipe(p.stderr, process.stderr)
	p.on("exit", (code) => {
		if (!shuttingDown) {
			console.error(`${red("✖")} ${name} exited with code ${code}`)
			shutdown(code ?? 1)
		}
	})
	procs.push(p)
}

let shuttingDown = false
function shutdown(code = 0) {
	shuttingDown = true
	for (const p of procs) {
		try {
			if (process.platform !== "win32" && p.pid) process.kill(-p.pid, "SIGTERM")
			else p.kill("SIGTERM")
		} catch {}
	}
	setTimeout(() => process.exit(code), 300)
}
process.on("SIGINT", () => shutdown(0))
process.on("SIGTERM", () => shutdown(0))

let appUrl
let serverUp = false
const banner = () => {
	if (!appUrl || !serverUp) return
	console.log(
		[
			"",
			bold(green("  ▶ OrbitGuard is live on Stellar Testnet")),
			`    Control Center  ${cyan(appUrl)}`,
			`    x402 API        ${cyan(`http://localhost:${port}/api/premium-signal`)}`,
			`    Health          ${cyan(`http://localhost:${port}/health`)}`,
			`    PolicyGuard     ${cyan(`https://lab.stellar.org/r/testnet/contract/${env.POLICY_GUARD_CONTRACT_ID}`)}`,
			dim("    Ctrl+C to stop both processes"),
			"",
		].join("\n"),
	)
}

run("server", yellow, ["run", "server"], /OrbitGuard server/, () => {
	serverUp = true
	banner()
})
run("app", cyan, ["run", "dev", "--workspace", "app"], /Local:\s+(http\S+)/, (line) => {
	appUrl = /Local:\s+(http\S+)/.exec(line)?.[1]
	banner()
})
