# Locked vault: the AI can only make payments you signed

An allowance limits what a tricked AI can lose. A locked vault goes further: the AI has no allowance at all.

1. **You sign each payment first:** which wallet, exactly how much, what for, until when, and how often.
2. **The AI can only use it.** The vault has one function for agents, `pay(number)`. There is no place in it for a wallet or an amount, so a tricked AI can't choose either.
3. **You can cancel** one payment, or all of them, until they are used.

## What is promised

> Apart from the owner's own withdrawals, no money leaves the vault without the owner's signature on that exact payment.

That is a rule of the contract ([`contracts/signed-vault`](../contracts/signed-vault/src/lib.rs)), not of the AI or the website.

## What it can't do

- **It can't judge what you sign.** If you sign a payment to a scammer, they get it.
- **It can't make a shop deliver.** A signed payment pays the shop, whatever the shop then does.
- **A tricked AI can still make a payment you signed**, at a bad moment. It can't change it or repeat it.
- **It can't protect a lost owner key.** Whoever signs as the owner is the owner.
- **It has been tested, not audited.** Testnet only. Everything you sign, the note included, is public.

## Attacks it is tested against

| The thief tries to | What the vault says |
|---|---|
| Sign a payment to itself with the AI's key | The owner's signature is missing |
| Withdraw, take over the vault or cancel with the AI's key | The owner's signature is missing |
| Use a payment twice | `AlreadyUsed` |
| Use an expired payment | `Expired` |
| Use a cancelled payment | `Cancelled` |
| Use a payment nobody signed, or one from another vault | `NotSigned` |
| Use another agent's payment | That agent's signature is missing |
| Repeat a payment before it is due | `TooSoon` |
| Pay a known shop again | There is no function that does it |

## Put it on Testnet

```bash
cargo test -p signed-vault
stellar contract build --package signed-vault
stellar contract upload --source og-owner --network testnet --wasm target/wasm32v1-none/release/signed_vault.wasm
stellar contract deploy --source og-owner --network testnet --wasm-hash <hash from upload> -- --owner <og-owner address> --token CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
```

Then set `SIGNED_VAULT_WASM_HASH` and `SIGNED_VAULT_CONTRACT_ID` in `.env` (and on the host). Without them the **Locked** tab stays hidden and nothing else changes.
