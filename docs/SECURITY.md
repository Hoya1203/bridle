# Security notes

Scope: the `Bridle` contract (`contracts/bridle/src/lib.rs`) and the owner/agent CLI. Not audited by a
third party; written as a two-week hackathon submission and reviewed against the list below.

## What it protects against

| Threat | Mitigation |
|---|---|
| A compromised **agent** key | It can only call `pay()`, only to allowlisted merchants, only inside the per-payment and window caps, never more than the vault holds, and the owner can `pause()` or `remove_agent()` at any time. It cannot withdraw, change caps, or add merchants. |
| An agent that loops or retries | The window cap stops the loop; `InsufficientBalance` stops it again when the vault runs dry. |
| A merchant that was allowlisted by mistake | `revoke_merchant` is immediate; it removes the entry `pay()` requires. |
| Silent tampering with the spending history | Each receipt commits to the previous one; `chain_head` lives on-chain and in every `pay` event, so a rewritten log fails `verify` (see `scripts/tamper-demo.mjs`). |
| A hostile token contract re-entering `pay()` | All bookkeeping (windows, totals, receipt) is written before the token transfer. |
| Overflow in cap arithmetic | The release profile builds with `overflow-checks = true`; caps and amounts are `i128` stroops and are validated (`amount > 0`, caps `>= 0`) at the entry points. |
| Storage expiry during a review | Persistent entries are extended to ~30 days on every touch. |

## What it does not protect against

- **A compromised owner key.** The owner can withdraw everything, raise caps, and allowlist any
  merchant. That is the point of an owner, but it means the owner key is the real trust anchor; a
  production deployment should put `owner` behind a multisig or a smart account.
- **Price risk.** Caps are denominated in the token, not in USD. `5 XLM` means five XLM.
- **A malicious merchant.** Allowlisting is the owner's judgement; paying a scam merchant inside the
  caps is allowed by design.
- **Privacy of amounts and parties.** Payments, addresses, and amounts are public on-chain. Only the
  memo is reduced to a hash.
- **Revocation of an in-flight payment.** There is no cancel window; a submitted payment that passes
  the checks executes.
- **Upgrades.** There is no migration entry point. The contract's behaviour is what was deployed.

## Auth model

- `owner` is stored in `Policy`; every owner function loads it and calls `require_auth()` on it, so the
  owner's identity cannot be spoofed by passing another address.
- `pay()` requires `agent.require_auth()` before any state change, and the agent must be active.
- `deposit(from, amount)` requires the owner *and* `from` to authorize; the vault never pulls funds
  from an address that did not consent.

## Operational notes

- Throwaway testnet keys live in `.bridle/` and are git-ignored. The demo uses only friendbot-funded
  accounts; no secret is ever committed.
- The CLI prints the contract error code on refusal (`PerTxCapExceeded (#7)` etc.). Treat a non-zero
  exit as "nothing was spent".
- `receipt` entries and `chain_head` are public; publishing the CLI's `verify` output alongside a
  payment history is enough for a third party to check it.
