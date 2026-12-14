#!/usr/bin/env node
// bridle — owner/agent CLI for the Bridle spend-policy vault.
//
//   bridle init --contract C... --token C... [--start-ledger N]
//   bridle status | policy | allowance <agent> <merchant>
//   bridle deposit <xlm> | withdraw <xlm> --to <address>
//   bridle add-agent <address> [--per-tx X] [--window X]
//   bridle allow-merchant <address> [--per-tx X] [--window X]
//   bridle pay <merchant> <xlm> [--memo text]
//   bridle report | verify | receipt <id>
import { existsSync, readFileSync } from 'node:fs';
import { Keypair } from '@stellar/stellar-sdk';
import { Chain, ChainError, fromStroops, scv, toStroops } from './lib/chain.mjs';
import { loadConfig, loadKeys, networkOf, saveConfig, saveKeys } from './lib/config.mjs';
import { receiptDigest, verifyReceipts, ZERO_HASH } from './lib/digest.mjs';

const args = process.argv.slice(2);
const command = args[0];
const rest = args.slice(1);

function flag(name, fallback = null) {
  const index = rest.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return rest[index + 1] ?? true;
}
function positional() {
  const out = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i].startsWith('--')) i += 1;
    else out.push(rest[i]);
  }
  return out;
}
const has = (name) => rest.includes(`--${name}`);

const gold = (text) => `\u001b[33m${text}\u001b[0m`;
const dim = (text) => `\u001b[2m${text}\u001b[0m`;
const green = (text) => `\u001b[32m${text}\u001b[0m`;
const red = (text) => `\u001b[31m${text}\u001b[0m`;

