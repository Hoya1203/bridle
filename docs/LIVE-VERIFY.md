# Live check — 2026-12-17 (KST)

The submission was deployed on 2026-12-15 01:35 KST. This is a second, independent check run two
days later from a **fresh clone** of this repository, so the numbers below are what an outsider
gets, not what the author's machine happens to have cached.

```
$ git clone https://github.com/Hoya1203/bridle.git && cd bridle
$ npm install                      # one dependency: @stellar/stellar-sdk 17.5.0
$ node cli/bridle.mjs init \
    --contract CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5 \
    --token    CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
    --start-ledger 6248491
generated throwaway keys:
  owner     GA54PO3KVITRWG4GHH66TODA2XW5UUQIOTRTTDWAYQR3YDZ5PLB57MM7
  agent     GBFQJ5OXZNHKN4CEDSQ535IEK3EMCAWX6XHQRKUHG2O2MJDEWVFOPSNQ
  merchant  GCBLDMLEYGCFOO5DRHEDA4AMAUNZFMC37FNCURGVIJ4WW6RX7C76RSKE
  merchant2 GAB5K5FKBFPZYI2S74JTF35EWMHQNRLP4UKOFRAS2WAOLVRWGPLFSPFQ
  rogue     GBXU42VXV4EZ43UUKFLPXRT42TJGBR4UZIEAFXUGCHZJAVANYYMBFEYS
funded each account with friendbot (10,000 XLM)
config written to .bridle/config.json
```

These keys are new and unregistered — they are only the simulation source for reads. The vault's own
owner, agent, merchants and receipts are unchanged.

## 1. State, read straight from the contract

```
$ node cli/bridle.mjs status
Bridle vault CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5
  network      testnet
  owner        GAFNNLJYAPCIFDX2FZINYK6ZNBF326DOWA7HJCC5IERRATVAICBFY3FP
  token        CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
  vault balance 80 XLM
  per-tx cap   5 XLM
  window cap   20 XLM / 86400s
  paused       false
  receipts     6 · head 95cf3dd6ecc02665…
  total paid   20 XLM
```

## 2. The same spending, rebuilt from events and compared with the chain

```
$ node cli/bridle.mjs report
Bridle report · CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5
per-tx cap 5 XLM · window 20 XLM / 86400s · paused false

#   ledger    when                  merchant      amount      hash
1   6248501   2026-12-14T16:35:58   GA2AYT…LW3B   2 XLM       b2ba6d6a8756…
2   6248502   2026-12-14T16:36:03   GA2AYT…LW3B   1.5 XLM     efa0524576bf…
3   6248503   2026-12-14T16:36:08   GCIE4D…5JSF   1.8 XLM     0dba5cc3c48c…
4   6248507   2026-12-14T16:36:28   GA2AYT…LW3B   5 XLM       4638a6dcb05b…
5   6248508   2026-12-14T16:36:33   GCIE4D…5JSF   5 XLM       22e78dde06b8…
6   6248509   2026-12-14T16:36:38   GA2AYT…LW3B   4.7 XLM     95cf3dd6ecc0…

  GA2AYTA5JZAOX54KF5OH3F6X4CNVZNTRJ64QYKVQUPRBBD47R54ALW3B  13.2 XLM
  GCIE4DMFIYQMW6SRD7VSCZ2CPWB7BAOWAOAA7UPRGPS6RMYXJQMR5JSF  6.8 XLM

on-chain receipts  6
on-chain total     20 XLM
on-chain verify    true
event recompute    ok (6 receipts)
head matches       yes
```

```
$ node cli/bridle.mjs verify
Bridle verify · CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5
  receipts on chain       6
  receipts from events    6
  contract verify_chain   true
  recomputed from events  ok
  chain head identical    yes (95cf3dd6ecc026653ab5ca04…)

VERIFIED — recorded spending matches what the chain says happened
```

## 3. The contract still refuses what it should

A real attempt, today, from the original demo agent key (per-tx cap is 5 XLM):

```
$ node cli/bridle.mjs pay GA2AYTA5JZAOX54KF5OH3F6X4CNVZNTRJ64QYKVQUPRBBD47R54ALW3B 6 --memo "over cap"
refused: PerTxCapExceeded (error #7)
  the vault did not move any funds
```

A refused payment stops in simulation, so it never becomes a ledger entry and the vault's 80 XLM is
untouched — `status` after the attempt still reads `receipts 6 · total paid 20 XLM`.

## 4. A forged log is still caught

```
$ node scripts/tamper-demo.mjs
contract        CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5
receipts        6
on-chain head   95cf3dd6ecc026653ab5ca041dfcb819…

1. as recorded            OK — 6 receipts, head 95cf3dd6ecc02665…
2. amount of #2 rewritten DETECTED at #2 — receipt digest does not match its contents
   claimed 50 XLM extra: #2 now reads 6.5 XLM
3. relinked forgery       internally consistent; head matches contract: NO → DETECTED
   forged head 2acf27931ee24ca42d4980bf339f9333…

The chain catches both a careless edit and a fully relinked rewrite.
```

The same thing is visible in the browser at https://bridle-757.pages.dev — press
“Forge + relink every hash” and the banner turns to *Forged chain: links recomputed, but head
763c28cf… ≠ on-chain 95cf3dd6…*.

## 5. Storage lifetime for the judging period

Testnet entries expire. On 2026-12-17 the instance had 77,448 ledgers left (≈4.5 days), so both the
contract instance and its wasm code were extended by 1,555,200 ledgers (≈90 days, to ledger
7,847,2xx) — a permissionless Soroban operation, no state change:

- instance: tx [`9dfe8f45bb0ec4c572832c5dd7667f0caed94585668ddf74f9969ba98c398bf9`](https://stellar.expert/explorer/testnet/tx/9dfe8f45bb0ec4c572832c5dd7667f0caed94585668ddf74f9969ba98c398bf9)
- wasm code: tx [`1042991d7544fb6be4ed2531b9f95dcafb3d932f5597b9027e4298d3685daa90`](https://stellar.expert/explorer/testnet/tx/1042991d7544fb6be4ed2531b9f95dcafb3d932f5597b9027e4298d3685daa90)

The receipts themselves are `persistent` entries carrying a 30-day `extend_ttl` set when they were
written (≥ 2027-01-14), and every `pay` bumps the entries it touches.

## What is still not verified by a machine

`cargo test` cannot link the Soroban host on the author's 2 GB-per-process machine (Rust hits
`LLVM ERROR: out of memory` while compiling `stellar-xdr`), so the 13 unit tests in
`contracts/bridle/src/test.rs` are type-checked with `cargo check --tests` and their behaviours were
executed one by one on testnet above and in [DEMO-LOG.md](DEMO-LOG.md). On a normal machine
`cargo test` runs them; nothing in them depends on that machine.
