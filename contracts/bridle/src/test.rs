#![cfg(test)]

use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token, Address, Env, String,
};

use crate::{Bridle, BridleClient, DataKey, Error};

struct Ctx {
    env: Env,
    contract: Address,
    owner: Address,
    agent: Address,
    merchant: Address,
    token: Address,
}

fn setup(per_tx: i128, window: i128, secs: u64, funding: i128) -> Ctx {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token = sac.address();
    let owner = Address::generate(&env);
    let contract = env.register(
        Bridle,
        (owner.clone(), token.clone(), per_tx, window, secs),
    );
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let client = BridleClient::new(&env, &contract);
    if funding > 0 {
        token::StellarAssetClient::new(&env, &token).mint(&owner, &funding);
        client.deposit(&owner, &funding);
    }
    client.add_agent(&agent, &0, &0);
    client.allow_merchant(&merchant, &0, &0);
    Ctx {
        env,
        contract,
        owner,
        agent,
        merchant,
        token,
    }
}

fn memo(env: &Env, text: &str) -> String {
    String::from_str(env, text)
}

// 1. A payment inside the policy moves funds and leaves one receipt.
#[test]
fn honest_payment_moves_funds_and_makes_receipt() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    let before = token::StellarAssetClient::new(&ctx.env, &ctx.token).balance(&ctx.merchant);

    let receipt = client.pay(&ctx.agent, &ctx.merchant, &30, &memo(&ctx.env, "api call #1182"));

    let after = token::StellarAssetClient::new(&ctx.env, &ctx.token).balance(&ctx.merchant);
    assert_eq!(after - before, 30);
    assert_eq!(receipt.id, 1);
    assert_eq!(receipt.amount, 30);
    assert_eq!(receipt.agent, ctx.agent);
    assert_eq!(receipt.merchant, ctx.merchant);
    assert_eq!(client.receipt_count(), 1);
    assert_eq!(client.total_spent(), 30);
    assert!(client.verify_chain());

    // memo is never stored in the clear, only its hash
    let expected_memo_hash = ctx
        .env
        .crypto()
        .sha256(&memo(&ctx.env, "api call #1182").to_bytes())
        .to_bytes();
    assert_eq!(receipt.memo_hash, expected_memo_hash);
}

// 2. Per-transaction cap is enforced and nothing moves.
#[test]
fn per_tx_cap_blocks_and_keeps_balance() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);

    let result = client.try_pay(&ctx.agent, &ctx.merchant, &101, &memo(&ctx.env, "too big"));

    assert_eq!(result, Err(Ok(Error::PerTxCapExceeded)));
    assert_eq!(token::StellarAssetClient::new(&ctx.env, &ctx.token).balance(&ctx.merchant), 0);
    assert_eq!(client.receipt_count(), 0);
}

// 3. The tightest cap wins: an agent-level cap below the vault cap applies,
//    and a merchant-level cap below both applies too.
#[test]
fn tightest_cap_wins() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    client.add_agent(&ctx.agent, &40, &0);
    client.allow_merchant(&ctx.merchant, &25, &0);

    assert_eq!(
        client.try_pay(&ctx.agent, &ctx.merchant, &30, &memo(&ctx.env, "over merchant cap")),
        Err(Ok(Error::PerTxCapExceeded))
    );
    let receipt = client.pay(&ctx.agent, &ctx.merchant, &25, &memo(&ctx.env, "at the cap"));
    assert_eq!(receipt.amount, 25);
}

// 4. Window cap blocks the payment that would cross it.
#[test]
fn window_cap_blocks() {
    let ctx = setup(100, 100, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);

    client.pay(&ctx.agent, &ctx.merchant, &60, &memo(&ctx.env, "first"));
    assert_eq!(
        client.try_pay(&ctx.agent, &ctx.merchant, &60, &memo(&ctx.env, "would cross")),
        Err(Ok(Error::WindowCapExceeded))
    );
    // 40 left in the window
    client.pay(&ctx.agent, &ctx.merchant, &40, &memo(&ctx.env, "exactly fits"));
    assert_eq!(client.receipt_count(), 2);
}

// 5. A merchant outside the allowlist is refused even when it is otherwise valid.
#[test]
fn merchant_not_allowed_blocks() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    let stranger = Address::generate(&ctx.env);

    assert_eq!(
        client.try_pay(&ctx.agent, &stranger, &10, &memo(&ctx.env, "unlisted")),
        Err(Ok(Error::MerchantNotAllowed))
    );

    client.allow_merchant(&stranger, &0, &0);
    let receipt = client.pay(&ctx.agent, &stranger, &10, &memo(&ctx.env, "now listed"));
    assert_eq!(receipt.merchant, stranger);

    client.revoke_merchant(&stranger);
    assert_eq!(
        client.try_pay(&ctx.agent, &stranger, &10, &memo(&ctx.env, "revoked")),
        Err(Ok(Error::MerchantNotAllowed))
    );
}

// 6. The pause switch stops everything immediately.
#[test]
fn paused_blocks() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);

    client.set_paused(&true);
    assert_eq!(
        client.try_pay(&ctx.agent, &ctx.merchant, &10, &memo(&ctx.env, "paused")),
        Err(Ok(Error::Paused))
    );

    client.set_paused(&false);
    client.pay(&ctx.agent, &ctx.merchant, &10, &memo(&ctx.env, "resumed"));
}

