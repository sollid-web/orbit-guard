//! OrbitGuard SignedVault: money an AI agent can only spend the way its owner signed.
//!
//! The owner (a wallet or a passkey smart account) signs each payment first: which agent, which
//! wallet, how much, what for, until when, and how often. The signature covers all of it, because
//! it is the authorization of this exact `sign_payment` call.
//!
//! The agent has one function, `pay(id)`. It takes the number of a signed payment and nothing
//! else, so there is no argument in which a hijacked agent could name a wallet or an amount.
//!
//! What this gives: apart from the owner's own `withdraw`, no money leaves without the owner's
//! signature on that exact payment. What it can't give: protection from an owner who signs a bad
//! payment or loses their key, or from a shop that doesn't deliver.
//!
//! Tested, not audited. Testnet only.
#![no_std]

use soroban_sdk::{
    Address, Env, String, Vec, contract, contracterror, contractevent, contractimpl, contracttype,
    token,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 60 * DAY_IN_LEDGERS;
const TTL_EXTEND_TO: u32 = 120 * DAY_IN_LEDGERS;

/// Longest a signed payment may stay open.
pub const MAX_LIFETIME_S: u64 = 366 * 86_400;
/// Shortest gap between two uses of a repeating payment.
pub const MIN_INTERVAL_S: u64 = 60;
pub const MAX_USES: u32 = 366;
/// Longest `note`, in bytes.
pub const MAX_NOTE: u32 = 140;
/// Most payments `payments` returns at once.
pub const MAX_PAGE: u64 = 20;

// ------------------------------------------------------------------ state

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Token,
    /// Number of the newest signed payment. The first one is 1.
    Last,
    /// Payments below this number were stopped by `cancel_all` or a change of owner.
    FirstOpen,
    Payment(u64),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub id: u64,
    pub agent: Address,
    pub to: Address,
    /// Per use, in token base units.
    pub amount: i128,
    /// What it is for, in the owner's words. Public, like everything here.
    pub note: String,
    /// Ledger time (seconds) from which it no longer works.
    pub expires_at: u64,
    pub uses_left: u32,
    /// Least time between two uses, in seconds. 0 for a single payment.
    pub every_s: u64,
    /// Ledger time (seconds) of the last use; 0 = never.
    pub last_paid: u64,
    pub cancelled: bool,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The owner never signed a payment with this number in this vault.
    NotSigned = 1,
    Cancelled = 2,
    Expired = 3,
    AlreadyUsed = 4,
    TooSoon = 5,
    InvalidTerms = 6,
    InvalidAmount = 7,
}

// ------------------------------------------------------------------ events

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentSigned {
    #[topic]
    pub agent: Address,
    #[topic]
    pub to: Address,
    pub id: u64,
    pub amount: i128,
    pub note: String,
    pub expires_at: u64,
    pub uses: u32,
    pub every_s: u64,
}

