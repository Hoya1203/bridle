# Bridle

<img src="docs/logo.png" width="132" align="right" alt="Bridle logo" />

**Your agent can pay. It can't spend you dry.**

Bridle is a spend-policy vault for AI agents on Stellar. The owner funds it and sets the reins
on-chain — per-payment cap, rolling window cap, a merchant allowlist with per-merchant caps, and a
pause switch. A registered agent can only call `pay()`; every limit is enforced by the contract, not
by a prompt. Each payment appends a receipt to a SHA-256 hash chain, so a later edit of the payment
log is detectable — and the chain head lives on-chain, so even a fully relinked forgery is caught.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail).

---

## Why

x402 and MPP make machine payments ordinary: an agent holds a key, a merchant returns `402`, the
agent pays, the work happens. Useful — and one bad loop away from draining the wallet you funded.
"Please keep purchases under 5 XLM" in a system prompt is a suggestion; a contract is not.

Bridle answers one question with code: **what is the most this agent can spend, to whom, before a
human has to look?** Caps and allowlists are the answer; the receipt chain is how you check
afterwards that the answer held.

## What it enforces

| Rule | Set by | Checked before every payment |
|---|---|---|
| `paused` | owner | vault-wide stop, wins over everything else |
| agent registered | owner (`add_agent`) | only its own key can call `pay` |
| merchant on allowlist | owner (`allow_merchant`) | unknown merchant ⇒ refused |
| per-payment cap | vault, per-agent, per-merchant | the **tightest non-zero** cap applies |
| 24h window cap | vault, per-agent, per-merchant | payment that would cross it is refused |
| vault balance | token | cannot pay out more than it holds |

Caps of `0` mean "not set at this level"; a vault-wide cap is the floor for every agent, and a
merchant cap can tighten it further. A refusal is a contract error, not a warning:
`Paused(#3)`, `AgentNotAllowed(#4)`, `MerchantNotAllowed(#5)`, `PerTxCapExceeded(#7)`,
`WindowCapExceeded(#8)`, `InsufficientBalance(#9)`.

## On-chain evidence (testnet)

