#!/usr/bin/env node
// Upload the compiled contract and deploy it to testnet with its constructor
// arguments, printing the contract id, wasm hash, and both transaction hashes.
//
//   node scripts/deploy-testnet.mjs \
//     --wasm target/wasm32v1-none/release/bridle.wasm \
//     --owner <G...> --token <C...> \
//     --per-tx-cap 5 --window-cap 20 --window-secs 86400
//
// It reads the throwaway keys from .bridle/keys.json (`bridle init` creates them).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { Operation, TransactionBuilder, Address, xdr, rpc, nativeToScVal } from '@stellar/stellar-sdk';
import { Keypair } from '@stellar/stellar-sdk';
import { Chain, toStroops, scv } from '../cli/lib/chain.mjs';
import { loadConfig, loadKeys, networkOf, saveConfig } from '../cli/lib/config.mjs';

function arg(name, fallback = null) {
  const args = process.argv.slice(2);
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return args[index + 1] ?? true;
}

const network = arg('network', 'testnet');
const net = networkOf({ network });
const wasmPath = arg('wasm', 'target/wasm32v1-none/release/bridle.wasm');
const perTxCap = arg('per-tx-cap', '5');
const windowCap = arg('window-cap', '20');
const windowSecs = String(arg('window-secs', '86400'));

const keys = loadKeys();
if (!keys?.owner) throw new Error('run `node cli/bridle.mjs init` first (creates .bridle/keys.json)');
const owner = Keypair.fromSecret(keys.owner.secret);
const token = arg('token', 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'); // native XLM SAC

const wasm = readFileSync(wasmPath);
const server = new rpc.Server(net.rpcUrl);
const passphrase = net.passphrase;

async function submit(operation, label) {
  const account = await server.getAccount(owner.publicKey());
  let tx = new TransactionBuilder(account, { fee: '1000000', networkPassphrase: passphrase })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  tx = await server.prepareTransaction(tx);
  tx.sign(owner);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`${label}: ${JSON.stringify(sent.errorResult)}`);
  let final;
  for (let i = 0; i < 40; i += 1) {
    final = await server.getTransaction(sent.hash);
    if (final.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (final?.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${label}: ended as ${final?.status}`);
  }
  console.log(`  ${label.padEnd(14)} tx ${sent.hash} (ledger ${final.ledger})`);
  return { hash: sent.hash, ledger: final.ledger };
}

console.log(`deploying ${wasmPath} (${wasm.length} bytes) on ${network}`);
const wasmHash = createHash('sha256').update(wasm).digest();
console.log(`  wasm hash      ${wasmHash.toString('hex')}`);

const upload = await submit(Operation.uploadContractWasm({ wasm }), 'upload');

const deploy = await submit(
  Operation.createCustomContract({
    address: Address.fromString(owner.publicKey()),
    wasmHash,
    constructorArgs: [
      scv.address(arg('owner', owner.publicKey())),
      scv.address(token),
      nativeToScVal(toStroops(perTxCap), { type: 'i128' }),
      nativeToScVal(toStroops(windowCap), { type: 'i128' }),
      nativeToScVal(BigInt(windowSecs), { type: 'u64' }),
    ],
  }),
  'deploy',
);

// The deploy result carries the new contract id.
const latest = await server.getTransaction(deploy.hash);
const contractId = Address.fromScVal(latest.returnValue).toString();

console.log('');
console.log(`contract id    ${contractId}`);
console.log(`deploy tx      ${deploy.hash}`);
console.log(`upload tx      ${upload.hash}`);

const config = loadConfig();
saveConfig({
  ...config,
  contractId,
  token,
  startLedger: Math.min(upload.ledger, deploy.ledger) - 1,
  deployedBy: owner.publicKey(),
});

const deployment = {
  network,
  contractId,
  token,
  wasmHash: wasmHash.toString('hex'),
  uploadTx: upload.hash,
  uploadLedger: upload.ledger,
  deployTx: deploy.hash,
  deployLedger: deploy.ledger,
  owner: owner.publicKey(),
  deployedAt: new Date().toISOString(),
  constructor: {
    perTxCap: `${perTxCap} XLM`,
    windowCap: `${windowCap} XLM`,
    windowSecs: Number(windowSecs),
  },
};
mkdirSync('deployments', { recursive: true });
writeFileSync(`deployments/${network}.json`, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(`written        deployments/${network}.json`);
console.log(`next           node cli/bridle.mjs status`);
