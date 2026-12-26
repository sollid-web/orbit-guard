#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    Address, Env, IntoVal, Symbol, Vec, contract, contractimpl, contracttype,
    testutils::{
        Address as _, AuthorizedFunction, AuthorizedInvocation, Ledger, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    vec,
};

const UNIT: i128 = 10_000_000; // 7 decimals
const START_TS: u64 = 1_700_000_000; // seconds
const ORACLE_DECIMALS: u32 = 14;
/// 0.115 USD per XLM at 14 decimals.
const ORACLE_PRICE: i128 = 11_500_000_000_000;
/// Pool pays 0.1149 quote per XLM (7 decimals) — within 3 % of the oracle.
const FAIR_RATE: i128 = 1_149_000;

// ------------------------------------------------------------------ mocks

#[contracttype]
enum MockKey {
    Price,
    Pair,
    Rate,
}

#[contract]
pub struct MockOracle;

#[contractimpl]
impl MockOracle {
    pub fn set(env: Env, price: i128, timestamp: u64) {
        env.storage()
            .instance()
            .set(&MockKey::Price, &PriceData { price, timestamp });
    }
    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        env.storage().instance().get(&MockKey::Price)
    }
    pub fn decimals(_env: Env) -> u32 {
        ORACLE_DECIMALS
    }
}

/// Mirrors Soroswap's router: `to.require_auth()`, then pulls `amount_in`
/// from `to` into the pair with a nested token transfer.
#[contract]
pub struct MockRouter;

#[contractimpl]
impl MockRouter {
    pub fn init(env: Env, pair: Address, rate: i128) {
        env.storage().instance().set(&MockKey::Pair, &pair);
        env.storage().instance().set(&MockKey::Rate, &rate);
    }
    pub fn router_pair_for(env: Env, _token_a: Address, _token_b: Address) -> Address {
        env.storage().instance().get(&MockKey::Pair).unwrap()
    }
    pub fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        _deadline: u64,
    ) -> Vec<i128> {
        to.require_auth();
        let rate: i128 = env.storage().instance().get(&MockKey::Rate).unwrap();
        let out = amount_in * rate / UNIT;
        if out < amount_out_min {
            panic!("InsufficientOutputAmount");
        }
        let pair: Address = env.storage().instance().get(&MockKey::Pair).unwrap();
        TokenClient::new(&env, &path.get(0).unwrap()).transfer(&to, &pair, &amount_in);
        TokenClient::new(&env, &path.get(1).unwrap()).transfer(
            &env.current_contract_address(),
            &to,
            &out,
        );
        vec![&env, amount_in, out]
    }
}

// ------------------------------------------------------------------ setup

struct Setup<'a> {
    env: Env,
    owner: Address,
    agent: Address,
    merchant: Address,
    pair: Address,
    guard: PolicyGuardClient<'a>,
    xlm: TokenClient<'a>,
    usdc: TokenClient<'a>,
    oracle: MockOracleClient<'a>,
    router: MockRouterClient<'a>,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START_TS);

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let pair = Address::generate(&env);

    let xlm_sac = env.register_stellar_asset_contract_v2(owner.clone());
    let usdc_sac = env.register_stellar_asset_contract_v2(owner.clone());

    let oracle_id = env.register(MockOracle, ());
    let oracle = MockOracleClient::new(&env, &oracle_id);
    oracle.set(&ORACLE_PRICE, &(START_TS - 100));

    let router_id = env.register(MockRouter, ());
    let router = MockRouterClient::new(&env, &router_id);
    router.init(&pair, &FAIR_RATE);
    StellarAssetClient::new(&env, &usdc_sac.address()).mint(&router_id, &(1_000 * UNIT));

    let cfg = Config {
        token: xlm_sac.address(),
        router: router_id,
        quote_token: usdc_sac.address(),
        oracle: oracle_id,
        oracle_symbol: Symbol::new(&env, "XLM"),
        max_slippage_bps: 300,
        max_oracle_age_s: 900,
    };
    let guard_id = env.register(PolicyGuard, (owner.clone(), cfg));
    StellarAssetClient::new(&env, &xlm_sac.address()).mint(&guard_id, &(100 * UNIT));

    // Policy: max 5 XLM per session, 10 000 ms cooldown.
    let guard = PolicyGuardClient::new(&env, &guard_id);
    guard.set_policy(&agent, &(5 * UNIT), &10_000, &vec![&env, merchant.clone()]);

    Setup {
        xlm: TokenClient::new(&env, &xlm_sac.address()),
        usdc: TokenClient::new(&env, &usdc_sac.address()),
        env,
        owner,
        agent,
        merchant,
        pair,
        guard,
        oracle,
        router,
    }
}

