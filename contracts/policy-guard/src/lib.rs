//! OrbitGuard PolicyGuard vault (v3).
//!
//! The owner (a wallet G-address or a passkey smart account C-address) funds
//! this contract and delegates bounded authority to AI agents. Per agent:
//!   * `max_spend`   – cumulative cap on everything leaving the vault this
//!                     session (x402 payments + swap inputs), token base units
//!   * `cooldown_ms` – minimum gap between two calls of the same capability
//!                     (`pay` and `swap` are rate-limited independently)
//!   * `payees`      – the only addresses `pay` may send to (empty = the
//!                     agent may swap but not pay)
//!
//! Capabilities:
//!   * `pay`  – x402 micro-payment from the vault to a merchant.
//!   * `swap` – vault XLM -> quote token via the Soroswap router. The contract
//!              reads the Reflector SEP-40 oracle on-chain, rejects stale
//!              prices, and enforces an oracle-derived minimum output so a
//!              skewed pool cannot drain the vault. Proceeds stay in the vault.
//!
//! The owner can `withdraw` any token (vault XLM, swap proceeds) at any time.
//!
//! Time: Protocol 30 exposes only `env.ledger().timestamp()` (u64 seconds).
//! Cooldowns are configured in ms and compared against `timestamp() * 1000`;
//! effective resolution is the ledger close time (~5 s).
#![no_std]

