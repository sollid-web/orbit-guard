# Contributing

```bash
cp .env.example .env   # fill in the secrets
npm install
npm run launch         # server on :4021, app on :5173
npm run check          # everything that must pass before a push
```

| Path                     | What it is                                          |
| ------------------------ | --------------------------------------------------- |
| `contracts/policy-guard` | The vault contract and its unit tests               |
| `agent/`                 | LLM agent, scripted attacks, Testnet proof runner   |
| `server/`                | x402 paywall, agent bench, fee relayer, app hosting |
| `app/`                   | React Control Center                                |
| `e2e/`                   | Playwright tests (no network or keys needed)        |

`npm run check` needs no secrets. `npm run demo` does: it sends real Testnet
transactions and rewrites `testnet-proof.json`.