| | |
|---|---|
| Contract | `CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5` |
| Wasm hash | `af04755726ac5272ab3c15b10ae16286f4ef1a98e3d71a91737622abf8e280b0` |
| Upload tx | [`2bcec7d8643a5f9f64e04893dcab94faea79fa24c06881306e9e844f84a436e5`](https://stellar.expert/explorer/testnet/tx/2bcec7d8643a5f9f64e04893dcab94faea79fa24c06881306e9e844f84a436e5) |
| Deploy tx | [`d00ee36eeecdc02a0883768a1d8faac878ffd780715680dd914cb6189ac0c021`](https://stellar.expert/explorer/testnet/tx/d00ee36eeecdc02a0883768a1d8faac878ffd780715680dd914cb6189ac0c021) |
| First deposit | [`bc958655991592e35767993fe21c50c7f90fa17264bc94216482dc8c15544bd0`](https://stellar.expert/explorer/testnet/tx/bc958655991592e35767993fe21c50c7f90fa17264bc94216482dc8c15544bd0) |
| Payment #1 | [`0b377145b0a3232adf97cf836ee0b5861c1fba8a72c11fa7025a3dd21fbc96ff`](https://stellar.expert/explorer/testnet/tx/0b377145b0a3232adf97cf836ee0b5861c1fba8a72c11fa7025a3dd21fbc96ff) |
| Refused: over per-tx cap | `PerTxCapExceeded (#7)` — see [docs/DEMO-LOG.md](docs/DEMO-LOG.md) |
| State after the demo | 6 receipts, 20 XLM paid, `verify_chain = true`, head `95cf3dd6ecc02665…` |
| Re-checked live | 2026-12-17: fresh clone → `status`/`report`/`verify` all agree; one more `pay` over the cap refused with `PerTxCapExceeded (#7)` — [docs/LIVE-VERIFY.md](docs/LIVE-VERIFY.md) |
| TTL kept alive | 2026-12-17: contract instance + wasm code extended ~90 days ([instance tx](https://stellar.expert/explorer/testnet/tx/9dfe8f45bb0ec4c572832c5dd7667f0caed94585668ddf74f9969ba98c398bf9), [code tx](https://stellar.expert/explorer/testnet/tx/1042991d7544fb6be4ed2531b9f95dcafb3d932f5597b9027e4298d3685daa90)) |
| Live dashboard | **https://bridle-757.pages.dev** — reads the vault, recomputes the chain in your browser |
| Demo video | **https://youtu.be/0Rbb8Q2aw50** (2:22) — the live vault, five refusals, chain verification, a forged log caught, and a fresh-clone re-check |
| DoraHacks Build | [dorahacks.io/build/54469](https://dorahacks.io/build/54469) (visible to the organizer; under review) |

![dashboard](docs/dashboard-verified.png)

The full run — deposit, caps, allowlist, agent, six payments, five different refusals, chain
verification — is recorded verbatim in **[docs/DEMO-LOG.md](docs/DEMO-LOG.md)**, and every hash in it
was produced by a real testnet transaction.

## Quick start

```bash
# 0. one dependency (@stellar/stellar-sdk 17.5.0, pinned in package-lock.json)
npm ci                     # or: npm install

# 1. build the contract (Rust 1.89+, or `stellar contract build`)
cargo build --release --target wasm32v1-none -p bridle

# 2. throwaway testnet keys (owner, agent, 2 merchants, 1 unregistered agent), friendbot-funded
node cli/bridle.mjs init

# 3. deploy with its constructor arguments (owner, XLM SAC, caps)
node scripts/deploy-testnet.mjs --per-tx-cap 5 --window-cap 20 --window-secs 86400

# 4. see it work
node cli/bridle.mjs status
sh scripts/demo-testnet.sh     # the whole scenario, including the refusals
node scripts/tamper-demo.mjs   # why the receipt chain is worth having
```

Requires Node 22.12+ (one dependency: `@stellar/stellar-sdk`) and a Rust toolchain with the
`wasm32v1-none` target. Nothing else; there are no hosted services and no API keys.

### Check the submitted deployment (no deploy, ~30 seconds)

The vault above is live on testnet. To read it yourself instead of deploying a new one, point the
CLI at it — `init` still generates throwaway keys (they are only the simulation source and the
payer identity for later steps), then everything else is a read:

```bash
npm ci
node cli/bridle.mjs init \
  --contract CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5 \
  --token    CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
  --start-ledger 6248491
node cli/bridle.mjs status     # 80 XLM in the vault, 6 receipts, caps in force
node cli/bridle.mjs report     # every payment, rebuilt from contract events
node cli/bridle.mjs verify     # recompute the hash chain and compare it with the on-chain head
```

Expected: `6 receipts`, `20 XLM` paid, `verify_chain true`, `head matches yes`. The same view is at
https://bridle-757.pages.dev — paste the contract ID and press Load.

### CLI

```
bridle init --contract C... --token C...      # adopt a deployment
bridle status | policy | report | verify
bridle allowance <agent> <merchant>           # caps in force + what is left in the window
bridle deposit <xlm> [--from G...]
bridle withdraw <xlm> [--to G...]
bridle add-agent <G...> [--per-tx 2] [--window 10]
bridle allow-merchant <G...> [--per-tx 5] [--window 20]
bridle set-caps <per-tx xlm> <window xlm> | pause | unpause
bridle pay <merchant G...> <xlm> [--memo text] [--agent agent] [--dry-run]
bridle receipt <id>
```

`pay` exits non-zero and prints the contract error when the vault refuses. State lives in `./.bridle/`
(git-ignored, throwaway keys).

## The receipt chain

Each payment stores `sha256(prev_hash ‖ id ‖ ts ‖ agent ‖ merchant ‖ amount ‖ memo_hash)`; the memo
itself is only kept as a hash, so the chain proves integrity without publishing what the agent was
buying. The newest hash is stored as `chain_head` on-chain and emitted in the `pay` event, so an
auditor can rebuild the whole history from events and compare the head with the contract:

```
$ node cli/bridle.mjs verify
  receipts on chain       6
  receipts from events    6
  contract verify_chain   true
  recomputed from events  ok
  chain head identical    yes (95cf3dd6ecc02665…)
VERIFIED — recorded spending matches what the chain says happened
```

And when someone rewrites the log:

```
$ node scripts/tamper-demo.mjs
1. as recorded            OK — 6 receipts, head 95cf3dd6ecc02665…
2. amount of #2 rewritten DETECTED at #2 — receipt digest does not match its contents
   claimed 50 XLM extra: #2 now reads 6.5 XLM
3. relinked forgery       internally consistent; head matches contract: NO → DETECTED
```

The first case is a careless edit. The second is a forger who recomputed every hash so the links line
up — it survives local verification and still fails against the head the contract holds.

## Tests

13 unit tests in `contracts/bridle/src/test.rs` cover the happy path, each refusal, the tightest-cap
rule, window reset, chain verification and two kinds of tamper, owner-only auth, and withdrawal:

```bash
cargo test
```

Verification status, stated plainly: on the author's machine (2 GB per-process memory) `cargo test`
cannot link the Soroban host dependency — `cargo check --tests` passes and the same behaviours were
executed against testnet in [docs/DEMO-LOG.md](docs/DEMO-LOG.md). On an ordinary machine `cargo test`
runs them normally.

## Honest limits

- The window is a **fixed** window (first payment in a window starts the clock), not a sliding one.
  Documented in `Window` and cheaper to enforce; a sliding window is a later upgrade.
- Caps are in token units and ignore price moves. A USD-denominated cap needs an oracle and is
  deliberately out of scope.
- The vault is a plain Soroban contract, **not** a smart account: agents are contract callers, not
  passkey signers. Account abstraction (OpenZeppelin / Smart Account Kit) is the next layer, not this
  one.
- `pay()` does not speak x402 or MPP itself; it is the enforcement point those flows can call.
- Refusals are surfaced by simulating against testnet state: the contract returns the error and no
  funds move (a rejected simulation never becomes a ledger entry). Successful payments are real
  transactions with hashes above.
- The dashboard is read-only. It never holds a key.
- No upgrade hatch: contract state has no migration path. That is a choice for a two-week build.

## Layout

```
contracts/bridle/     Soroban contract (spend policy, receipt chain, events) + unit tests
cli/                  owner/agent CLI (init, policy, deposit, allow, add-agent, pay, report, verify)
web/                  read-only dashboard (open in a browser, no build step)
scripts/              deploy-testnet.mjs, demo-testnet.sh, tamper-demo.mjs
docs/                 ARCHITECTURE.md, SECURITY.md, DEMO.md, DEMO-LOG.md, LIVE-VERIFY.md
deployments/          the testnet deployment record (public data only)
```

## License

MIT — see [LICENSE](LICENSE).
