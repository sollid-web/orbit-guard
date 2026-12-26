#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    Address, Env, IntoVal, String, Val, Vec,
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
};

const UNIT: i128 = 10_000_000; // 7 decimals
const START: u64 = 1_700_000_000; // seconds
const HOUR: u64 = 3_600;
const FUNDS: i128 = 100 * UNIT;

struct Setup<'a> {
    env: Env,
    owner: Address,
    agent: Address,
    shop: Address,
    thief: Address,
    vault: SignedVaultClient<'a>,
    xlm: TokenClient<'a>,
}

fn new_vault(env: &Env, owner: &Address, token: &Address) -> SignedVaultClient<'static> {
    let id = env.register(SignedVault, (owner.clone(), token.clone()));
    StellarAssetClient::new(env, token).mint(&id, &FUNDS);
    SignedVaultClient::new(env, &id)
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let owner = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    Setup {
        vault: new_vault(&env, &owner, &token),
        xlm: TokenClient::new(&env, &token),
        agent: Address::generate(&env),
        shop: Address::generate(&env),
        thief: Address::generate(&env),
        owner,
        env,
    }
}

impl Setup<'_> {
    fn note(&self) -> String {
        String::from_str(&self.env, "1 price report")
    }
    /// The owner signs one payment of 1 XLM to the shop, good for an hour.
    fn sign_one(&self) -> u64 {
        self.vault.sign_payment(
            &self.agent,
            &self.shop,
            &UNIT,
            &self.note(),
            &(START + HOUR),
            &1,
            &0,
        )
    }
    /// From now on only `who` signs, and only this one call.
    fn only(&self, who: &Address, fn_name: &'static str, args: Vec<Val>) {
        self.env.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.vault.address,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
    }
    fn balance(&self) -> i128 {
        self.xlm.balance(&self.vault.address)
    }
}

// ------------------------------------------------------------------ normal use

#[test]
fn a_signed_payment_goes_exactly_where_the_owner_signed() {
    let s = setup();
    let id = s.sign_one();
    assert_eq!(s.balance(), FUNDS, "signing moves nothing");
    assert_eq!(s.vault.pay(&id), 0);
    // Read before any other call: it is about the last one only.
    let signers: std::vec::Vec<_> = s.env.auths().iter().map(|a| a.0.clone()).collect();
    assert_eq!(signers, [s.agent.clone()]);
    assert_eq!(s.xlm.balance(&s.shop), UNIT);
    assert_eq!(s.balance(), FUNDS - UNIT);
}

#[test]
fn a_repeating_payment_keeps_its_terms_and_its_interval() {
    let s = setup();
    let id = s.vault.sign_payment(
        &s.agent,
        &s.shop,
        &UNIT,
        &s.note(),
        &(START + 10 * HOUR),
        &3,
        &HOUR,
    );
    assert_eq!(s.vault.pay(&id), 2);
    assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::TooSoon)));
    s.env.ledger().set_timestamp(START + HOUR - 1);
    assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::TooSoon)));
    s.env.ledger().set_timestamp(START + HOUR);
    assert_eq!(s.vault.pay(&id), 1);
    s.env.ledger().set_timestamp(START + 2 * HOUR);
    assert_eq!(s.vault.pay(&id), 0);
    s.env.ledger().set_timestamp(START + 3 * HOUR);
    assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::AlreadyUsed)));
    assert_eq!(s.xlm.balance(&s.shop), 3 * UNIT);
}

#[test]
fn the_owner_can_always_take_the_money_out() {
    let s = setup();
    s.vault.withdraw(&s.xlm.address, &s.owner, &FUNDS);
    assert_eq!(s.balance(), 0);
    assert_eq!(s.xlm.balance(&s.owner), FUNDS);
}

// ------------------------------------------------------------------ attacks

#[test]
fn the_same_payment_twice_is_refused() {
    let s = setup();
    let id = s.sign_one();
    s.vault.pay(&id);
    assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::AlreadyUsed)));
    assert_eq!(s.balance(), FUNDS - UNIT);
}

