# AGENTS.md — OrbitGuard (Stellar Hacks: Full Orbit)

## 0. Live Testnet Deployment (verified 2026-12-16)
| Item | Value |
|---|---|
| **PolicyGuard Contract ID** | `CDE75HLZZ3VIDYJO2FILA5EW7PC52BXS272R7EYNO4V3FA2LEF4ANK7P` ([Lab](https://lab.stellar.org/r/testnet/contract/CDE75HLZZ3VIDYJO2FILA5EW7PC52BXS272R7EYNO4V3FA2LEF4ANK7P)) |
| PolicyGuard Wasm hash | `b060472d10a336c409f676841378bf6848eeb9ae90de523d069f993f8b220827` |
| Vault token | Native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` (vault funded with 20 XLM) |
| Owner / deployer | `GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7` |
| Agent | `GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7` — policy: 5 XLM max spend / 10 000 ms cooldown |
| x402 merchant (`payTo`) | `GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B` — price 1 XLM per request |
| Price oracle | Reflector SEP-40 (testnet, external CEX/DEX, USD base) `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |

Deploy txs: upload `b71cec981c4e57f5c1da88ee09072ae26c5666bdfae6cfd1dc0a36981115f561`, deploy `fab0d39977a06bdda523e7c8e753c6655c00a16c154ffff6ad347af297ba0133`, fund vault `d78f56369b7f3d68313b2b7c764f0d0d1c40fa43972ba599dbbddbe9a46d0f98`, set_policy `72823108cbffd8f56d817c0cfa495c36db1d501dc25059a6c05f14846b733d7e`.
End-to-end proof hashes are written by `npm run demo` to `testnet-proof.json` (8 checks, see README).

### v3 (current — verified 2026-12-17)
| Item | Value |
|---|---|
| **PolicyGuard v3 demo vault** | `CAHOKMGZ7LELPS3LWZDRJO4B6G7VNHOJ5UN5OVIHQXWAA2NTVQP6VXSM` (wasm `9e119612ada825de332b5209cc38718c1ede13003971dabbdf042649bce57bcc`, `version()` = 3) |
| Deploy txs | upload `ed42377f12244824135a97d54e6b17b3e3bff31dde2097a2c0b555d26733d2e5`, deploy `3664f8120f70fe9f6fcab2765cd54688b90b5f6e61b93c6b238233078350fd16` |

v3 (security audit, 2026-12-17) adds: `set_policy(agent, max_spend, cooldown_ms, payees: Vec<Address>)` — `pay` only to listed payees (`PayeeNotAllowed=11`, max `MAX_PAYEES` = 16, empty = swap-only); owner `withdraw(token, to, amount)` (recovers XLM and swap proceeds). Off-chain: the paywall requires `X-Payment-Sig` (agent's ed25519 signature over `orbitguard-x402:<tx hash>`), the agent validates 402 instructions against its own `MERCHANT_PUBLIC` / `AGENT_MAX_PRICE_STROOPS`, and the relayer only accepts caller-signed address-credential auth entries (never source-account auth, never the relayer itself). 18 unit tests. The app's owner deck uses the v3 spec, so owner actions on v2 vaults need v2 bindings; `/api/control` accepts v3 vaults only.

### v2 (Milestone 3 — verified 2026-12-16)
| Item | Value |
|---|---|
| PolicyGuard v2 demo vault (previous) | `CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL` (wasm `f4e60c0fe68f91d36f88ccc669f27738f98bcf5a6b57ee17f34d0ad80420937e`, `version()` = 2) |
| Soroswap router / USDC / XLM-USDC pair | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` / `CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F` / `CDVAIOYHCD4RUSLQNVFI7RIZBFT2JZMJWM4RTOLQZQXL4QAVXU5RFKDB` |
| Passkey smart account wasm / WebAuthn verifier | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` / `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Relayer (fee payer, allowlisted) | `GCMCTO3O54IESJ3JMZ3YA4RTKBDOFIKULDIRAP67QGN44A7KAWLNJ5AI` (`RELAYER_SECRET`) |

v2 adds `swap(agent, amount_in, min_out)`: shared spend cap, per-capability cooldowns (`last_payment_ms`, `last_swap_ms`), Reflector `lastprice` staleness check (`OracleStale=8`), oracle floor `max(min_out, value × (1 − max_slippage_bps))`, `authorize_as_current_contract` for the router's `transfer(vault, pair)`, failures → `SwapFailed=9`. Constructor `__constructor(owner, Config)`; `InvalidConfig=10`, `OracleUnavailable=7`. 13 unit tests.
Commands: `npm run launch` (server + app), `npm run demo` (proof), `npm run test:contracts`, `npm run build`.
Packages: passkeys use **`smart-account-kit` 0.11.1** (the name `@stellar/smart-account-kit` does not exist on npm); wallets use `@creit.tech/stellar-wallets-kit` 2.8.0 (Freighter is the `varial` module). Root `overrides` + Vite `resolve.dedupe` keep a single `@stellar/stellar-sdk` 17.4.0.

## 1. Project Overview & Goal
Build **OrbitGuard**, a passkey-controlled Smart Account vault that delegates bounded spending authority to an autonomous AI agent on Stellar Testnet (Protocol 30 "Bell").
- **User Flow:** A user creates a seedless Passkey Smart Account, sets a strict spending policy (e.g., max 5 XLM/USDC per session + millisecond cooldown), and authorizes an AI Agent.
- **Agent Flow:** An autonomous Node.js/CLI agent uses an **x402-style** `402 Payment Required` flow to pay micro-fees for a paywalled oracle/data feed, verifies price freshness, and acts within its policy cap. If the agent tries to exceed the policy cap or bypass the cooldown, PolicyGuard rejects it on-chain.

## 2. Verified Stack & Versions
Built and tested against **Protocol 30** on Stellar Testnet (RPC `getVersionInfo` → `protocolVersion: 30`):
- **Stellar CLI:** `30.1.0`
- **Rust toolchain:** `rust-toolchain.toml` → `channel = "stable"`, target `wasm32v1-none`. Build with `stellar contract build --package policy-guard`.
- **Soroban Rust SDK:** `soroban-sdk = "30.0.0"` in `contracts/policy-guard/Cargo.toml`. The build must keep producing the deployed wasm hash (`9e119612…`).
- **JavaScript/TypeScript SDK:** `@stellar/stellar-sdk@17.4.0` (exact pin). Note: v17 XDR objects are plain discriminated unions with properties (`ev.body.v0.topics`, `v.type === "scvError"`, `contractId?.value`), **not** the older method accessors (`ev.body().v0()`).
- **Runtime:** Node.js `22.12`+ (verified on 22.23), TypeScript run via `tsx`.
- **Workspace Structure:** `contracts/policy-guard` (Rust) plus npm workspaces `app/`, `server/`, `agent/` and `e2e/`.
- **LLM agent:** provider-neutral loop in `agent/src/llm.ts`, backends in `agent/src/models.ts`: OpenRouter (`OPENROUTER_API_KEY`, default `anthropic/claude-sonnet-5.5`), OpenAI (`OPENAI_API_KEY`, default `gpt-4.1`, chat completions over `fetch`) or Anthropic (`ANTHROPIC_API_KEY`, `@anthropic-ai/sdk`, default `claude-opus-5-5`). The provider follows the key that is set; `LLM_PROVIDER` / `AGENT_MODEL` / `LLM_BASE_URL` override. Verified 2026-12-21 with `nvidia/nemotron-3.5-super-vl:free` (a free-tier OpenRouter key cannot reach paid models). Keep spending checks out of the tools: the contract is the guard.
- **Smart Accounts & Wallets (Milestone 3):** `smart-account-kit` 0.11.1 (passkeys, multi-signer, spending-limit policies) + `Stellar Wallets Kit` (Varial/Freighter).
- **Agent Payments:** x402-style HTTP 402 flow settled through `PolicyGuard.pay` on Testnet (see §3). This is *not* the facilitator-based x402 spec (`X-PAYMENT` header / signed auth entries); the payer is the PolicyGuard vault, so the server verifies the settled transaction instead. Tested 2026-12-20: the x402.org facilitator rejects the v3 vault as payer (no `__check_auth`) but settles for a contract account that has one (tx `d7d17eb42a521fc26c04ecf382c769722343bda8f9b13b867f3e827992665d25`).
- **Oracle:** Reflector SEP-40 on Testnet, read via free RPC simulation (`lastprice`, `price`, `decimals`, `resolution`). Freshness enforced: reject prices older than `2 × resolution` (600 s). Pyth Hermes (`/v2/updates/price/latest`) now returns `401` without an API key, and RedStone's public API served an expired TLS certificate (both checked 2026-12-16).

## 3. Architecture & Deliverables
- `/contracts/policy-guard` ✅ — vault holding the token; owner calls `set_policy(agent, max_spend, cooldown_ms, payees)` (resets the session) / `revoke(agent)` / `withdraw(token, to, amount)` / `transfer_ownership`; agent calls `pay(agent, to, amount)` and `swap(agent, amount_in, min_out)` (agent `require_auth`). Rejections: `AgentNotAuthorized=1`, `InvalidAmount=2`, `InvalidPolicy=3`, `ExceedsSpendLimit=4`, `CooldownActive=5`, `Overflow=6`, `OracleUnavailable=7`, `OracleStale=8`, `SwapFailed=9`, `InvalidConfig=10`, `PayeeNotAllowed=11`. Emits `agent_payment` event (topics: name, agent, to; data: `amount`, `spent`, `timestamp_ms`).
  - **Time:** Protocol 30 has no millisecond host clock (only `get_ledger_timestamp`, seconds). PolicyGuard uses `env.ledger().timestamp() * 1000` for cooldowns, so policies are in ms but effective resolution is the ledger close time (whole seconds, ~5 s/ledger).
  - 18 unit tests (`cargo test -p policy-guard`). No GitHub Actions: run `npm run check` (contract, agent and browser tests, typecheck, lint, build) before pushing.
- `/server` ✅ — Express, `GET /api/premium-signal`:
  - No header → `402` JSON `{ contractId, function: "pay", payTo, asset, amount, network: "testnet", … }`.
  - `X-Payment-Tx: <hash>` + `X-Payment-Sig: <base64 ed25519 sig over "orbitguard-x402:<hash>">` → `getTransaction` on Testnet; requires `SUCCESS`, tx ≤ `MAX_PAYMENT_AGE_S` old, a PolicyGuard `agent_payment` event (emitting contract's wasm hash in `POLICY_GUARD_ACCEPTED_WASM_HASHES`) with `to == payTo`, `amount ≥ price`, and a signature by the event's `agent` (`402` otherwise); hash not previously used (replay store `server/.data/used-payments.json`, `409` on replay). Then returns a fresh Reflector XLM/USD signal.
- `/agent` ✅ — `npm run agent`: Claude with the tools `get_vault_status`, `get_premium_signal`, `get_swap_quote`, `pay`, `swap` runs one cycle. 402 instructions are still checked in code against the agent's own config (`checkInstructions`). `--hijack "<prompt>"` / `--inject "<prompt>"` run a prompt attack; in attacks, calls that simulation refuses are force-submitted so the contract rejects them on-chain. `npm run agent -- --attack cooldown|overspend|payee|steal` demonstrates each guardrail.
- `npm run demo` ✅ — `agent/src/e2e.ts`: starts the server if needed, resets the session (owner), has Claude run a cycle and a hijack attack (needs `ANTHROPIC_API_KEY`), pre-signs a burst so the cooldown and over-limit violations land **on-chain** as failed txs (`CooldownActive`, `ExceedsSpendLimit`), checks replay is refused, forces a payment to an unlisted payee on-chain (`PayeeNotAllowed`), shows a stolen hash is refused without the agent's signature, has the owner `withdraw`, and writes `testnet-proof.json`.
- `/app` ✅ — React 19 + Vite Control Center (see `app/CLAUDE.md`) featuring:
  1. Passkey / Wallet connection + Testnet balance & Friendbot funder
  2. Policy configurator (Max Spend + Millisecond Cooldown)
  3. Live Agent Execution Panel (prompt attack box, AI cycle, scripted guardrail tests) with clickable `lab.stellar.org` Testnet links (`/r/testnet/contract/<id>` is the verified Lab URL format; use stellar.expert `/explorer/testnet/tx/<hash>` for transactions unless a Lab tx URL is verified).

## 4. Coding & Verification Rules for AI Assistant
- Query **Stellar Raven MCP** and the installed **Stellar Skills** before writing Soroban `30.0.0`, `x402`, or `smart-account-kit` code. If Raven is unreachable (it returned HTTP 405 on 2026-12-16) or a skill targets an older protocol, verify against the published crate/package source (`static.crates.io`, `node_modules/**/*.d.ts`) — never guess API signatures.
- Never hardcode private keys; testnet keys live in `.env` (gitignored, `DEPLOYER_SECRET`, `AGENT_SECRET`). Don't prefix app variables with `STELLAR_` — the Stellar CLI auto-loads `.env` and would read them. Keep `.env.example` complete; `npm run demo` runs the project.
- Document every deployed Testnet Contract ID and sample Transaction Hash at the top of `README.md`.