/// Same name and topics as PolicyGuard's event, so a paid API can check either vault.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPayment {
    #[topic]
    pub agent: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
    pub id: u64,
    pub uses_left: u32,
    pub timestamp_ms: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentCancelled {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllCancelled {
    /// Every payment below this number is stopped.
    pub below: u64,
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
pub struct OwnershipTransferred {
    #[topic]
    pub previous: Address,
    #[topic]
    pub owner: Address,
}

// ------------------------------------------------------------------ helpers

fn owner(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Owner).unwrap()
}

fn number(env: &Env, key: &DataKey) -> u64 {
    env.storage().instance().get(key).unwrap_or(0)
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn load(env: &Env, id: u64) -> Option<Payment> {
    let mut p: Payment = env.storage().persistent().get(&DataKey::Payment(id))?;
    p.cancelled |= id < number(env, &DataKey::FirstOpen);
    Some(p)
}

fn save(env: &Env, p: &Payment) {
    let key = DataKey::Payment(p.id);
    env.storage().persistent().set(&key, p);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    bump_instance(env);
}

fn stop_all(env: &Env) {
    let below = number(env, &DataKey::Last) + 1;
    env.storage().instance().set(&DataKey::FirstOpen, &below);
    bump_instance(env);
    AllCancelled { below }.publish(env);
}

// ------------------------------------------------------------------ contract

#[contract]
pub struct SignedVault;

#[contractimpl]
impl SignedVault {
    pub fn __constructor(env: Env, owner: Address, token: Address) {
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Token, &token);
        bump_instance(&env);
    }

    // ---------------------------------------------------------- owner

    /// Sign one exact payment and return its number. Moves no money.
    /// A single payment has `uses` 1 and `every_s` 0. A repeating one always goes to the same
    /// wallet for the same amount, at most once per `every_s`.
    #[allow(clippy::too_many_arguments)]
    pub fn sign_payment(
        env: Env,
        agent: Address,
        to: Address,
        amount: i128,
        note: String,
        expires_at: u64,
        uses: u32,
        every_s: u64,
    ) -> Result<u64, Error> {
        owner(&env).require_auth();
        let now = env.ledger().timestamp();
        let repeats_ok = if uses == 1 {
            every_s == 0
        } else {
            uses <= MAX_USES && every_s >= MIN_INTERVAL_S
        };
        if amount <= 0
            || uses == 0
            || !repeats_ok
            || note.is_empty()
            || note.len() > MAX_NOTE
            || expires_at <= now
            || expires_at - now > MAX_LIFETIME_S
            || to == env.current_contract_address()
        {
            return Err(Error::InvalidTerms);
        }
        let id = number(&env, &DataKey::Last) + 1;
        env.storage().instance().set(&DataKey::Last, &id);
        save(
            &env,
            &Payment {
                id,
                agent: agent.clone(),
                to: to.clone(),
                amount,
                note: note.clone(),
                expires_at,
                uses_left: uses,
                every_s,
                last_paid: 0,
                cancelled: false,
            },
        );
        PaymentSigned {
            agent,
            to,
            id,
            amount,
            note,
            expires_at,
            uses,
            every_s,
        }
        .publish(&env);
        Ok(id)
    }

    /// Stop one signed payment for good.
    pub fn cancel(env: Env, id: u64) -> Result<(), Error> {
        owner(&env).require_auth();
        let mut p = load(&env, id).ok_or(Error::NotSigned)?;
        if p.uses_left == 0 {
            return Err(Error::AlreadyUsed);
        }
        p.cancelled = true;
        save(&env, &p);
        PaymentCancelled { id }.publish(&env);
        Ok(())
    }

    /// Stop every payment signed so far.
    pub fn cancel_all(env: Env) {
        owner(&env).require_auth();
        stop_all(&env);
    }

    /// Take any token out of the vault.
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

    /// Hand the vault to a new owner. The old owner's signed payments stop working.
    pub fn transfer_ownership(env: Env, new_owner: Address) {
        let previous = owner(&env);
        previous.require_auth();
        env.storage().instance().set(&DataKey::Owner, &new_owner);
        stop_all(&env);
        OwnershipTransferred {
            previous,
            owner: new_owner,
        }
        .publish(&env);
    }

    // ---------------------------------------------------------- agent

    /// Make signed payment number `id`. Needs the signature of the agent it was signed for.
    /// Returns how many uses are left.
    pub fn pay(env: Env, id: u64) -> Result<u32, Error> {
        let mut p = load(&env, id).ok_or(Error::NotSigned)?;
        p.agent.require_auth();
        let now = env.ledger().timestamp();
        if p.cancelled {
            return Err(Error::Cancelled);
        }
        if p.uses_left == 0 {
            return Err(Error::AlreadyUsed);
        }
        if now >= p.expires_at {
            return Err(Error::Expired);
        }
        if p.last_paid != 0 && now - p.last_paid < p.every_s {
            return Err(Error::TooSoon);
        }

        p.uses_left -= 1;
        p.last_paid = now;
        save(&env, &p);

        let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            &p.to,
            &p.amount,
        );
        AgentPayment {
            agent: p.agent,
            to: p.to,
            amount: p.amount,
            id,
            uses_left: p.uses_left,
            timestamp_ms: now * 1000,
        }
        .publish(&env);
        Ok(p.uses_left)
    }

    // ---------------------------------------------------------- views

    pub fn get_payment(env: Env, id: u64) -> Option<Payment> {
        load(&env, id)
    }

    /// Up to `limit` payments, oldest first, starting at number `from`.
    pub fn payments(env: Env, from: u64, limit: u64) -> Vec<Payment> {
        let from = from.max(1);
        let end = (number(&env, &DataKey::Last) + 1).min(from.saturating_add(limit.min(MAX_PAGE)));
        let mut out = Vec::new(&env);
        for id in from..end {
            if let Some(p) = load(&env, id) {
                out.push_back(p);
            }
        }
        out
    }

    /// How many payments the owner has signed so far. Also the newest one's number.
    pub fn count(env: Env) -> u64 {
        number(&env, &DataKey::Last)
    }

    pub fn owner(env: Env) -> Address {
        owner(&env)
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn version() -> u32 {
        4
    }
}

#[cfg(test)]
mod test;
