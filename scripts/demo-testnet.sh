#!/bin/sh
# End-to-end demo on Stellar testnet: every rule the vault enforces, one after
# another, against the deployed contract. Refusals are expected — the vault must
# say no. Run `node cli/bridle.mjs init` and `node scripts/deploy-testnet.mjs`
# first, then:  sh scripts/demo-testnet.sh
#
# Everything is funded by friendbot; no real money, no secrets in the repo.
set -u
cd "$(dirname "$0")/.." || exit 1

KEYS=.bridle/keys.json
BRIDLE="node cli/bridle.mjs"
addr() { node -e "console.log(JSON.parse(require('fs').readFileSync('$KEYS','utf8'))['$1'].public)"; }

OWNER=$(addr owner)
AGENT=$(addr agent)
MERCHANT=$(addr merchant)
MERCHANT2=$(addr merchant2)
ROGUE=$(addr rogue)
UNLISTED=$(node -e "import('@stellar/stellar-sdk').then(({Keypair})=>console.log(Keypair.random().publicKey()))")

step() { printf '\n\033[1m== %s\033[0m\n' "$1"; }

step "vault before the demo"
$BRIDLE status

step "owner funds the vault with 100 XLM"
$BRIDLE deposit 100 --from "$OWNER"

step "owner sets the reins: 5 XLM per payment, 20 XLM per 24h window"
$BRIDLE set-caps 5 20

step "owner allows two merchants (no per-merchant cap below the vault cap)"
$BRIDLE allow-merchant "$MERCHANT"
$BRIDLE allow-merchant "$MERCHANT2"

step "owner registers one agent"
$BRIDLE add-agent "$AGENT"

step "agent pays inside the policy (three payments, two merchants)"
$BRIDLE pay "$MERCHANT" 2 --memo "batch 1182 / api calls"
$BRIDLE pay "$MERCHANT" 1.5 --memo "batch 1183 / embeddings"
$BRIDLE pay "$MERCHANT2" 1.8 --memo "batch 1184 / data enrichment"

step "agent tries 6 XLM in one payment — over the per-transaction cap"
$BRIDLE pay "$MERCHANT" 6 --memo "over the cap" || true

step "an agent the owner never registered tries to pay"
$BRIDLE pay "$MERCHANT" 1 --memo "not my agent" --agent rogue || true

step "the agent tries a merchant that is not on the allowlist"
$BRIDLE pay "$UNLISTED" 1 --memo "unlisted merchant" || true

step "owner hits the pause switch"
$BRIDLE pause
$BRIDLE pay "$MERCHANT" 1 --memo "while paused" || true
$BRIDLE unpause

step "spending up to the last stroop of the 24h window"
$BRIDLE pay "$MERCHANT" 5 --memo "batch 1185"
$BRIDLE pay "$MERCHANT2" 5 --memo "batch 1186"
$BRIDLE pay "$MERCHANT" 4.7 --memo "batch 1187 / fills the window"

step "one more stroop would cross the window cap"
$BRIDLE pay "$MERCHANT2" 0.1 --memo "would cross the window" || true

step "allowance still visible to the agent before it tries again"
$BRIDLE allowance "$AGENT" "$MERCHANT"

step "receipt chain: on-chain verification and recomputation from events"
$BRIDLE verify

step "full report"
$BRIDLE report
