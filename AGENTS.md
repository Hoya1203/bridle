# AGENTS.md — running and changing Bridle

Read this before touching the repository. It is written for a coding agent or a hurried human.

## What this is

A Soroban contract (`contracts/bridle`) that holds token funds for an AI agent and refuses any payment
that breaks the owner's policy, plus a Node CLI (`cli/`) and a read-only dashboard (`web/`) that read
its events and receipts.

## Build and test

```bash
cargo build --release --target wasm32v1-none -p bridle   # -> target/wasm32v1-none/release/bridle.wasm
cargo test                                               # 13 unit tests (needs the wasm target? no, host only)
npm install                                              # one dependency: @stellar/stellar-sdk
node --version                                           # must be >= 22.12
```

## Deploy to testnet (throwaway keys)

```bash
node cli/bridle.mjs init                    # writes .bridle/keys.json (git-ignored) + funds via friendbot
node scripts/deploy-testnet.mjs             # uploads wasm, deploys, writes deployments/testnet.json
node cli/bridle.mjs status                  # policy, balance, receipts, chain head
```

`.bridle/config.json` holds the contract id the CLI must talk to. Never commit `.bridle/`.

## Talk to a vault

```bash
node cli/bridle.mjs deposit 10
node cli/bridle.mjs allow-merchant <G...> --per-tx 2
node cli/bridle.mjs add-agent <G...>
node cli/bridle.mjs pay <merchant G...> 1.5 --memo "invoice 42"
node cli/bridle.mjs report     # rebuild spending from events
node cli/bridle.mjs verify     # compare event log with on-chain chain_head
```

A refusal exits non-zero and prints the contract error name and code. Nothing was spent.

## Invariants — do not break these

1. `pay()` must check, in this order: paused → agent auth → merchant ≠ vault → agent active → merchant
   allowed → amount > 0 → per-tx cap → both windows → balance.
2. All bookkeeping (windows, totals, receipt, chain head) must be written **before** the token
   transfer, so a hostile token cannot re-enter with a stale window.
3. `hash = sha256(prev_hash ‖ id ‖ ts ‖ agent ‖ merchant ‖ amount ‖ memo_hash)`. If you change the
   recipe, change `cli/lib/digest.mjs` and `web/index.html` in the same commit, and re-run `bridle verify`.
4. Event topic symbols are limited to 9 characters by Soroban.
5. Every persistent entry that is written must get its TTL extended (`bump`).
6. Caps of `0` mean "unset"; the tightest non-zero cap wins. Do not introduce a sentinel like `-1`.

## Where evidence lives

`deployments/testnet.json` (contract id, wasm hash, upload/deploy tx), `docs/DEMO-LOG.md` (a full run
with hashes), `docs/ARCHITECTURE.md` (data model), `docs/SECURITY.md` (threat model).
