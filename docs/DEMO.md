# Demo

`scripts/demo-testnet.sh` runs the whole product against a testnet deployment: one owner, one
registered agent, two allowlisted merchants, one unregistered agent, and five different refusals. The
recorded output is [DEMO-LOG.md](DEMO-LOG.md) — every hash in it is a real testnet transaction.

## Reproduce it

```bash
npm install
cargo build --release --target wasm32v1-none -p bridle
node cli/bridle.mjs init                 # owner, agent, 2 merchants, 1 rogue agent (friendbot)
node scripts/deploy-testnet.mjs          # deploys with per-tx 5 XLM / 20 XLM per 24h
sh scripts/demo-testnet.sh
node scripts/tamper-demo.mjs
```

## What the run shows

| Step | Result |
|---|---|
| owner deposits 100 XLM | real tx, vault balance 100 |
| caps: 5 XLM per payment, 20 XLM per 24h | real tx |
| two merchants allowlisted, one agent registered | three real txs |
| agent pays 2 + 1.5 to merchant A, 1.8 to merchant B | three receipts, chain #1→#3 |
| agent pays 6 XLM | **refused** `PerTxCapExceeded (#7)`, no funds move |
| unregistered agent pays 1 XLM | **refused** `AgentNotAllowed (#4)` |
| agent pays an unlisted merchant | **refused** `MerchantNotAllowed (#5)` |
| owner pauses, agent pays | **refused** `Paused (#3)`; resume works |
| payments 5 + 5 + 4.7 fill the 24h window exactly | three receipts, chain #4→#6, agent window = 20 XLM |
| one more payment of 0.1 XLM | **refused** `WindowCapExceeded (#8)` |
| `bridle verify` | 6 receipts on chain = 6 from events; `verify_chain` true; heads identical |

Then `scripts/tamper-demo.mjs` takes the same six receipts and shows what the chain is for:

```
1. as recorded            OK — 6 receipts, head 95cf3dd6ecc02665…
2. amount of #2 rewritten DETECTED at #2 — receipt digest does not match its contents
3. relinked forgery       internally consistent; head matches contract: NO → DETECTED
```

## Reading the log

- `ledger` numbers are testnet ledgers; `tx` lines are the transaction hashes you can open on
  [stellar.expert](https://stellar.expert/explorer/testnet) with the contract
  `CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5`.
- Refusals have no transaction of their own: the call is simulated against real testnet state, the
  contract returns the error, and nothing is submitted, so no funds can move. This is the normal
  Soroban flow — a rejected simulation never becomes a ledger entry.
- Amounts are stroops in the contract (`5 XLM = 50,000,000`) and XLM in the CLI output.