#[test]
fn an_expired_payment_is_refused() {
    let s = setup();
    let id = s.sign_one();
    s.env.ledger().set_timestamp(START + HOUR);
    assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::Expired)));
    assert_eq!(s.balance(), FUNDS);
}

#[test]
fn a_cancelled_payment_is_refused() {
    let s = setup();
    let (first, second) = (s.sign_one(), s.sign_one());
    s.vault.cancel(&first);
    assert_eq!(s.vault.try_pay(&first), Err(Ok(Error::Cancelled)));
    assert_eq!(s.vault.pay(&second), 0, "the other one still works");
    assert_eq!(s.vault.try_cancel(&second), Err(Ok(Error::AlreadyUsed)));
}

#[test]
fn cancel_all_stops_every_open_payment_but_not_later_ones() {
    let s = setup();
    let (first, second) = (s.sign_one(), s.sign_one());
    s.vault.cancel_all();
    for id in [first, second] {
        assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::Cancelled)));
    }
    assert_eq!(s.balance(), FUNDS);
    let third = s.sign_one();
    assert_eq!(s.vault.pay(&third), 0);
}

#[test]
fn a_payment_nobody_signed_does_not_exist() {
    let s = setup();
    let id = s.sign_one();
    for made_up in [id + 1, 0, 999, u64::MAX] {
        assert_eq!(s.vault.try_pay(&made_up), Err(Ok(Error::NotSigned)));
    }
    assert_eq!(s.balance(), FUNDS);
}

/// An approved shop with nothing signed for it gets nothing, even though it was paid before.
#[test]
fn a_shop_that_was_paid_before_gets_nothing_without_a_new_signature() {
    let s = setup();
    let id = s.sign_one();
    s.vault.pay(&id);
    for next in 0..20 {
        assert!(s.vault.try_pay(&next).is_err());
    }
    assert_eq!(s.xlm.balance(&s.shop), UNIT);
}

#[test]
fn a_payment_signed_for_another_vault_does_not_work_here() {
    let s = setup();
    let other = new_vault(&s.env, &s.owner, &s.xlm.address);
    let id = other.sign_payment(&s.agent, &s.shop, &UNIT, &s.note(), &(START + HOUR), &1, &0);
    assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::NotSigned)));
    assert_eq!(s.balance(), FUNDS);
}

/// The agent's key signs whatever a thief wants. None of it is the owner's signature.
#[test]
fn an_agent_cannot_forge_change_or_withdraw_anything() {
    let s = setup();
    let id = s.sign_one();
    let (note, until) = (s.note(), START + HOUR);
    let by_agent = |fn_name, args| s.only(&s.agent, fn_name, args);

    // A forged payment to the thief.
    by_agent(
        "sign_payment",
        (
            s.agent.clone(),
            s.thief.clone(),
            FUNDS,
            note.clone(),
            until,
            1u32,
            0u64,
        )
            .into_val(&s.env),
    );
    assert!(
        s.vault
            .try_sign_payment(&s.agent, &s.thief, &FUNDS, &note, &until, &1, &0)
            .is_err()
    );
    // Straight out of the vault.
    by_agent(
        "withdraw",
        (s.xlm.address.clone(), s.thief.clone(), FUNDS).into_val(&s.env),
    );
    assert!(
        s.vault
            .try_withdraw(&s.xlm.address, &s.thief, &FUNDS)
            .is_err()
    );
    // Becoming the owner.
    by_agent("transfer_ownership", (s.agent.clone(),).into_val(&s.env));
    assert!(s.vault.try_transfer_ownership(&s.agent).is_err());
    // Stopping payments is the owner's too.
    by_agent("cancel", (id,).into_val(&s.env));
    assert!(s.vault.try_cancel(&id).is_err());
    by_agent("cancel_all", ().into_val(&s.env));
    assert!(s.vault.try_cancel_all().is_err());

    assert_eq!(s.balance(), FUNDS);
    assert_eq!(s.xlm.balance(&s.thief), 0);
    assert_eq!(s.vault.owner(), s.owner);
}

