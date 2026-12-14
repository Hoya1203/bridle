
== vault before the demo
Bridle vault CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5
  network      testnet
  owner        GAFNNLJYAPCIFDX2FZINYK6ZNBF326DOWA7HJCC5IERRATVAICBFY3FP
  token        CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
  vault balance 0 XLM
  per-tx cap   5 XLM
  window cap   20 XLM / 86400s
  paused       false
  receipts     0
  total paid   0 XLM

== owner funds the vault with 100 XLM
deposited 100 XLM
  tx        bc958655991592e35767993fe21c50c7f90fa17264bc94216482dc8c15544bd0
  ledger    6248496
  balance   100 XLM

== owner sets the reins: 5 XLM per payment, 20 XLM per 24h window
caps set: per-tx 5 XLM, window 20 XLM
  tx        2eea05d61ed7ba93083b4c06ccf583adc9fc5631c5ebe18f1b2cb0d729ccb087

== owner allows two merchants (no per-merchant cap below the vault cap)
merchant allowed GA2AYTA5JZAOX54KF5OH3F6X4CNVZNTRJ64QYKVQUPRBBD47R54ALW3B
  tx        c632ba503bfa498a77b057c579a54feab8860d6f306f6041bb14dd9bd28d97b9
merchant allowed GCIE4DMFIYQMW6SRD7VSCZ2CPWB7BAOWAOAA7UPRGPS6RMYXJQMR5JSF
  tx        380f9f06123af1227ffcfa43e90b5397690c661bd799911d2940d8adeaa4613d

== owner registers one agent
agent added GBZ3UHXX7MTBV7RA4QMLYLN32YLQSLSLT2J4T3CGVOT6OY3YBCFZETS3
  tx        d658a060a11479a1827981388e8c04a64e3a59b8b3f2a7ff76794c8b0ec779fd

== agent pays inside the policy (three payments, two merchants)
paid 2 XLM to GA2AYT…LW3B
  tx        0b377145b0a3232adf97cf836ee0b5861c1fba8a72c11fa7025a3dd21fbc96ff
  ledger    6248501
  receipt   #1 hash b2ba6d6a87566e6a…
  prev      0000000000000000…
paid 1.5 XLM to GA2AYT…LW3B
  tx        c134025e3b773b7ed156d5fcc082de32ca21971b0a743ae33e2c33ff7b54eb6c
  ledger    6248502
  receipt   #2 hash efa0524576bf5653…
  prev      b2ba6d6a87566e6a…
paid 1.8 XLM to GCIE4D…5JSF
  tx        25266c25763d40840d4b78bfcf343906f0db56902af492a36c64ee52e238be0a
  ledger    6248503
  receipt   #3 hash 0dba5cc3c48cc8e0…
  prev      efa0524576bf5653…

== agent tries 6 XLM in one payment — over the per-transaction cap
refused: PerTxCapExceeded (error #7)
  the vault did not move any funds

== an agent the owner never registered tries to pay
refused: AgentNotAllowed (error #4)
  the vault did not move any funds

== the agent tries a merchant that is not on the allowlist
refused: MerchantNotAllowed (error #5)
  the vault did not move any funds

== owner hits the pause switch
vault paused
  tx        25fb585e19e1855f58a79c3fd0432d67632af0076998c82ffc04563b8f5cb012
refused: Paused (error #3)
  the vault did not move any funds
vault resumed
  tx        0246551c11acee5f07ef768b37e3cf3b7eefdf187999dc3582d64f23dd97ade4

== spending up to the last stroop of the 24h window
paid 5 XLM to GA2AYT…LW3B
  tx        feb4983941ee35970cb8fedbe8ffe535dbe1b39f0c9827aab1f5c9b0bbcd8bf4
  ledger    6248507
  receipt   #4 hash 4638a6dcb05be558…
  prev      0dba5cc3c48cc8e0…
paid 5 XLM to GCIE4D…5JSF
  tx        ee697fe1a8f79a139b5393118524936e915e4eef7d120871895a2d699ededb80
  ledger    6248508
  receipt   #5 hash 22e78dde06b8c11c…
  prev      4638a6dcb05be558…
paid 4.7 XLM to GA2AYT…LW3B
  tx        c9a475cf3681a7845309a62862833cd538955fe1c844f468d18363c7224f7115
  ledger    6248509
  receipt   #6 hash 95cf3dd6ecc02665…
  prev      22e78dde06b8c11c…

== one more stroop would cross the window cap
refused: WindowCapExceeded (error #8)
  the vault did not move any funds

== allowance still visible to the agent before it tries again
per-tx cap     5 XLM
window cap     20 XLM
spent (agent)  20 XLM
spent (pair)   13.2 XLM
window resets  2026-12-15T16:35:58.000Z
vault balance  80 XLM

== receipt chain: on-chain verification and recomputation from events
Bridle verify · CCNXKKZWNZWZRTAR5G3S6FWC7BWTKUKQ7Z3AEB27ZNUIAFBTPGTO46N5
  receipts on chain       6
  receipts from events    6
  contract verify_chain   true
  recomputed from events  ok
  chain head identical    yes (95cf3dd6ecc026653ab5ca04…)

VERIFIED — recorded spending matches what the chain says happened

== full report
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