// ------------------------------------------------------------------ pay

#[test]
fn valid_payment_within_policy_succeeds() {
    let s = setup();
    let spent = s.guard.pay(&s.agent, &s.merchant, &UNIT);

    // auths() reflects only the latest invocation, so check it first.
    assert_eq!(
        s.env.auths()[0],
        (
            s.agent.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.guard.address.clone(),
                    Symbol::new(&s.env, "pay"),
                    (s.agent.clone(), s.merchant.clone(), UNIT).into_val(&s.env),
                )),
                sub_invocations: std::vec![],
            }
        )
    );
    assert_eq!(spent, UNIT);
    assert_eq!(s.xlm.balance(&s.merchant), UNIT);
    assert_eq!(s.xlm.balance(&s.guard.address), 99 * UNIT);
    assert_eq!(s.guard.remaining(&s.agent), 4 * UNIT);
    assert_eq!(
        s.guard.get_policy(&s.agent).unwrap().last_payment_ms,
        START_TS * 1000
    );
}

#[test]
fn over_limit_payment_reverts() {
    let s = setup();
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.merchant, &(6 * UNIT)),
        Err(Ok(Error::ExceedsSpendLimit))
    );
    s.guard.pay(&s.agent, &s.merchant, &(3 * UNIT));
    s.env.ledger().set_timestamp(START_TS + 60);
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.merchant, &(3 * UNIT)),
        Err(Ok(Error::ExceedsSpendLimit))
    );
    assert_eq!(s.xlm.balance(&s.merchant), 3 * UNIT);
    assert_eq!(s.guard.remaining(&s.agent), 2 * UNIT);
}

#[test]
fn too_frequent_payment_reverts_until_cooldown_elapses() {
    let s = setup();
    s.guard.pay(&s.agent, &s.merchant, &UNIT);
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.merchant, &UNIT),
        Err(Ok(Error::CooldownActive))
    );
    s.env.ledger().set_timestamp(START_TS + 9);
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.merchant, &UNIT),
        Err(Ok(Error::CooldownActive))
    );
    assert_eq!(s.xlm.balance(&s.merchant), UNIT);
    s.env.ledger().set_timestamp(START_TS + 10);
    assert_eq!(s.guard.pay(&s.agent, &s.merchant, &UNIT), 2 * UNIT);
}

#[test]
fn unauthorized_or_revoked_agent_is_rejected() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.guard.try_pay(&stranger, &s.merchant, &UNIT),
        Err(Ok(Error::AgentNotAuthorized))
    );
    s.guard.revoke(&s.agent);
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.merchant, &UNIT),
        Err(Ok(Error::AgentNotAuthorized))
    );
    assert_eq!(
        s.guard.try_swap(&s.agent, &UNIT, &0),
        Err(Ok(Error::AgentNotAuthorized))
    );
    assert_eq!(s.xlm.balance(&s.merchant), 0);
}

#[test]
fn set_policy_requires_owner_and_resets_session() {
    let s = setup();
    s.guard.pay(&s.agent, &s.merchant, &(5 * UNIT));
    assert_eq!(s.guard.remaining(&s.agent), 0);

    let payees = vec![&s.env, s.merchant.clone()];
    s.guard.set_policy(&s.agent, &(2 * UNIT), &500, &payees);
    assert_eq!(s.env.auths()[0].0, s.owner);
    assert_eq!(s.guard.remaining(&s.agent), 2 * UNIT);
    assert_eq!(
        s.guard.try_set_policy(&s.agent, &0, &500, &payees),
        Err(Ok(Error::InvalidPolicy))
    );
}