use soroban_sdk::{
    Address, Env, IntoVal, Symbol, Vec,
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token, vec,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const TTL_EXTEND_TO: u32 = 60 * DAY_IN_LEDGERS;
const BPS: i128 = 10_000;
const SWAP_DEADLINE_S: u64 = 300;
/// Upper bound on a policy's payee allowlist (keeps `pay` cheap).
pub const MAX_PAYEES: u32 = 16;

// ------------------------------------------------------------------ externals

/// Reflector SEP-40 types (must match the oracle's contract spec exactly).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contractclient(name = "OracleClient")]
pub trait Sep40Oracle {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(env: Env) -> u32;
}

/// Subset of the Soroswap router interface.
#[contractclient(name = "RouterClient")]
pub trait SoroswapRouter {
    fn router_pair_for(env: Env, token_a: Address, token_b: Address) -> Address;
    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
}

// ------------------------------------------------------------------ state

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    Owner,
    Policy(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Vault asset (native XLM SAC on testnet).
    pub token: Address,
    /// Soroswap router.
    pub router: Address,
    /// Swap output asset (Soroswap testnet USDC).
    pub quote_token: Address,
    /// Reflector SEP-40 oracle quoting `token` in USD.
    pub oracle: Address,
    /// Reflector asset symbol for `token`.
    pub oracle_symbol: Symbol,
    /// Max tolerated shortfall vs. oracle-implied output, in bps.
    pub max_slippage_bps: u32,
    /// Max oracle price age, in seconds.
    pub max_oracle_age_s: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPolicy {
    pub max_spend: i128,
    pub cooldown_ms: u64,
    pub spent: i128,
    /// Ledger time (ms) of the last successful payment; 0 = never.
    pub last_payment_ms: u64,
    /// Ledger time (ms) of the last successful swap; 0 = never.
    pub last_swap_ms: u64,
    /// Addresses `pay` may send to.
    pub payees: Vec<Address>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AgentNotAuthorized = 1,
    InvalidAmount = 2,
    InvalidPolicy = 3,
    ExceedsSpendLimit = 4,
    CooldownActive = 5,
    Overflow = 6,
    OracleUnavailable = 7,
    OracleStale = 8,
    SwapFailed = 9,
    InvalidConfig = 10,
    PayeeNotAllowed = 11,
}

// ------------------------------------------------------------------ events

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicySet {
    #[topic]
    pub agent: Address,
    pub max_spend: i128,
    pub cooldown_ms: u64,
    pub payees: Vec<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub token: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRevoked {
    #[topic]
    pub agent: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnershipTransferred {
    #[topic]
    pub previous: Address,
    #[topic]
    pub owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPayment {
    #[topic]
    pub agent: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
    pub spent: i128,
    pub timestamp_ms: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentSwap {
    #[topic]
    pub agent: Address,
    pub amount_in: i128,
    pub amount_out: i128,
    pub min_out: i128,
    pub oracle_price: i128,
    pub oracle_timestamp: u64,
    pub spent: i128,
    pub timestamp_ms: u64,
}

// ------------------------------------------------------------------ helpers

#[contract]
pub struct PolicyGuard;

fn now_ms(env: &Env) -> Result<u64, Error> {
    env.ledger()
        .timestamp()
        .checked_mul(1000)
        .ok_or(Error::Overflow)
}

fn owner(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Owner).unwrap()
}

fn config(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn load_policy(env: &Env, agent: &Address) -> Result<AgentPolicy, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Policy(agent.clone()))
        .ok_or(Error::AgentNotAuthorized)
}

fn save_policy(env: &Env, agent: &Address, policy: &AgentPolicy) {
    let key = DataKey::Policy(agent.clone());
    env.storage().persistent().set(&key, policy);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    bump_instance(env);
}

fn check_cooldown(last_ms: u64, cooldown_ms: u64, now: u64) -> Result<(), Error> {
    if last_ms != 0 {
        let ready_at = last_ms.checked_add(cooldown_ms).ok_or(Error::Overflow)?;
        if now < ready_at {
            return Err(Error::CooldownActive);
        }
    }
    Ok(())
}

fn add_spend(policy: &AgentPolicy, amount: i128) -> Result<i128, Error> {
    let new_spent = policy.spent.checked_add(amount).ok_or(Error::Overflow)?;
    if new_spent > policy.max_spend {
        return Err(Error::ExceedsSpendLimit);
    }
    Ok(new_spent)
}

// ------------------------------------------------------------------ contract

#[contractimpl]
impl PolicyGuard {
    pub fn __constructor(env: Env, owner: Address, config: Config) -> Result<(), Error> {
        if config.max_slippage_bps as i128 >= BPS || config.max_oracle_age_s == 0 {
            return Err(Error::InvalidConfig);
        }
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance(&env);
        Ok(())
    }

    // ---------------------------------------------------------- owner

    /// Grant (or re-grant) an agent a policy. Starts a fresh session.
    /// `payees` is the complete list of addresses `pay` may send to.
    pub fn set_policy(
        env: Env,
        agent: Address,
        max_spend: i128,
        cooldown_ms: u64,
        payees: Vec<Address>,
    ) -> Result<(), Error> {
        owner(&env).require_auth();
        if max_spend <= 0 || payees.len() > MAX_PAYEES {
            return Err(Error::InvalidPolicy);
        }
        let policy = AgentPolicy {
            max_spend,
            cooldown_ms,
            spent: 0,
            last_payment_ms: 0,
            last_swap_ms: 0,
            payees: payees.clone(),
        };
        save_policy(&env, &agent, &policy);
        PolicySet {
            agent,
            max_spend,
            cooldown_ms,
            payees,
        }
        .publish(&env);
        Ok(())
    }

    /// Move any token out of the vault (XLM, swap proceeds, stray deposits).
    pub fn withdraw(env: Env, token: Address, to: Address, amount: i128) -> Result<(), Error> {
        owner(&env).require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        token::TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
        bump_instance(&env);
        Withdrawn { token, to, amount }.publish(&env);
        Ok(())
    }

    pub fn revoke(env: Env, agent: Address) {
        owner(&env).require_auth();
        env.storage()
            .persistent()
            .remove(&DataKey::Policy(agent.clone()));
        bump_instance(&env);
        AgentRevoked { agent }.publish(&env);
    }

    /// Hand the vault to a new owner (e.g. a passkey smart account).
    pub fn transfer_ownership(env: Env, new_owner: Address) {
        let previous = owner(&env);
        previous.require_auth();
        env.storage().instance().set(&DataKey::Owner, &new_owner);
        bump_instance(&env);
        OwnershipTransferred {
            previous,
            owner: new_owner,
        }
        .publish(&env);
    }

    // ---------------------------------------------------------- agent

    /// x402 micro-payment from the vault to `to`.
    pub fn pay(env: Env, agent: Address, to: Address, amount: i128) -> Result<i128, Error> {
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut policy = load_policy(&env, &agent)?;
        if !policy.payees.contains(&to) {
            return Err(Error::PayeeNotAllowed);
        }
        let now = now_ms(&env)?;
        check_cooldown(policy.last_payment_ms, policy.cooldown_ms, now)?;
        let new_spent = add_spend(&policy, amount)?;

        policy.spent = new_spent;
        policy.last_payment_ms = now;
        save_policy(&env, &agent, &policy);

        let cfg = config(&env);
        token::TokenClient::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );

        AgentPayment {
            agent,
            to,
            amount,
            spent: new_spent,
            timestamp_ms: now,
        }
        .publish(&env);
        Ok(new_spent)
    }

    /// Oracle-guarded swap of `amount_in` vault tokens into the quote token.
    /// `min_out` is the agent's own floor; the contract raises it to the
    /// oracle-implied floor if that is higher. Returns the amount received.
    pub fn swap(env: Env, agent: Address, amount_in: i128, min_out: i128) -> Result<i128, Error> {
        agent.require_auth();
        if amount_in <= 0 || min_out < 0 {
            return Err(Error::InvalidAmount);
        }
        let mut policy = load_policy(&env, &agent)?;
        let now = now_ms(&env)?;
        check_cooldown(policy.last_swap_ms, policy.cooldown_ms, now)?;
        let new_spent = add_spend(&policy, amount_in)?;

        let cfg = config(&env);

        // ---- oracle: fresh price required
        let oracle = OracleClient::new(&env, &cfg.oracle);
        let price = match oracle.try_lastprice(&Asset::Other(cfg.oracle_symbol.clone())) {
            Ok(Ok(Some(p))) => p,
            _ => return Err(Error::OracleUnavailable),
        };
        let decimals = match oracle.try_decimals() {
            Ok(Ok(d)) => d,
            _ => return Err(Error::OracleUnavailable),
        };
        // Reflector reports seconds; tolerate ms-based deployments too.
        let price_ts = if price.timestamp > 10_000_000_000 {
            price.timestamp / 1000
        } else {
            price.timestamp
        };
        let now_s = env.ledger().timestamp();
        if price.price <= 0 || now_s.saturating_sub(price_ts) > cfg.max_oracle_age_s {
            return Err(Error::OracleStale);
        }

        // ---- oracle-implied floor (both tokens use 7 decimals)
        let scale = 10i128.checked_pow(decimals).ok_or(Error::Overflow)?;
        let expected = amount_in.checked_mul(price.price).ok_or(Error::Overflow)? / scale;
        let oracle_floor = expected
            .checked_mul(BPS - cfg.max_slippage_bps as i128)
            .ok_or(Error::Overflow)?
            / BPS;
        let floor = if min_out > oracle_floor {
            min_out
        } else {
            oracle_floor
        };

        // ---- effects before interaction
        policy.spent = new_spent;
        policy.last_swap_ms = now;
        save_policy(&env, &agent, &policy);

        // ---- interaction: router pulls `amount_in` from this vault into the
        // pair, so pre-authorize exactly that nested transfer.
        let router = RouterClient::new(&env, &cfg.router);
        let vault = env.current_contract_address();
        let pair = match router.try_router_pair_for(&cfg.token, &cfg.quote_token) {
            Ok(Ok(p)) => p,
            _ => return Err(Error::SwapFailed),
        };
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: cfg.token.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args: (vault.clone(), pair, amount_in).into_val(&env),
                },
                sub_invocations: vec![&env],
            }),
        ]);
        let amounts = match router.try_swap_exact_tokens_for_tokens(
            &amount_in,
            &floor,
            &vec![&env, cfg.token.clone(), cfg.quote_token.clone()],
            &vault,
            &(now_s + SWAP_DEADLINE_S),
        ) {
            Ok(Ok(a)) => a,
            _ => return Err(Error::SwapFailed),
        };
        let amount_out = amounts.last().ok_or(Error::SwapFailed)?;

        AgentSwap {
            agent,
            amount_in,
            amount_out,
            min_out: floor,
            oracle_price: price.price,
            oracle_timestamp: price_ts,
            spent: new_spent,
            timestamp_ms: now,
        }
        .publish(&env);
        Ok(amount_out)
    }

    // ---------------------------------------------------------- views

    pub fn get_policy(env: Env, agent: Address) -> Option<AgentPolicy> {
        env.storage().persistent().get(&DataKey::Policy(agent))
    }

    pub fn remaining(env: Env, agent: Address) -> i128 {
        Self::get_policy(env, agent)
            .map(|p| p.max_spend - p.spent)
            .unwrap_or(0)
    }

    pub fn owner(env: Env) -> Address {
        owner(&env)
    }

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    pub fn version() -> u32 {
        3
    }
}

#[cfg(test)]
mod test;