function short(address, head = 6, tail = 4) {
  if (!address) return '—';
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

function pad(text, width) {
  return String(text).padEnd(width);
}

function hex(buffer) {
  return Buffer.from(buffer).toString('hex');
}

function setup({ needContract = true } = {}) {
  const config = loadConfig();
  if (needContract && !config.contractId) {
    throw new Error('config has no contractId — run `bridle init --contract <id>`');
  }
  const keys = loadKeys();
  if (!keys?.owner) throw new Error('no keys — run `bridle init`');
  const net = networkOf(config);
  if (!config.rpcUrl) throw new Error('config has no rpcUrl');
  const chain = new Chain({
    rpcUrl: config.rpcUrl,
    passphrase: config.passphrase,
    contractId: config.contractId,
    reader: keys.owner.public,
  });
  const signer = (role) => {
    const entry = keys[role];
    if (!entry) throw new Error(`no ${role} key in .bridle/keys.json`);
    return Keypair.fromSecret(entry.secret);
  };
  return { config, keys, chain, signer, net };
}

async function fundWithFriendbot(net, publicKey) {
  if (!net.friendbot) return false;
  const res = await fetch(`${net.friendbot}?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    const body = await res.text();
    if (!/already funded|createAccountAlreadyExist/i.test(body)) {
      throw new Error(`friendbot refused ${publicKey}: ${res.status} ${body.slice(0, 120)}`);
    }
  }
  return true;
}

function newKey() {
  const keypair = Keypair.random();
  return { public: keypair.publicKey(), secret: keypair.secret() };
}

async function cmdInit() {
  const network = flag('network', 'testnet');
  const net = networkOf({ network });
  const keysPath = '.bridle/keys.json';
  let keys = existsSync(keysPath) && !has('reset') ? loadKeys() : null;
  if (!keys) {
    // owner + one agent + two merchants + one unregistered "rogue" agent,
    // so the demo can show every refusal without inventing extra material.
    keys = {
      owner: newKey(),
      agent: newKey(),
      merchant: newKey(),
      merchant2: newKey(),
      rogue: newKey(),
    };
    console.log('generated throwaway keys:');
    for (const [role, entry] of Object.entries(keys)) console.log(`  ${pad(role, 9)} ${entry.public}`);
    for (const entry of Object.values(keys)) await fundWithFriendbot(net, entry.public);
    console.log(dim('funded each account with friendbot (10,000 XLM)'));
    saveKeys(keys);
  } else {
    console.log(`keys already present in ${keysPath} (use --reset to regenerate)`);
  }

  const existing = existsSync('.bridle/config.json') ? loadConfig() : {};
  const config = {
    network,
    rpcUrl: flag('rpc-url', existing.rpcUrl ?? net.rpcUrl),
    passphrase: existing.passphrase ?? net.passphrase,
    token: flag('token', existing.token ?? null),
    contractId: flag('contract', existing.contractId ?? null),
    startLedger: Number(flag('start-ledger', existing.startLedger ?? 0)) || null,
    deployedBy: existing.deployedBy ?? null,
  };
  saveConfig(config);
  console.log(`config written to .bridle/config.json`);
  if (!config.contractId) console.log(dim('contract id still unset — run `bridle init --contract <id> --token <id>`'));
  return 0;
}

async function cmdStatus() {
  const { chain, config } = setup();
  const policy = await chain.read('policy');
  const count = await chain.read('receipt_count');
  const head = await chain.read('chain_head');
  const total = await chain.read('total_spent');
  const balance = await chain.read('balance', [scv.address(config.contractId)], config.token);
  console.log(`${gold('Bridle vault')} ${config.contractId}`);
  console.log(`  network      ${config.network}`);
  console.log(`  owner        ${policy.owner}`);
  console.log(`  token        ${policy.token}`);
  console.log(`  vault balance ${fromStroops(balance)} XLM`);
  console.log(`  per-tx cap   ${policy.per_tx_cap === 0n ? 'unlimited' : `${fromStroops(policy.per_tx_cap)} XLM`}`);
  console.log(`  window cap   ${policy.window_cap === 0n ? 'unlimited' : `${fromStroops(policy.window_cap)} XLM / ${policy.window_secs}s`}`);
  console.log(`  paused       ${policy.paused}`);
  console.log(`  receipts     ${count}${head ? ` · head ${hex(head).slice(0, 16)}…` : ''}`);
  console.log(`  total paid   ${fromStroops(total)} XLM`);
  return 0;
}

async function cmdPolicy() {
  const { chain } = setup();
  console.log(JSON.stringify(await chain.read('policy'), (_, value) => (typeof value === 'bigint' ? value.toString() : value), 2));
  return 0;
}

async function cmdAllowance([agent, merchant]) {
  const { chain } = setup();
  const value = await chain.read('allowance', [scv.address(agent), scv.address(merchant)]);
  console.log(`per-tx cap     ${value.per_tx_cap === 0n ? 'unlimited' : `${fromStroops(value.per_tx_cap)} XLM`}`);
  console.log(`window cap     ${value.window_cap === 0n ? 'unlimited' : `${fromStroops(value.window_cap)} XLM`}`);
  console.log(`spent (agent)  ${fromStroops(value.agent_window_spent)} XLM`);
  console.log(`spent (pair)   ${fromStroops(value.pair_window_spent)} XLM`);
  console.log(`window resets  ${new Date(Number(value.window_resets_at) * 1000).toISOString()}`);
  console.log(`vault balance  ${fromStroops(value.balance)} XLM`);
  return 0;
}

async function cmdDeposit([amount]) {
  const { chain, signer, keys } = setup();
  const from = flag('from', keys.owner.public);
  const result = await chain.invoke('deposit', [scv.address(from), scv.i128(toStroops(amount))], signer('owner'));
  console.log(green(`deposited ${amount} XLM`));
  console.log(`  tx        ${result.hash}`);
  console.log(`  ledger    ${result.ledger}`);
  console.log(`  balance   ${fromStroops(result.result)} XLM`);
  return 0;
}

async function cmdWithdraw([amount]) {
  const { chain, signer, keys } = setup();
  const to = flag('to', keys.owner.public);
  const result = await chain.invoke('withdraw', [scv.address(to), scv.i128(toStroops(amount))], signer('owner'));
  console.log(green(`withdrew ${amount} XLM`));
  console.log(`  tx        ${result.hash}`);
  console.log(`  balance   ${fromStroops(result.result)} XLM`);
  return 0;
}

async function cmdAddAgent([address]) {
  const { chain, signer } = setup();
  const perTx = flag('per-tx', '0');
  const window = flag('window', '0');
  const result = await chain.invoke(
    'add_agent',
    [scv.address(address), scv.i128(toStroops(perTx)), scv.i128(toStroops(window))],
    signer('owner'),
  );
  console.log(green(`agent added ${address}`));
  console.log(`  tx        ${result.hash}`);
  return 0;
}

async function cmdRemoveAgent([address]) {
  const { chain, signer } = setup();
  const result = await chain.invoke('remove_agent', [scv.address(address)], signer('owner'));
  console.log(green(`agent removed ${address}`));
  console.log(`  tx        ${result.hash}`);
  return 0;
}

async function cmdAllowMerchant([address]) {
  const { chain, signer } = setup();
  const perTx = flag('per-tx', '0');
  const window = flag('window', '0');
  const result = await chain.invoke(
    'allow_merchant',
    [scv.address(address), scv.i128(toStroops(perTx)), scv.i128(toStroops(window))],
    signer('owner'),
  );
  console.log(green(`merchant allowed ${address}`));
  console.log(`  tx        ${result.hash}`);
  return 0;
}

async function cmdRevokeMerchant([address]) {
  const { chain, signer } = setup();
  const result = await chain.invoke('revoke_merchant', [scv.address(address)], signer('owner'));
  console.log(green(`merchant revoked ${address}`));
  console.log(`  tx        ${result.hash}`);
  return 0;
}

async function cmdSetCaps([perTx, window]) {
  const { chain, signer } = setup();
  const result = await chain.invoke(
    'set_caps',
    [scv.i128(toStroops(perTx)), scv.i128(toStroops(window))],
    signer('owner'),
  );
  console.log(green(`caps set: per-tx ${perTx} XLM, window ${window} XLM`));
  console.log(`  tx        ${result.hash}`);
  return 0;
}

async function cmdPause(paused) {
  const { chain, signer } = setup();
  const result = await chain.invoke('set_paused', [scv.bool(paused)], signer('owner'));
  console.log(green(`vault ${paused ? 'paused' : 'resumed'}`));
  console.log(`  tx        ${result.hash}`);
  return 0;
}

async function cmdPay([merchant, amount]) {
  const { chain, signer, keys } = setup();
  const agentRole = flag('agent', 'agent');
  const agent = keys[agentRole];
  if (!agent) throw new Error(`no ${agentRole} key`);
  const memo = flag('memo', '');
  const dryRun = has('dry-run');
  try {
    const result = await chain.invoke(
      'pay',
      [scv.address(agent.public), scv.address(merchant), scv.i128(toStroops(amount)), scv.string(memo)],
      signer(agentRole),
      { dryRun },
    );
    if (dryRun) {
      console.log(green('payment would be allowed'));
      return 0;
    }
    const receipt = result.result;
    console.log(green(`paid ${amount} XLM to ${short(merchant)}`));
    console.log(`  tx        ${result.hash}`);
    console.log(`  ledger    ${result.ledger}`);
    console.log(`  receipt   #${receipt.id} hash ${hex(receipt.hash).slice(0, 16)}…`);
    console.log(`  prev      ${hex(receipt.prev_hash).slice(0, 16)}…`);
    return 0;
  } catch (err) {
    if (err instanceof ChainError && err.contractError) {
      console.log(red(`refused: ${err.contractError} (error #${err.code})`));
      console.log(dim(`  the vault did not move any funds`));
      return 2;
    }
    throw err;
  }
}

async function cmdReceipt([id]) {
  const { chain } = setup();
  const receipt = await chain.read('receipt', [scv.u64(BigInt(id))]);
  if (!receipt) {
    console.log(red(`no receipt #${id}`));
    return 1;
  }
  const digest = receiptDigest({
    prevHash: receipt.prev_hash,
    id: receipt.id,
    ts: receipt.ts,
    agent: receipt.agent,
    merchant: receipt.merchant,
    amount: receipt.amount,
    memoHash: receipt.memo_hash,
  });
  console.log(`receipt #${receipt.id}  ${new Date(Number(receipt.ts) * 1000).toISOString()}`);
  console.log(`  agent     ${receipt.agent}`);
  console.log(`  merchant  ${receipt.merchant}`);
  console.log(`  amount    ${fromStroops(receipt.amount)} XLM`);
  console.log(`  memo_hash ${hex(receipt.memo_hash)}`);
  console.log(`  prev      ${hex(receipt.prev_hash)}`);
  console.log(`  hash      ${hex(receipt.hash)}`);
  console.log(`  recomputed ${hex(digest)} ${digest.equals(Buffer.from(receipt.hash)) ? green('match') : red('MISMATCH')}`);
  return 0;
}

async function collectPayments(chain, config) {
  const events = await chain.events({ startLedger: config.startLedger ?? 1 });
  const payments = [];
  for (const event of events) {
    if (event.contractEventName !== 'pay') continue;
    const [id, ts, merchant, amount, memoHash, prevHash, hash] = event.value;
    const agent = event.topics[2];
    payments.push({
      id,
      ts,
      agent,
      merchant,
      amount,
      memoHash,
      prevHash,
      hash,
      ledger: event.ledger,
      txHash: event.txHash,
    });
  }
  return { events, payments };
}

async function cmdReport() {
  const { chain, config } = setup();
  const { payments } = await collectPayments(chain, config);
  const onChainCount = await chain.read('receipt_count');
  const onChainHead = await chain.read('chain_head');
  const onChainVerify = await chain.read('verify_chain');
  const total = await chain.read('total_spent');
  const policy = await chain.read('policy');

  console.log(`${gold('Bridle report')} · ${config.contractId}`);
  console.log(`per-tx cap ${policy.per_tx_cap === 0n ? 'unlimited' : `${fromStroops(policy.per_tx_cap)} XLM`} · window ${policy.window_cap === 0n ? 'unlimited' : `${fromStroops(policy.window_cap)} XLM / ${policy.window_secs}s`} · paused ${policy.paused}`);
  console.log('');
  if (!payments.length) {
    console.log(dim('no payments yet'));
  } else {
    console.log(`${pad('#', 4)}${pad('ledger', 10)}${pad('when', 22)}${pad('merchant', 14)}${pad('amount', 12)}hash`);
    for (const payment of payments) {
      console.log(
        `${pad(payment.id, 4)}${pad(payment.ledger, 10)}${pad(new Date(Number(payment.ts) * 1000).toISOString().slice(0, 19), 22)}${pad(short(payment.merchant), 14)}${pad(`${fromStroops(payment.amount)} XLM`, 12)}${hex(payment.hash).slice(0, 12)}…`,
      );
    }
    const byMerchant = new Map();
    for (const payment of payments) {
      byMerchant.set(payment.merchant, (byMerchant.get(payment.merchant) ?? 0n) + BigInt(payment.amount));
    }
    console.log('');
    for (const [merchant, sum] of byMerchant) console.log(`  ${merchant}  ${fromStroops(sum)} XLM`);
  }

  const chainCheck = verifyReceipts(payments);
  console.log('');
  console.log(`on-chain receipts  ${onChainCount}`);
  console.log(`on-chain total     ${fromStroops(total)} XLM`);
  console.log(`on-chain verify    ${onChainVerify ? green('true') : red('false')}`);
  console.log(
    `event recompute    ${chainCheck.ok ? green(`ok (${chainCheck.checked} receipts)`) : red(`BROKEN at #${chainCheck.brokenAt}: ${chainCheck.reason}`)}`,
  );
  if (chainCheck.head && onChainHead) {
    const same = Buffer.from(chainCheck.head).equals(Buffer.from(onChainHead));
    console.log(`head matches       ${same ? green('yes') : red('no')}`);
  }
  return chainCheck.ok && onChainVerify ? 0 : 1;
}

async function cmdVerify() {
  const { chain, config } = setup();
  const { payments } = await collectPayments(chain, config);
  const onChainVerify = await chain.read('verify_chain');
  const count = await chain.read('receipt_count');
  const head = await chain.read('chain_head');
  const check = verifyReceipts(payments);
  const headMatches = Boolean(head && check.head && Buffer.from(check.head).equals(Buffer.from(head)));
  console.log(`${gold('Bridle verify')} · ${config.contractId}`);
  console.log(`  receipts on chain       ${count}`);
  console.log(`  receipts from events    ${payments.length}`);
  console.log(`  contract verify_chain   ${onChainVerify ? green('true') : red('false')}`);
  console.log(`  recomputed from events  ${check.ok ? green('ok') : red(`broken at #${check.brokenAt}`)}`);
  console.log(`  chain head identical    ${headMatches ? green('yes') : red('no')}${head ? ` (${hex(head).slice(0, 24)}…)` : ''}`);
  const ok = onChainVerify && check.ok && headMatches && Number(count) === payments.length;
  console.log('');
  console.log(ok ? green('VERIFIED — recorded spending matches what the chain says happened') : red('NOT VERIFIED'));
  return ok ? 0 : 1;
}

async function main() {
  switch (command) {
    case 'init':
      return cmdInit();
    case 'status':
      return cmdStatus();
    case 'policy':
      return cmdPolicy();
    case 'allowance':
      return cmdAllowance(positional());
    case 'deposit':
      return cmdDeposit(positional());
    case 'withdraw':
      return cmdWithdraw(positional());
    case 'add-agent':
      return cmdAddAgent(positional());
    case 'remove-agent':
      return cmdRemoveAgent(positional());
    case 'allow-merchant':
      return cmdAllowMerchant(positional());
    case 'revoke-merchant':
      return cmdRevokeMerchant(positional());
    case 'set-caps':
      return cmdSetCaps(positional());
    case 'pause':
      return cmdPause(true);
    case 'unpause':
      return cmdPause(false);
    case 'pay':
      return cmdPay(positional());
    case 'receipt':
      return cmdReceipt(positional());
    case 'report':
      return cmdReport();
    case 'verify':
      return cmdVerify();
    case 'digest-paper':
      // prints the recipe, handy when comparing against the Rust implementation
      console.log(readFileSync(new URL('./lib/digest.mjs', import.meta.url), 'utf8').split('\n').slice(0, 4).join('\n'));
      return 0;
    default:
      console.log(`bridle — spend-policy vault for Stellar agents

usage: bridle <command> [options]

  init --contract <C...> --token <C...> [--start-ledger N] [--reset]
  status | report | verify | policy
  allowance <agent> <merchant>
  deposit <xlm> [--from <G...>]
  withdraw <xlm> [--to <G...>]
  add-agent <G...> [--per-tx <xlm>] [--window <xlm>]
  remove-agent <G...>
  allow-merchant <G...> [--per-tx <xlm>] [--window <xlm>]
  revoke-merchant <G...>
  set-caps <per-tx xlm> <window xlm>
  pause | unpause
  pay <merchant G...> <xlm> [--memo text] [--agent agent] [--dry-run]
  receipt <id>

state lives in ./.bridle/ (git-ignored, throwaway testnet keys)`);
      return command ? 1 : 0;
  }
}

main()
  .then((code) => {
    process.exitCode = code ?? 0;
  })
  .catch((err) => {
    if (err instanceof ChainError) {
      console.error(red(`error: ${err.message}`));
      if (err.code != null) console.error(dim(`contract error code ${err.code}`));
    } else {
      console.error(red(`error: ${err.message}`));
    }
    process.exitCode = 1;
  });