#[test]
fn set_policy_without_owner_auth_fails() {
    let s = setup();
    s.env.set_auths(&[]);
    assert!(
        s.guard
            .try_set_policy(&s.agent, &(100 * UNIT), &0, &vec![&s.env, s.agent.clone()])
            .is_err()
    );
    assert!(s.guard.try_revoke(&s.agent).is_err());
    assert!(
        s.guard
            .try_withdraw(&s.xlm.address, &s.agent, &UNIT)
            .is_err()
    );
}

#[test]
fn non_positive_amount_rejected() {
    let s = setup();
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.merchant, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.guard.try_swap(&s.agent, &-1, &0),
        Err(Ok(Error::InvalidAmount))
    );
}

// ------------------------------------------------------------------ swap

#[test]
fn swap_executes_with_oracle_floor_and_real_contract_auth() {
    let s = setup();
    let amount_in = 5 * UNIT / 10; // 0.5 XLM

    // Strict auth: only the agent's signature on `swap` is mocked. The nested
    // router -> token.transfer(vault, pair, amount) must be authorized by the
    // vault itself via authorize_as_current_contract.
    s.env.mock_auths(&[MockAuth {
        address: &s.agent,
        invoke: &MockAuthInvoke {
            contract: &s.guard.address,
            fn_name: "swap",
            args: (s.agent.clone(), amount_in, 0i128).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    let out = s.guard.swap(&s.agent, &amount_in, &0);

    assert_eq!(out, amount_in * FAIR_RATE / UNIT); // 574 500
    assert_eq!(s.usdc.balance(&s.guard.address), out); // proceeds stay in vault
    assert_eq!(s.xlm.balance(&s.pair), amount_in);
    assert_eq!(s.xlm.balance(&s.guard.address), 100 * UNIT - amount_in);
    let p = s.guard.get_policy(&s.agent).unwrap();
    assert_eq!(p.spent, amount_in);
    assert_eq!(p.last_swap_ms, START_TS * 1000);
    assert_eq!(p.last_payment_ms, 0);
}

#[test]
fn swap_rejected_when_pool_is_below_oracle_floor() {
    let s = setup();
    // Pool pays 0.10 per XLM: 13 % under the oracle, beyond the 3 % tolerance.
    s.router.init(&s.pair, &1_000_000);
    assert_eq!(
        s.guard.try_swap(&s.agent, &(5 * UNIT / 10), &0),
        Err(Ok(Error::SwapFailed))
    );
    assert_eq!(s.xlm.balance(&s.guard.address), 100 * UNIT);
    assert_eq!(s.guard.remaining(&s.agent), 5 * UNIT);
}

#[test]
fn swap_rejected_when_oracle_is_stale_or_missing() {
    let s = setup();
    s.oracle.set(&ORACLE_PRICE, &(START_TS - 901));
    assert_eq!(
        s.guard.try_swap(&s.agent, &UNIT, &0),
        Err(Ok(Error::OracleStale))
    );
    // Millisecond timestamps are normalised to seconds.
    s.oracle.set(&ORACLE_PRICE, &((START_TS - 10) * 1000));
    assert!(s.guard.try_swap(&s.agent, &UNIT, &0).is_ok());
}

#[test]
fn swap_counts_toward_cap_and_has_its_own_cooldown() {
    let s = setup();
    // A payment does not block a swap (independent cooldowns)...
    s.guard.pay(&s.agent, &s.merchant, &(2 * UNIT));
    s.guard.swap(&s.agent, &(2 * UNIT), &0);
    // ...but a second swap inside the cooldown is rejected.
    assert_eq!(
        s.guard.try_swap(&s.agent, &(UNIT / 10), &0),
        Err(Ok(Error::CooldownActive))
    );
    // After the cooldown, the shared cap (2 + 2 of 5 spent) still applies.
    s.env.ledger().set_timestamp(START_TS + 10);
    assert_eq!(
        s.guard.try_swap(&s.agent, &(2 * UNIT), &0),
        Err(Ok(Error::ExceedsSpendLimit))
    );
    assert_eq!(s.guard.remaining(&s.agent), UNIT);
}

#[test]
fn agent_floor_above_oracle_floor_is_respected() {
    let s = setup();
    // The agent asks for more than the pool gives: router refuses.
    assert_eq!(
        s.guard.try_swap(&s.agent, &UNIT, &(UNIT / 5)),
        Err(Ok(Error::SwapFailed))
    );
}

// ------------------------------------------------------------------ ownership

#[test]
fn transfer_ownership_moves_control() {
    let s = setup();
    let passkey_account = Address::generate(&s.env);
    s.guard.transfer_ownership(&passkey_account);
    assert_eq!(s.env.auths()[0].0, s.owner);
    assert_eq!(s.guard.owner(), passkey_account);

    s.guard
        .set_policy(&s.agent, &UNIT, &0, &vec![&s.env, s.merchant.clone()]);
    assert_eq!(s.env.auths()[0].0, passkey_account);
}

// ------------------------------------------------------------------ payees

#[test]
fn payment_to_unlisted_payee_reverts() {
    let s = setup();
    let attacker = Address::generate(&s.env);
    assert_eq!(
        s.guard.try_pay(&s.agent, &attacker, &UNIT),
        Err(Ok(Error::PayeeNotAllowed))
    );
    assert_eq!(s.xlm.balance(&attacker), 0);
    // A rejected payment consumes neither budget nor cooldown.
    assert_eq!(s.guard.remaining(&s.agent), 5 * UNIT);
    assert_eq!(s.guard.pay(&s.agent, &s.merchant, &UNIT), UNIT);
}

#[test]
fn empty_payee_list_allows_swap_but_not_pay() {
    let s = setup();
    s.guard
        .set_policy(&s.agent, &(5 * UNIT), &0, &Vec::new(&s.env));
    assert_eq!(
        s.guard.try_pay(&s.agent, &s.merchant, &UNIT),
        Err(Ok(Error::PayeeNotAllowed))
    );
    assert!(s.guard.try_swap(&s.agent, &UNIT, &0).is_ok());
}

#[test]
fn too_many_payees_rejected() {
    let s = setup();
    let mut payees = Vec::new(&s.env);
    for _ in 0..=MAX_PAYEES {
        payees.push_back(Address::generate(&s.env));
    }
    assert_eq!(
        s.guard.try_set_policy(&s.agent, &UNIT, &0, &payees),
        Err(Ok(Error::InvalidPolicy))
    );
}

// ------------------------------------------------------------------ withdraw

#[test]
fn owner_withdraws_vault_xlm_and_swap_proceeds() {
    let s = setup();
    let out = s.guard.swap(&s.agent, &UNIT, &0);
    assert!(out > 0);

    s.guard.withdraw(&s.usdc.address, &s.owner, &out);
    assert_eq!(
        s.env.auths()[0],
        (
            s.owner.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.guard.address.clone(),
                    Symbol::new(&s.env, "withdraw"),
                    (s.usdc.address.clone(), s.owner.clone(), out).into_val(&s.env),
                )),
                sub_invocations: std::vec![],
            }
        )
    );
    assert_eq!(s.usdc.balance(&s.owner), out);
    assert_eq!(s.usdc.balance(&s.guard.address), 0);

    s.guard.withdraw(&s.xlm.address, &s.owner, &(10 * UNIT));
    assert_eq!(
        s.xlm.balance(&s.guard.address),
        100 * UNIT - UNIT - 10 * UNIT
    );
    assert_eq!(
        s.guard.try_withdraw(&s.xlm.address, &s.owner, &0),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn version_is_3() {
    let s = setup();
    assert_eq!(s.guard.version(), 3);
}

/// An owner can run their own agent next to another one: neither can use the other's allowance.
#[test]
fn each_agent_has_its_own_limit_cooldown_and_wallets() {
    let s = setup();
    let own = Address::generate(&s.env);
    let supplier = Address::generate(&s.env);
    s.guard
        .set_policy(&own, &(2 * UNIT), &10_000, &vec![&s.env, supplier.clone()]);

    s.guard.pay(&s.agent, &s.merchant, &(5 * UNIT));
    assert_eq!(s.guard.remaining(&own), 2 * UNIT);
    assert_eq!(s.guard.pay(&own, &supplier, &UNIT), UNIT);
    assert_eq!(
        s.guard.try_pay(&own, &s.merchant, &UNIT),
        Err(Ok(Error::PayeeNotAllowed))
    );

    s.guard.revoke(&s.agent);
    assert_eq!(s.guard.remaining(&own), UNIT);
}