// 7. An agent that was never added cannot pay.
#[test]
fn unregistered_agent_blocks() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    let rogue = Address::generate(&ctx.env);

    assert_eq!(
        client.try_pay(&rogue, &ctx.merchant, &10, &memo(&ctx.env, "not my agent")),
        Err(Ok(Error::AgentNotAllowed))
    );

    client.remove_agent(&ctx.agent);
    assert_eq!(
        client.try_pay(&ctx.agent, &ctx.merchant, &10, &memo(&ctx.env, "removed agent")),
        Err(Ok(Error::AgentNotAllowed))
    );
}

// 8. The vault cannot pay out more than it holds, even under the caps.
#[test]
fn insufficient_balance_blocks() {
    let ctx = setup(10_000, 10_000, 86_400, 50);
    let client = BridleClient::new(&ctx.env, &ctx.contract);

    assert_eq!(
        client.try_pay(&ctx.agent, &ctx.merchant, &60, &memo(&ctx.env, "empty vault")),
        Err(Ok(Error::InsufficientBalance))
    );
}

// 9. After the window elapses the agent can spend again.
#[test]
fn window_resets_after_window_secs() {
    let ctx = setup(1_000, 1_000, 3_600, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    ctx.env.ledger().set_timestamp(1_000);

    client.pay(&ctx.agent, &ctx.merchant, &1_000, &memo(&ctx.env, "fills the window"));
    assert_eq!(
        client.try_pay(&ctx.agent, &ctx.merchant, &1, &memo(&ctx.env, "blocked")),
        Err(Ok(Error::WindowCapExceeded))
    );

    ctx.env.ledger().set_timestamp(1_000 + 3_600);
    let receipt = client.pay(&ctx.agent, &ctx.merchant, &100, &memo(&ctx.env, "new window"));
    assert_eq!(receipt.id, 2);
    let allowance = client.allowance(&ctx.agent, &ctx.merchant);
    assert_eq!(allowance.pair_window_spent, 100);
}

// 10. The chain verifies, and editing one receipt in storage is detected —
//     whether the amount or only the link hash was changed.
#[test]
fn chain_verifies_and_detects_tamper() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    client.pay(&ctx.agent, &ctx.merchant, &10, &memo(&ctx.env, "one"));
    client.pay(&ctx.agent, &ctx.merchant, &20, &memo(&ctx.env, "two"));
    client.pay(&ctx.agent, &ctx.merchant, &30, &memo(&ctx.env, "three"));

    assert!(client.verify_chain());
    let second = client.receipt(&2).unwrap();
    assert_eq!(second.prev_hash, client.receipt(&1).unwrap().hash);
    assert_eq!(client.chain_head().unwrap(), client.receipt(&3).unwrap().hash);

    let mut edited = second.clone();
    edited.amount = 999;
    let env = &ctx.env;
    let contract = ctx.contract.clone();
    env.as_contract(&contract, || {
        env.storage()
            .persistent()
            .set(&DataKey::Receipt(2), &edited);
    });
    assert!(!client.verify_chain());

    // restore, then break only the link instead of the amount
    env.as_contract(&contract, || {
        env.storage()
            .persistent()
            .set(&DataKey::Receipt(2), &second);
    });
    assert!(client.verify_chain());
    let mut relinked = second.clone();
    relinked.prev_hash = edited.hash.clone();
    env.as_contract(&contract, || {
        env.storage()
            .persistent()
            .set(&DataKey::Receipt(2), &relinked);
    });
    assert!(!client.verify_chain());
}

// 11. Owner-only entry points reject a call that carries no owner authorization.
#[test]
fn owner_entry_points_require_owner_auth() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    let thief = Address::generate(&ctx.env);

    ctx.env.mock_auths(&[]);
    assert!(client.try_withdraw(&thief, &10).is_err());
    assert!(client.try_add_agent(&thief, &0, &0).is_err());
    assert!(client.try_set_paused(&true).is_err());
    assert!(client.try_pay(&ctx.agent, &ctx.merchant, &1, &memo(&ctx.env, "no auth")).is_err());
}

// 12. The allowance view reports what is actually left.
#[test]
fn allowance_reports_remaining() {
    let ctx = setup(200, 500, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    ctx.env.ledger().set_timestamp(500);

    client.pay(&ctx.agent, &ctx.merchant, &120, &memo(&ctx.env, "one"));

    let allowance = client.allowance(&ctx.agent, &ctx.merchant);
    assert_eq!(allowance.per_tx_cap, 200);
    assert_eq!(allowance.window_cap, 500);
    assert_eq!(allowance.agent_window_spent, 120);
    assert_eq!(allowance.pair_window_spent, 120);
    assert_eq!(allowance.window_resets_at, 500 + 86_400);
    assert_eq!(allowance.balance, 5_000 - 120);
}

// 13. The owner can take unused funds back out, and the agent's receipts stay.
#[test]
fn owner_can_withdraw() {
    let ctx = setup(100, 1_000, 86_400, 5_000);
    let client = BridleClient::new(&ctx.env, &ctx.contract);
    client.pay(&ctx.agent, &ctx.merchant, &10, &memo(&ctx.env, "one"));

    let left = client.withdraw(&ctx.owner, &4_990);
    let token = token::StellarAssetClient::new(&ctx.env, &ctx.token);
    assert_eq!(left, 0);
    assert_eq!(token.balance(&ctx.owner), 4_990);
    assert_eq!(token.balance(&ctx.merchant), 10);
    assert_eq!(client.receipt_count(), 1);
    assert!(client.verify_chain());

    // and the vault cannot be drained past what it still holds
    assert_eq!(
        client.try_withdraw(&ctx.owner, &1),
        Err(Ok(Error::InsufficientBalance))
    );
}
