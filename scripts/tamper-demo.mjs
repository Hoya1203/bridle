#!/usr/bin/env node
// Shows what the receipt chain is for: a forged copy of the payment log does
// not verify, and even a "relinked" forgery (recomputed hashes) does not match
// the chain head the contract holds on-chain.
//
//   node scripts/tamper-demo.mjs
import { Chain, fromStroops } from '../cli/lib/chain.mjs';
import { loadConfig, loadKeys, networkOf } from '../cli/lib/config.mjs';
import { receiptDigest, verifyReceipts, ZERO_HASH } from '../cli/lib/digest.mjs';

const config = loadConfig();
const keys = loadKeys();
const net = networkOf(config);
const chain = new Chain({
  rpcUrl: config.rpcUrl,
  passphrase: config.passphrase,
  contractId: config.contractId,
  reader: keys.owner.public,
});

const events = await chain.events({ startLedger: config.startLedger ?? 1 });
const payments = events
  .filter((event) => event.contractEventName === 'pay')
  .map((event) => {
    const [id, ts, merchant, amount, memoHash, prevHash, hash] = event.value;
    return { id, ts, agent: event.topics[2], merchant, amount, memoHash, prevHash, hash };
  });

const onChainHead = Buffer.from(await chain.read('chain_head'));
console.log(`contract        ${config.contractId}`);
console.log(`receipts        ${payments.length}`);
console.log(`on-chain head   ${onChainHead.toString('hex').slice(0, 32)}…`);
console.log('');

const honest = verifyReceipts(payments);
console.log(`1. as recorded            ${honest.ok ? 'OK' : 'BROKEN'} — ${honest.checked} receipts, head ${Buffer.from(honest.head).toString('hex').slice(0, 16)}…`);

// 2. Rewrite the amount of receipt #2 and leave the hashes alone.
const forged = payments.map((payment) => ({ ...payment }));
forged[1] = { ...forged[1], amount: forged[1].amount + 50_000_000n };
const naive = verifyReceipts(forged);
console.log(`2. amount of #2 rewritten ${naive.ok ? 'OK (bad!)' : `DETECTED at #${naive.brokenAt} — ${naive.reason}`}`);
console.log(`   claimed 50 XLM extra: #2 now reads ${fromStroops(forged[1].amount)} XLM`);

// 3. A smarter forger recomputes every hash from #2 onward so the links line up.
const relinked = payments.map((payment) => ({ ...payment }));
relinked[1] = { ...relinked[1], amount: relinked[1].amount + 50_000_000n };
let prev = Buffer.from(relinked[0].hash);
for (let i = 1; i < relinked.length; i += 1) {
  relinked[i] = { ...relinked[i], prevHash: prev };
  relinked[i].hash = receiptDigest(relinked[i]);
  prev = relinked[i].hash;
}
const selfConsistent = verifyReceipts(relinked);
const headMatches = selfConsistent.head && Buffer.from(selfConsistent.head).equals(onChainHead);
console.log(`3. relinked forgery       ${selfConsistent.ok ? 'internally consistent' : 'broken'}; head matches contract: ${headMatches ? 'YES (bad!)' : 'NO → DETECTED'}`);
console.log(`   forged head ${Buffer.from(selfConsistent.head ?? ZERO_HASH).toString('hex').slice(0, 32)}…`);
console.log('');
console.log(honest.ok && !naive.ok && !headMatches
  ? 'The chain catches both a careless edit and a fully relinked rewrite.'
  : 'Unexpected result — investigate.');