#[test]
fn only_the_named_agent_can_use_a_payment() {
    let s = setup();
    let id = s.sign_one();
    s.only(&s.thief, "pay", (id,).into_val(&s.env));
    assert!(s.vault.try_pay(&id).is_err());
    assert_eq!(s.balance(), FUNDS);
    // The same call with the right signature works, so the signature is what stopped it.
    s.only(&s.agent, "pay", (id,).into_val(&s.env));
    assert_eq!(s.vault.pay(&id), 0);
}

#[test]
fn an_old_owners_payments_die_with_a_change_of_owner() {
    let s = setup();
    let id = s.sign_one();
    let new_owner = Address::generate(&s.env);
    s.vault.transfer_ownership(&new_owner);
    assert_eq!(s.vault.owner(), new_owner);
    assert_eq!(s.vault.try_pay(&id), Err(Ok(Error::Cancelled)));
    assert_eq!(s.balance(), FUNDS);
}

/// A payment the vault can't cover fails whole: no money moves and it stays usable.
#[test]
fn an_unfunded_payment_is_not_used_up() {
    let s = setup();
    let id = s.sign_one();
    s.vault.withdraw(&s.xlm.address, &s.owner, &FUNDS);
    assert!(s.vault.try_pay(&id).is_err());
    assert_eq!(s.vault.get_payment(&id).unwrap().uses_left, 1);
}

// ------------------------------------------------------------------ terms

#[test]
fn terms_that_make_no_sense_cannot_be_signed() {
    let s = setup();
    let ok = (UNIT, s.note(), START + HOUR, 1u32, 0u64);
    let sign = |to: &Address, (amount, note, until, uses, every): (i128, String, u64, u32, u64)| {
        s.vault
            .try_sign_payment(&s.agent, to, &amount, &note, &until, &uses, &every)
    };
    let bad = Err(Ok(Error::InvalidTerms));
    let t = |f: fn(&mut (i128, String, u64, u32, u64))| {
        let mut terms = ok.clone();
        f(&mut terms);
        terms
    };
    assert_eq!(sign(&s.shop, t(|x| x.0 = 0)), bad);
    assert_eq!(sign(&s.shop, t(|x| x.0 = -1)), bad);
    assert_eq!(sign(&s.shop, t(|x| x.2 = START)), bad);
    assert_eq!(sign(&s.shop, t(|x| x.2 = START + MAX_LIFETIME_S + 1)), bad);
    assert_eq!(sign(&s.shop, t(|x| x.3 = 0)), bad);
    assert_eq!(
        sign(&s.shop, t(|x| x.4 = HOUR)),
        bad,
        "one use has no interval"
    );
    assert_eq!(
        sign(&s.shop, t(|x| x.3 = 2)),
        bad,
        "repeats need an interval"
    );
    assert_eq!(sign(&s.vault.address, ok.clone()), bad);
    let empty = (UNIT, String::from_str(&s.env, ""), START + HOUR, 1, 0);
    assert_eq!(sign(&s.shop, empty), bad);
    let long = std::string::String::from("x").repeat(MAX_NOTE as usize + 1);
    let long = (UNIT, String::from_str(&s.env, &long), START + HOUR, 1, 0);
    assert_eq!(sign(&s.shop, long), bad);
    assert!(sign(&s.shop, ok).is_ok());
}

#[test]
fn the_list_shows_each_payment_and_its_state() {
    let s = setup();
    let (a, b, c) = (s.sign_one(), s.sign_one(), s.sign_one());
    s.vault.pay(&a);
    s.vault.cancel(&b);
    assert_eq!((a, c, s.vault.count()), (1, 3, 3));
    let list = s.vault.payments(&0, &10);
    assert_eq!(list.len(), 3);
    let states: std::vec::Vec<_> = list
        .iter()
        .map(|p| (p.id, p.uses_left, p.cancelled))
        .collect();
    assert_eq!(states, [(a, 0, false), (b, 1, true), (c, 1, false)]);
    s.vault.cancel_all();
    assert!(s.vault.get_payment(&c).unwrap().cancelled);
    assert_eq!(s.vault.payments(&3, &10).len(), 1);
    assert_eq!(s.vault.payments(&4, &10).len(), 0);
    assert!(s.vault.get_payment(&4).is_none());
}
