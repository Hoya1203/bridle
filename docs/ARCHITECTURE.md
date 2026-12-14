# Architecture

```
owner key ──────────────┐   ① deposit / caps / allowlist / pause
                        ▼
              ┌───────────────────────────────┐        ┌──────────────────────┐
agent key ───►│  Bridle vault (Soroban)       │───────►│ XLM or any SAC token │
              │  policy · allowlist · windows │  ④ transfer(contract→merchant)
              │  receipt chain · events       │        └──────────────────────┘
              └───────┬───────────────────────┘
                      │ ② pay(agent, merchant, amount, memo) → receipt
                      │ ③ events ("bridle","pay")
                      ▼
        cli / dashboard: rebuild history from events, compare with chain_head
```

## Storage

| Key | Type | Where | Meaning |
|---|---|---|---|
| `Policy` | `Policy` | instance | owner, token, vault caps, window length, paused |
| `Agent(Address)` | `AgentLimit` | persistent | per-agent caps, `active` flag |
| `Merchant(Address)` | `MerchantLimit` | persistent | per-merchant caps; presence = allowed |
| `Spend(agent, merchant)` | `Window` | persistent | spend in the current window for the pair |
| `AgentSpend(agent)` | `Window` | persistent | spend in the current window across merchants |
| `ChainHead` | `BytesN<32>` | persistent | hash of the newest receipt |
| `Receipt(id)` | `Receipt` | persistent | the receipt itself, for on-chain `verify_chain` |
| `ReceiptCount` | `u64` | persistent | number of payments |
| `TotalSpent` | `i128` | persistent | lifetime total |

Every persistent entry is bumped to ~30 days of TTL whenever it is written or read in a payment, so a
review period longer than the default TTL does not lose history.

## `pay()` order of checks

1. `paused` ⇒ `Paused`
2. `agent.require_auth()` — the agent's own key must sign
3. merchant is not the vault itself ⇒ `InvalidMerchant`
4. agent registered and active ⇒ `AgentNotAllowed`
5. merchant on the allowlist ⇒ `MerchantNotAllowed`
6. `amount > 0` ⇒ `InvalidAmount`
7. tightest per-payment cap (vault, agent, merchant, ignoring zeros) ⇒ `PerTxCapExceeded`
8. both windows (agent-wide and agent×merchant) ⇒ `WindowCapExceeded`
9. vault balance ⇒ `InsufficientBalance`
10. write both windows **and** the receipt, then call the token ⇒ no re-entrancy window
11. emit `("bridle","pay",agent) → (id, ts, merchant, amount, memo_hash, prev_hash, hash)`

Effects before interactions: the token call happens after all bookkeeping, so a malicious SAC cannot
observe a half-updated window and double-spend it.

## Receipt digest

```
hash = sha256( prev_hash(32) ‖ id(u64 BE) ‖ ts(u64 BE)
             ‖ agent(strkey, utf8) ‖ merchant(strkey, utf8)
             ‖ amount(i128 BE, two's complement) ‖ memo_hash(32) )
```

`memo_hash = sha256(memo)`, so receipts prove integrity without publishing what was bought. The same
recipe exists twice on purpose: Rust (`digest()` in the contract, used by `pay` and `verify_chain`) and
JavaScript (`cli/lib/digest.mjs`, used by `report`/`verify` and the dashboard). `bridle verify` is the
agreement test between the two — it recomputes every receipt from the event log and compares the
resulting head with the on-chain `chain_head`.

## Events

| Topic | Data |
|---|---|
| `("bridle","pay",agent)` | `(id, ts, merchant, amount, memo_hash, prev_hash, hash)` |
| `("bridle","deposit")` / `("bridle","withdraw")` | `(address, amount, balance_after)` |
| `("bridle","caps")` / `("bridle","paused")` | new values |
| `("bridle","agent")` / `("bridle","merchant")` / `("bridle","mrevoked")` | policy changes |
| `("bridle","init")` | constructor arguments |

Topic symbols are ≤ 9 characters (a Soroban limit) and short on purpose — `mrevoked` rather than
`merchant_revoked`. A dashboard reads payments; the other events are the audit trail of who changed
what.

## Fixed window

`Window { start, spent }`: the first payment sets `start = now`; when `now >= start + window_secs` the
next payment starts a fresh window. A sliding window would need a ring buffer per agent and merchant —
more storage, more code, same policy intent. The trade-off is that an agent can spend the full cap
just before a reset and again just after; the vault cap per payment still limits how bad that is, and
the choice is visible in the struct rather than hidden.

## Why a vault and not a smart account

A smart account (passkey, multisig, OZ policies) protects *the owner's* account. Bridle protects the
*agent's spending authority*: an owner keeps custody of funds in a contract that only pays allowlisted
merchants inside caps. The two compose — a smart account can own a Bridle vault — but neither replaces
the other, and the receipt chain is the part a policy engine does not give you.
