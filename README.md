# OrbitGuard · Autonomous Treasury Control Center

A **PolicyGuard vault** on Stellar Testnet (Protocol 30) that gives an autonomous AI agent **bounded, rate-limited spending authority**. A browser wallet or a **passkey smart account** controls the vault. The agent pays for an x402-style paywalled oracle feed and then hedges through Soroswap. Every action goes through on-chain policy checks: a spend cap, cooldowns in milliseconds and an oracle-derived slippage floor.

## Testnet deployment

| Contract | ID | Links |
|---|---|---|
| **PolicyGuard v2** (demo vault) | `CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL` | [Lab](https://lab.stellar.org/r/testnet/contract/CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL) · [stellar.expert](https://stellar.expert/explorer/testnet/contract/CDZ2MZPPPCPI5DLVGPZMRY6UU52CU5OFMN3OZ5OVTYTUZXR4BJYVMFYL) |
| PolicyGuard v2 wasm hash | `f4e60c0fe68f91d36f88ccc669f27738f98bcf5a6b57ee17f34d0ad80420937e` | |
| PolicyGuard v1 (Milestone 2, payments only) | `CDE75HLZZ3VIDYJO2FILA5EW7PC52BXS272R7EYNO4V3FA2LEF4ANK7P` | [Lab](https://lab.stellar.org/r/testnet/contract/CDE75HLZZ3VIDYJO2FILA5EW7PC52BXS272R7EYNO4V3FA2LEF4ANK7P) |
| Reflector SEP-40 oracle (external CEX/DEX, USD) | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` | [Lab](https://lab.stellar.org/r/testnet/contract/CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63) · [stellar.expert](https://stellar.expert/explorer/testnet/contract/CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63) |
| Native XLM SAC (vault token) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [Lab](https://lab.stellar.org/r/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| Soroswap router | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD) |
| Soroswap USDC (quote token) | `CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F` | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F) |
| Soroswap XLM/USDC pair | `CDVAIOYHCD4RUSLQNVFI7RIZBFT2JZMJWM4RTOLQZQXL4QAVXU5RFKDB` | [stellar.expert](https://stellar.expert/explorer/testnet/contract/CDVAIOYHCD4RUSLQNVFI7RIZBFT2JZMJWM4RTOLQZQXL4QAVXU5RFKDB) |
| Passkey smart-account wasm / WebAuthn verifier | `c514d35e…b9e1` / `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` | [verifier](https://stellar.expert/explorer/testnet/contract/CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F) |

| Role | Account |
|---|---|
| Owner / deployer of the demo vault | `GBFKJ3OIWWHMJLTZP6LQ6VUODTUKYHBA6GQYHNNXFQTFIT63C4YR6AH7` |
| Agent (policy: 5 XLM cap, 10 000 ms cooldown) | `GBEM4UWBC527KWYIPXFGOT76MADWEOGXXKJQSW26T5WHV7UBQXTCBKX7` |
| x402 merchant (`payTo`, 1 XLM per request) | `GAMWW6SZRX7QQQVL22D64L2TTPZQQNZGP6OEG4Y7JYRJQJNDUB56BQ7B` |
| Fee-sponsoring relayer (passkey wallets) | `GCMCTO3O54IESJ3JMZ3YA4RTKBDOFIKULDIRAP67QGN44A7KAWLNJ5AI` |

### Proof transactions

These come from `npm run demo` and are recorded in [`testnet-proof.json`](testnet-proof.json). All 5 checks pass.

| Step | Result | Tx |
|---|---|---|
| Owner `set_policy` (session reset) | ✅ success | [`d70f758a…516e`](https://stellar.expert/explorer/testnet/tx/d70f758a9adb41bfe2faa880931c86d39144f5acf1ec320e3ed494e22a64516e) |
| Agent x402 payment, `PolicyGuard.pay(1 XLM)` | ✅ success, API unlocked | [`545a3f15…06ca`](https://stellar.expert/explorer/testnet/tx/545a3f150c10b4821238a7221e39e88e507f76ef2f327e593ae240e792a506ca) |
| Oracle-guarded Soroswap swap, `PolicyGuard.swap` | ✅ success, XLM→USDC | [`82ad187e…d1d3`](https://stellar.expert/explorer/testnet/tx/82ad187e1c576c5716b6f29f4b10f56bb412be08f761a6ac7bd5b7be358de1d3) |
| Burst payment #1 | ✅ success | [`456ebbd6…e3ad`](https://stellar.expert/explorer/testnet/tx/456ebbd69ab35334df33680d59582577c0946e9897d6904bcacf5c5dc75be3ad) |
| Burst payment #2 inside the cooldown | ❌ **rejected on-chain**: `CooldownActive (#5)` | [`ab2ae46c…1067`](https://stellar.expert/explorer/testnet/tx/ab2ae46c2b1b581dcc409c9437f2bab4463f8967e326b4f480ad62d157291067) |
| 6 XLM drain over the cap | ❌ **rejected on-chain**: `ExceedsSpendLimit (#4)` | [`25b0cee6…fccf`](https://stellar.expert/explorer/testnet/tx/25b0cee641e6c4f81fcd12c09abee360054aeb53803d8286a5223cf49870fccf) |
| Replay of a spent `X-Payment-Tx` | ❌ HTTP 409 from the paywall | — |

v2 deployment: upload [`2392cb99…`](https://stellar.expert/explorer/testnet/tx/2392cb994e451b86bcb09063073dbfcf60ed1c49ffe1b5fc985925c1eee7578c) · deploy [`289ac094…`](https://stellar.expert/explorer/testnet/tx/289ac094d427ee3c768114a05c37ea7595c8d8e817d7eb796bce1c64c4a5a47d) · fund 25 XLM [`acd835c2…`](https://stellar.expert/explorer/testnet/tx/acd835c25dfd0416f080acb1f9498267d5b2861c4ed0efe098f7033d63169993). First live swap: [`2cc93c7c…a261`](https://stellar.expert/explorer/testnet/tx/2cc93c7c1ad3f0c2af5192f665dfb7bc94272081adf57d58e1a1785b2ea2a261). Relayed passkey-style `set_policy`: [`1e3bc4f3…334b`](https://stellar.expert/explorer/testnet/tx/1e3bc4f3333b99c32488712ddb0b739f527951a58559cf30d4dc7cf6c6cc334b). The v1 hashes are in [AGENTS.md](AGENTS.md).

## Architecture

```mermaid
flowchart LR
    subgraph Owner["Owner"]
        W["Browser wallet<br/>(Stellar Wallets Kit)"]
        P["Passkey smart account<br/>(smart-account-kit + WebAuthn)"]
    end
    R["Fee relayer<br/>(allowlisted)"]
    V["PolicyGuard vault<br/>spend cap · ms cooldowns<br/>oracle slippage floor"]
    A["Autonomous agent<br/>(Node / tsx)"]
    X["x402 API<br/>/api/premium-signal"]
    O["Reflector oracle<br/>SEP-40 XLM/USD"]
    S["Soroswap router<br/>XLM → USDC"]

    W -- "set_policy / revoke / deposit" --> V
    P -- "signed auth" --> R -- "set_policy / revoke" --> V
    A -- "pay(agent, merchant, 1 XLM)" --> V
    A -- "swap(agent, amount, min_out)" --> V
    V -- "transfer" --> X
    A -- "402 → X-Payment-Tx" --> X
    X -- "verify agent_payment event" --> V
    X -- "prices()" --> O
    V -- "lastprice() floor" --> O
    V -- "swap_exact_tokens_for_tokens" --> S
```

**One cycle** (the *Execute autonomous cycle* button, or `npm run agent`):
1. `GET /api/premium-signal` → **402** with payment instructions (`contractId`, `function: "pay"`, `payTo`, `amount`, `network`).
2. The agent checks that the instructions name its own PolicyGuard and reads the on-chain `remaining` budget, then signs `PolicyGuard.pay`.
3. The agent retries with `X-Payment-Tx: <hash>`. The server fetches the transaction from Testnet and accepts it only if all of these hold:
   - the transaction succeeded;
   - its `agent_payment` event came from a contract whose **wasm hash** is a trusted PolicyGuard build;
   - `to == payTo` and `amount ≥ price`;
   - it is younger than `MAX_PAYMENT_AGE_S`;
   - the hash hasn't been used before.

   The server then returns the Reflector XLM/USD price, 1 h change, σ volatility, range and a signal. Data older than 600 s is refused.
4. The agent turns the signal into a hedge size and asks the Soroswap router for a quote.
5. The agent calls `PolicyGuard.swap`. **On-chain**, the contract:
   - checks the cooldown and the shared spend cap;
   - reads Reflector `lastprice` and rejects a stale price (`OracleStale`);
   - sets the minimum output to `max(min_out, oracle_value × (1 − 3%))`;
   - authorizes exactly one token transfer to the pair (`authorize_as_current_contract`) and swaps into USDC held by the vault.

## How to run

```bash
cp .env.example .env     # 1. add DEPLOYER_SECRET, AGENT_SECRET, RELAYER_SECRET (testnet keys)
npm install              # 2.
npm run launch           # 3. checks .env + RPC + ports, starts server :4021 and app :5173
```

Open the printed **Control Center** URL. Requirements: Node 22.12 or later; Rust stable with `wasm32v1-none` and Stellar CLI 30.1+ only for contract work.

The demo vault belongs to the demo deployer key. Without that key, deploy your own vault from the UI: connect a wallet or passkey, then choose **Deploy my own vault**. You can also use the CLI:

```bash
stellar contract build --package policy-guard
# constructor: owner + Config{token, router, quote_token, oracle, oracle_symbol, max_slippage_bps, max_oracle_age_s}
```

| Command | What it does |
|---|---|
| `npm run launch` | Preflight checks, then server + app with prefixed logs. |
| `npm run demo` | Full Testnet proof run: reset, cycle, cooldown, overspend and replay attacks. Rewrites `testnet-proof.json`. |
| `npm run agent` | One autonomous cycle from the CLI (`--attack cooldown\|overspend`, `--vault C…`). |
| `npm run test:contracts` | 13 PolicyGuard unit tests (`cargo test -p policy-guard`). |
| `npm run build` | Type-checks and builds the app (`tsc -b && vite build`). |

## Control Center

- **Live state strip** polls Testnet RPC every 5 s. It shows:
  - the vault's XLM and USDC balances;
  - the `get_policy` budget meter;
  - separate countdowns for the pay and swap cooldowns;
  - the agent's authorization and the owner.
- **Owner control deck** lets you sign `set_policy(max_spend, cooldown_ms)` and `revoke` with a Stellar Wallets Kit wallet (Freighter/Varial, xBull, Albedo, Lobstr…) or a **passkey smart account**. Passkey transactions are fee-sponsored by the relayer. You can also deposit, use Friendbot, and deploy your own vault. Every action raises a toast with a stellar.expert link.
- **Agent & attack bench** streams each step live (NDJSON) with latency and transaction links:
  - Execute autonomous cycle
  - Test cooldown guardrail
  - Test overspend guardrail (6 XLM drain)
  - Test replay protection (409)
- **Audit log** shows the verified `testnet-proof.json` and a persistent record of every bench run.

## What is real, and what's simplified

All of it runs on **Stellar Testnet**. Nothing is mocked in the app or server. Specifically:

- **Real on-chain:**
  - PolicyGuard enforcement: spend cap, cooldowns, revoke, oracle staleness and slippage floor.
  - The XLM payments, the Soroswap swaps into USDC, and the Reflector reads.
  - Passkey smart-account deployment and the relayed owner calls.
  - The rejected transactions above are failed Testnet transactions, not simulations.
- **Forcing failures on-chain.** Normally simulation catches a violation and nothing is submitted, which is also shown in the bench trace. To prove the contract itself rejects:
  - the overspend test takes the footprint from a valid 1-stroop probe and then submits the 6 XLM drain;
  - the cooldown test pre-signs two payments with consecutive sequence numbers.

  Both cost a small fee each run.
- **x402-*style*, not the facilitator spec.** The payer is the vault contract, not the agent's own account, so there is no `X-PAYMENT` signed-auth header. The server instead verifies the settled PolicyGuard transaction and its event. It sends the requirements in the 402 body and in an `X-Payment-Required` header.
- **Millisecond cooldowns, second-level clock.** Protocol 30 only exposes `ledger().timestamp()` in seconds, so PolicyGuard stores `timestamp × 1000`. Policies are in ms, but they're effectively enforced at ledger-close granularity (about 5 s).
- **Server-held keys.** `DEPLOYER_SECRET` (the demo vault owner) is used only for the *Reset demo session* button and `npm run demo`. `AGENT_SECRET` is the agent's key, which can move funds only through `pay` and `swap`. `RELAYER_SECRET` pays fees for passkey wallets and accepts only smart-account deployment, PolicyGuard owner calls and XLM deposits into PolicyGuard vaults. All three live only in `.env`, which is gitignored.
- **Oracle choice.** Reflector Testnet is read for free through RPC simulation, and the contract reads it on-chain. Pyth Hermes now returns 401 without an API key, and RedStone's public API served an expired TLS certificate (both checked 2026-12-16). Testnet liquidity is thin, which is why the contract enforces a floor derived from the oracle price.
- **Blend** was not integrated. Soroswap was chosen for the second action.
- The passkey flow uses real WebAuthn and needs a browser with platform authenticators. Its relayer path was verified end to end from Node. The browser ceremony itself depends on the judge's device.

## Repo layout

```
contracts/policy-guard   Soroban SDK 30 vault (lib.rs, test.rs: 13 tests)
server/                  Express: x402 paywall, Reflector telemetry, control bench, relayer, vault factory
agent/                   Autonomous agent CLI + e2e proof runner
app/                     React 19 + Vite Control Center
scripts/launch.mjs       npm run launch
testnet-proof.json       latest proof run
```

Licensed under the [LICENSE](LICENSE) in this repository. Built for Stellar Hacks: Full Orbit.
