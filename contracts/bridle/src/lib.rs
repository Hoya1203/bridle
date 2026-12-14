#![no_std]
//! Bridle — a spend-policy vault for Stellar agents.
//!
//! "Your agent can pay. It can't spend you dry."
//!
//! An owner funds the vault and sets the reins (per-transaction cap, rolling
//! window cap, merchant allowlist with per-merchant caps, and a pause switch).
//! A registered agent can only call [`Bridle::pay`]; every limit is enforced
//! on-chain. Each payment appends a receipt to a SHA-256 hash chain, so a
//! later edit of any single receipt is detectable.

mod test;

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Bytes,
    BytesN, Env, String,
};

/// Bump a persistent entry when its remaining TTL drops below ~1 day, and push
/// it back out to ~30 days so a review period never loses state.
const TTL_THRESHOLD: u32 = 17_280;
const TTL_EXTEND_TO: u32 = 518_400;

/// Vault-wide spend policy. `0` in a cap field means "not set" (no limit at
/// that level); effective caps are the tightest non-zero cap among vault,
/// agent, and merchant.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub owner: Address,
    pub token: Address,
    pub per_tx_cap: i128,
    pub window_cap: i128,
    pub window_secs: u64,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentLimit {
    pub per_tx_cap: i128,
    pub window_cap: i128,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MerchantLimit {
    pub per_tx_cap: i128,
    pub window_cap: i128,
}

/// A fixed rolling window: `spent` accumulates until `now >= start + window_secs`,
/// then it restarts at the payment that follows the reset. (A fixed window, not
/// a sliding one — stated plainly so nobody has to guess.)
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Window {
    pub start: u64,
    pub spent: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub id: u64,
    pub ts: u64,
    pub agent: Address,
    pub merchant: Address,
    pub amount: i128,
    pub memo_hash: BytesN<32>,
    pub prev_hash: BytesN<32>,
    pub hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Allowance {
    pub per_tx_cap: i128,
    pub window_cap: i128,
    pub agent_window_spent: i128,
    pub pair_window_spent: i128,
    pub window_resets_at: u64,
    pub balance: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Policy,
    Agent(Address),
    Merchant(Address),
    /// (agent, merchant) spend window
    Spend(Address, Address),
    /// agent-wide spend window across all merchants
    AgentSpend(Address),
    ChainHead,
    Receipt(u64),
    ReceiptCount,
    TotalSpent,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    NotOwner = 2,
    Paused = 3,
    AgentNotAllowed = 4,
    MerchantNotAllowed = 5,
    InvalidAmount = 6,
    PerTxCapExceeded = 7,
    WindowCapExceeded = 8,
    InsufficientBalance = 9,
    InvalidMerchant = 10,
}

#[contract]
pub struct Bridle;

#[contractimpl]
impl Bridle {
    /// Runs once at deploy time. `token` is the Stellar Asset Contract (SAC)
    /// address of the asset the vault holds, e.g. the native XLM SAC.
    pub fn __constructor(
        env: Env,
        owner: Address,
        token: Address,
        per_tx_cap: i128,
        window_cap: i128,
        window_secs: u64,
    ) {
        assert!(per_tx_cap >= 0, "negative per_tx_cap");
        assert!(window_cap >= 0, "negative window_cap");
        assert!(window_secs > 0, "window_secs must be positive");

        let policy = Policy {
            owner: owner.clone(),
            token,
            per_tx_cap,
            window_cap,
            window_secs,
            paused: false,
        };
        env.storage().instance().set(&DataKey::Policy, &policy);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage()
            .persistent()
            .set(&DataKey::ReceiptCount, &0u64);
        Self::bump(&env, &DataKey::ReceiptCount);
        env.storage()
            .persistent()
            .set(&DataKey::TotalSpent, &0i128);
        Self::bump(&env, &DataKey::TotalSpent);

        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("init")),
            (policy.owner, policy.per_tx_cap, policy.window_cap, policy.window_secs),
        );
    }

    // ----------------------------------------------------------------- owner

    /// Owner funds the vault. The owner must have authorized the call; the
    /// tokens move from `from` to the contract address.
    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<i128, Error> {
        let policy = Self::require_owner(&env)?;
        from.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let contract = env.current_contract_address();
        let token_client = token::TokenClient::new(&env, &policy.token);
        token_client.transfer(&from, &contract, &amount);
        let balance = token_client.balance(&contract);
        Self::bump_instance(&env);

        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("deposit")),
            (from, amount, balance),
        );
        Ok(balance)
    }

    /// Owner pulls funds back out of the vault.
    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<i128, Error> {
        let policy = Self::require_owner(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let contract = env.current_contract_address();
        let token_client = token::TokenClient::new(&env, &policy.token);
        if token_client.balance(&contract) < amount {
            return Err(Error::InsufficientBalance);
        }
        token_client.transfer(&contract, &to, &amount);
        let balance = token_client.balance(&contract);
        Self::bump_instance(&env);

        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("withdraw")),
            (to, amount, balance),
        );
        Ok(balance)
    }

    pub fn add_agent(
        env: Env,
        agent: Address,
        per_tx_cap: i128,
        window_cap: i128,
    ) -> Result<(), Error> {
        Self::require_owner(&env)?;
        if per_tx_cap < 0 || window_cap < 0 {
            return Err(Error::InvalidAmount);
        }
        let limit = AgentLimit {
            per_tx_cap,
            window_cap,
            active: true,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Agent(agent.clone()), &limit);
        Self::bump(&env, &DataKey::Agent(agent.clone()));
        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("agent")),
            (agent, per_tx_cap, window_cap, true),
        );
        Ok(())
    }

    /// Removing an agent deactivates (does not delete) its record, so the audit
    /// trail still shows the agent existed.
    pub fn remove_agent(env: Env, agent: Address) -> Result<(), Error> {
        Self::require_owner(&env)?;
        let mut limit: AgentLimit = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent.clone()))
            .ok_or(Error::AgentNotAllowed)?;
        limit.active = false;
        let cap = limit.per_tx_cap;
        let window = limit.window_cap;
        env.storage()
            .persistent()
            .set(&DataKey::Agent(agent.clone()), &limit);
        Self::bump(&env, &DataKey::Agent(agent.clone()));
        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("agent")),
            (agent, cap, window, false),
        );
        Ok(())
    }

    pub fn allow_merchant(
        env: Env,
        merchant: Address,
        per_tx_cap: i128,
        window_cap: i128,
    ) -> Result<(), Error> {
        Self::require_owner(&env)?;
        if per_tx_cap < 0 || window_cap < 0 {
            return Err(Error::InvalidAmount);
        }
        let limit = MerchantLimit {
            per_tx_cap,
            window_cap,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Merchant(merchant.clone()), &limit);
        Self::bump(&env, &DataKey::Merchant(merchant.clone()));
        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("merchant")),
            (merchant, per_tx_cap, window_cap),
        );
        Ok(())
    }

    pub fn revoke_merchant(env: Env, merchant: Address) -> Result<(), Error> {
        Self::require_owner(&env)?;
        env.storage()
            .persistent()
            .remove(&DataKey::Merchant(merchant.clone()));
        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("mrevoked")),
            (merchant,),
        );
        Ok(())
    }

    /// Vault-wide caps. `0` means "not set".
    pub fn set_caps(env: Env, per_tx_cap: i128, window_cap: i128) -> Result<Policy, Error> {
        let mut policy = Self::require_owner(&env)?;
        if per_tx_cap < 0 || window_cap < 0 {
            return Err(Error::InvalidAmount);
        }
        policy.per_tx_cap = per_tx_cap;
        policy.window_cap = window_cap;
        env.storage().instance().set(&DataKey::Policy, &policy);
        Self::bump_instance(&env);
        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("caps")),
            (per_tx_cap, window_cap),
        );
        Ok(policy)
    }

    pub fn set_paused(env: Env, paused: bool) -> Result<Policy, Error> {
        let mut policy = Self::require_owner(&env)?;
        policy.paused = paused;
        env.storage().instance().set(&DataKey::Policy, &policy);
        Self::bump_instance(&env);
        env.events()
            .publish((symbol_short!("bridle"), symbol_short!("paused")), (paused,));
        Ok(policy)
    }

    // ----------------------------------------------------------------- agent

    /// The only call an agent can make. Every limit is checked here, on-chain,
    /// in this order: paused → agent registered → merchant allowed → amount →
    /// per-transaction cap → window caps → vault balance.
    pub fn pay(
        env: Env,
        agent: Address,
        merchant: Address,
        amount: i128,
        memo: String,
    ) -> Result<Receipt, Error> {
        let policy = Self::load_policy(&env)?;
        if policy.paused {
            return Err(Error::Paused);
        }
        agent.require_auth();

        let contract = env.current_contract_address();
        if merchant == contract {
            return Err(Error::InvalidMerchant);
        }
        let agent_limit: AgentLimit = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent.clone()))
            .ok_or(Error::AgentNotAllowed)?;
        if !agent_limit.active {
            return Err(Error::AgentNotAllowed);
        }
        let merchant_limit: MerchantLimit = env
            .storage()
            .persistent()
            .get(&DataKey::Merchant(merchant.clone()))
            .ok_or(Error::MerchantNotAllowed)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let now = env.ledger().timestamp();
        let secs = policy.window_secs;

        let per_tx = Self::tightest(&[policy.per_tx_cap, agent_limit.per_tx_cap, merchant_limit.per_tx_cap]);
        if per_tx > 0 && amount > per_tx {
            return Err(Error::PerTxCapExceeded);
        }

        let window_cap = Self::tightest(&[
            policy.window_cap,
            agent_limit.window_cap,
            merchant_limit.window_cap,
        ]);
        let (agent_start, agent_spent) =
            Self::window_now(&env, &DataKey::AgentSpend(agent.clone()), now, secs);
        let (pair_start, pair_spent) =
            Self::window_now(&env, &DataKey::Spend(agent.clone(), merchant.clone()), now, secs);
        if window_cap > 0 {
            if agent_spent + amount > window_cap {
                return Err(Error::WindowCapExceeded);
            }
            if pair_spent + amount > window_cap {
                return Err(Error::WindowCapExceeded);
            }
        }

        let token_client = token::TokenClient::new(&env, &policy.token);
        if token_client.balance(&contract) < amount {
            return Err(Error::InsufficientBalance);
        }

        // Effects (bookkeeping) are written before the external token call so a
        // re-entrant token cannot double-spend the window.
        let agent_total = agent_spent + amount;
        let pair_total = pair_spent + amount;
        Self::store_window(
            &env,
            &DataKey::AgentSpend(agent.clone()),
            &Window {
                start: agent_start,
                spent: agent_total,
            },
        );
        Self::store_window(
            &env,
            &DataKey::Spend(agent.clone(), merchant.clone()),
            &Window {
                start: pair_start,
                spent: pair_total,
            },
        );
        let total_spent = Self::total_spent(env.clone()) + amount;
        env.storage()
            .persistent()
            .set(&DataKey::TotalSpent, &total_spent);
        Self::bump(&env, &DataKey::TotalSpent);

        let id = Self::receipt_count(env.clone()) + 1;
        let prev_hash: BytesN<32> = env
            .storage()
            .persistent()
            .get(&DataKey::ChainHead)
            .unwrap_or(BytesN::from_array(&env, &[0u8; 32]));
        let memo_hash = env.crypto().sha256(&memo.to_bytes()).to_bytes();
        let mut receipt = Receipt {
            id,
            ts: now,
            agent: agent.clone(),
            merchant: merchant.clone(),
            amount,
            memo_hash,
            prev_hash,
            hash: BytesN::from_array(&env, &[0u8; 32]),
        };
        receipt.hash = Self::digest(&env, &receipt);
        env.storage()
            .persistent()
            .set(&DataKey::Receipt(id), &receipt);
        Self::bump(&env, &DataKey::Receipt(id));
        env.storage()
            .persistent()
            .set(&DataKey::ChainHead, &receipt.hash);
        Self::bump(&env, &DataKey::ChainHead);
        env.storage().persistent().set(&DataKey::ReceiptCount, &id);
        Self::bump(&env, &DataKey::ReceiptCount);

        token_client.transfer(&contract, &merchant, &amount);

        env.events().publish(
            (symbol_short!("bridle"), symbol_short!("pay"), agent),
            (
                id,
                now,
                merchant,
                amount,
                receipt.memo_hash.clone(),
                receipt.prev_hash.clone(),
                receipt.hash.clone(),
            ),
        );

        Ok(receipt)
    }

    // ------------------------------------------------------------------ read

    pub fn policy(env: Env) -> Result<Policy, Error> {
        Self::load_policy(&env)
    }

    pub fn agent_limit(env: Env, agent: Address) -> Option<AgentLimit> {
        env.storage().persistent().get(&DataKey::Agent(agent))
    }

    pub fn merchant_limit(env: Env, merchant: Address) -> Option<MerchantLimit> {
        env.storage().persistent().get(&DataKey::Merchant(merchant))
    }

    /// Caps in force for this (agent, merchant) pair and how much of the window
    /// is already used. `0` cap = unlimited at that level.
    pub fn allowance(env: Env, agent: Address, merchant: Address) -> Result<Allowance, Error> {
        let policy = Self::load_policy(&env)?;
        let agent_limit = env
            .storage()
            .persistent()
            .get::<_, AgentLimit>(&DataKey::Agent(agent.clone()))
            .ok_or(Error::AgentNotAllowed)?;
        let merchant_limit = env
            .storage()
            .persistent()
            .get::<_, MerchantLimit>(&DataKey::Merchant(merchant.clone()))
            .ok_or(Error::MerchantNotAllowed)?;
        let now = env.ledger().timestamp();
        let (_, agent_spent) =
            Self::window_now(&env, &DataKey::AgentSpend(agent.clone()), now, policy.window_secs);
        let (pair_start, pair_spent) = Self::window_now(
            &env,
            &DataKey::Spend(agent, merchant),
            now,
            policy.window_secs,
        );
        let balance = token::TokenClient::new(&env, &policy.token).balance(&env.current_contract_address());
        Ok(Allowance {
            per_tx_cap: Self::tightest(&[
                policy.per_tx_cap,
                agent_limit.per_tx_cap,
                merchant_limit.per_tx_cap,
            ]),
            window_cap: Self::tightest(&[
                policy.window_cap,
                agent_limit.window_cap,
                merchant_limit.window_cap,
            ]),
            agent_window_spent: agent_spent,
            pair_window_spent: pair_spent,
            window_resets_at: pair_start + policy.window_secs,
            balance,
        })
    }

    pub fn receipt(env: Env, id: u64) -> Option<Receipt> {
        env.storage().persistent().get(&DataKey::Receipt(id))
    }

    pub fn last_receipt(env: Env) -> Option<Receipt> {
        let count = Self::receipt_count(env.clone());
        if count == 0 {
            return None;
        }
        env.storage().persistent().get(&DataKey::Receipt(count))
    }

    pub fn receipt_count(env: Env) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::ReceiptCount)
            .unwrap_or(0)
    }

    pub fn chain_head(env: Env) -> Option<BytesN<32>> {
        env.storage().persistent().get(&DataKey::ChainHead)
    }

    pub fn total_spent(env: Env) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::TotalSpent)
            .unwrap_or(0)
    }

    /// Recomputes the whole chain from stored receipts and checks both the
    /// links and each receipt's own digest. A single edited byte anywhere makes
    /// this return `false`.
    pub fn verify_chain(env: Env) -> bool {
        let count = Self::receipt_count(env.clone());
        let mut prev = BytesN::from_array(&env, &[0u8; 32]);
        let mut id: u64 = 1;
        while id <= count {
            let receipt: Receipt = match env.storage().persistent().get(&DataKey::Receipt(id)) {
                Some(receipt) => receipt,
                None => return false,
            };
            if receipt.id != id || receipt.prev_hash != prev {
                return false;
            }
            if Self::digest(&env, &receipt) != receipt.hash {
                return false;
            }
            prev = receipt.hash;
            id += 1;
        }
        let head: BytesN<32> = env
            .storage()
            .persistent()
            .get(&DataKey::ChainHead)
            .unwrap_or(prev.clone());
        head == prev
    }

    // --------------------------------------------------------------- internal

    fn load_policy(env: &Env) -> Result<Policy, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Policy)
            .ok_or(Error::NotInitialized)
    }

    fn require_owner(env: &Env) -> Result<Policy, Error> {
        let policy = Self::load_policy(env)?;
        policy.owner.require_auth();
        Ok(policy)
    }

    /// Tightest non-zero cap; `0` means "not set here".
    fn tightest(caps: &[i128]) -> i128 {
        let mut chosen: i128 = 0;
        for cap in caps {
            if *cap > 0 && (chosen == 0 || *cap < chosen) {
                chosen = *cap;
            }
        }
        chosen
    }

    fn window_now(env: &Env, key: &DataKey, now: u64, secs: u64) -> (u64, i128) {
        let window: Window = env
            .storage()
            .persistent()
            .get(key)
            .unwrap_or(Window { start: now, spent: 0 });
        if now >= window.start + secs {
            (now, 0)
        } else {
            (window.start, window.spent)
        }
    }

    fn store_window(env: &Env, key: &DataKey, window: &Window) {
        env.storage().persistent().set(key, window);
        Self::bump(env, key);
    }

    fn bump(env: &Env, key: &DataKey) {
        env.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    fn bump_instance(env: &Env) {
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// sha256(prev_hash ‖ id ‖ ts ‖ agent ‖ merchant ‖ amount ‖ memo_hash).
    /// Addresses enter as their strkey text, everything numeric as big-endian.
    fn digest(env: &Env, receipt: &Receipt) -> BytesN<32> {
        let mut buf = Bytes::new(env);
        buf.append(&Bytes::from_slice(env, &receipt.prev_hash.to_array()));
        buf.append(&Bytes::from_slice(env, &receipt.id.to_be_bytes()));
        buf.append(&Bytes::from_slice(env, &receipt.ts.to_be_bytes()));
        buf.append(&receipt.agent.to_string().to_bytes());
        buf.append(&receipt.merchant.to_string().to_bytes());
        buf.append(&Bytes::from_slice(env, &receipt.amount.to_be_bytes()));
        buf.append(&Bytes::from_slice(env, &receipt.memo_hash.to_array()));
        env.crypto().sha256(&buf).to_bytes()
    }
}
