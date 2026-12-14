// Thin layer over Soroban RPC: read/view calls, signed invocations, events.
import {
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

export const NETWORK_PRESETS = {
  testnet: {
    name: 'testnet',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    passphrase: 'Test SDF Network ; September 2015',
    friendbot: 'https://friendbot.stellar.org',
    horizon: 'https://horizon-testnet.stellar.org',
  },
  mainnet: {
    name: 'mainnet',
    rpcUrl: 'https://mainnet.sorobanrpc.com',
    passphrase: 'Public Global Stellar Network ; September 2015',
    friendbot: null,
    horizon: 'https://horizon.stellar.org',
  },
};

/** Contract error codes, kept in step with `contracts/bridle/src/lib.rs`. */
export const CONTRACT_ERRORS = {
  1: 'NotInitialized',
  2: 'NotOwner',
  3: 'Paused',
  4: 'AgentNotAllowed',
  5: 'MerchantNotAllowed',
  6: 'InvalidAmount',
  7: 'PerTxCapExceeded',
  8: 'WindowCapExceeded',
  9: 'InsufficientBalance',
  10: 'InvalidMerchant',
};

export class ChainError extends Error {
  constructor(message, { code, kind } = {}) {
    super(message);
    this.name = 'ChainError';
    this.code = code ?? null;
    this.kind = kind ?? 'unknown';
    this.contractError = code != null ? CONTRACT_ERRORS[code] ?? `Error${code}` : null;
  }
}

function parseContractError(err) {
  const text = String(err?.message ?? err);
  const hostMatch = text.match(/Error\(Contract, #(\d+)\)/);
  if (hostMatch) {
    const code = Number(hostMatch[1]);
    return new ChainError(
      `contract returned ${CONTRACT_ERRORS[code] ?? `error #${code}`} (#${code})`,
      { code, kind: 'contract' },
    );
  }
  if (/account not found|Account not found/i.test(text)) {
    return new ChainError(text, { kind: 'no-account' });
  }
  return new ChainError(text, { kind: 'rpc' });
}

export class Chain {
  constructor({ rpcUrl, passphrase, contractId, reader }) {
    this.server = new rpc.Server(rpcUrl, { allowHttp: false });
    this.passphrase = passphrase;
    this.contractId = contractId;
    this.reader = reader ?? null;
  }

  get contract() {
    return new Contract(this.contractId);
  }

  _build(sourceAccount, method, args, timeout = 30, contractId = this.contractId) {
    return new TransactionBuilder(sourceAccount, {
      fee: String(Number(BASE_FEE) * 100),
      networkPassphrase: this.passphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(timeout)
      .build();
  }

  /** Simulate a read-only call and return its decoded return value. */
  async read(method, args = [], contractId = this.contractId) {
    if (!this.reader) {
      throw new ChainError('no reader key configured (.bridle/keys.json)', { kind: 'config' });
    }
    const account = await this.server.getAccount(this.reader);
    const tx = this._build(account, method, args, 30, contractId);
    let sim;
    try {
      sim = await this.server.simulateTransaction(tx);
    } catch (err) {
      throw parseContractError(err);
    }
    if (!rpc.Api.isSimulationSuccess(sim)) {
      throw new ChainError(`simulation failed for ${method}`, { kind: 'simulation' });
    }
    return scValToNative(sim.result.retval);
  }

  /**
   * Sign and submit a state-changing call.
   * `dryRun: true` only simulates, so an expected rejection can be shown
   * without touching the ledger.
   */
  async invoke(method, args, keypair, { dryRun = false } = {}) {
    const account = await this.server.getAccount(keypair.publicKey());
    const tx = this._build(account, method, args, 60);
    let prepared;
    try {
      prepared = await this.server.prepareTransaction(tx);
    } catch (err) {
      throw parseContractError(err);
    }
    if (dryRun) {
      const sim = await this.server.simulateTransaction(tx);
      return { simulated: true, result: rpc.Api.isSimulationSuccess(sim) ? scValToNative(sim.result.retval) : null };
    }
    prepared.sign(keypair);
    let sent;
    try {
      sent = await this.server.sendTransaction(prepared);
    } catch (err) {
      throw parseContractError(err);
    }
    if (sent.status === 'ERROR') {
      throw new ChainError(`submission rejected: ${JSON.stringify(sent.errorResult ?? {})}`, {
        kind: 'submit',
      });
    }
    const final = await this._wait(sent.hash);
    if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new ChainError(`transaction ${sent.hash} ended as ${final.status}`, { kind: 'failed-tx' });
    }
    return {
      hash: sent.hash,
      ledger: final.ledger,
      result: final.returnValue ? scValToNative(final.returnValue) : null,
    };
  }

  async _wait(hash, attempts = 30) {
    for (let i = 0; i < attempts; i += 1) {
      const res = await this.server.getTransaction(hash);
      if (res.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return res;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new ChainError(`transaction ${hash} was not confirmed in time`, { kind: 'timeout' });
  }

  async latestLedger() {
    const res = await this.server.getLatestLedger();
    return res.sequence;
  }

  /** All contract events from `startLedger` to the chain head, in order. */
  async events({ startLedger, limit = 200 }) {
    const all = [];
    let cursor;
    let page = 0;
    for (;;) {
      const params = { filters: [{ type: 'contract', contractIds: [this.contractId] }], limit };
      if (cursor) params.cursor = cursor;
      else params.startLedger = startLedger ?? 1;
      const res = await this.server.getEvents(params);
      all.push(...res.events);
      if (!res.events.length || res.events.length < limit) break;
      cursor = res.cursor;
      page += 1;
      if (page > 50) break;
    }
    return all.map(decodeEvent);
  }
}

export function decodeEvent(event) {
  const topics =
    event.topic?.length > 0 ? event.topic.map((t) => scValToNative(t)) : [];
  return {
    id: event.id,
    ledger: event.ledger,
    txHash: event.txHash,
    closedAt: event.ledgerClosedAt,
    contractEventName: topics[1] ?? topics[0] ?? 'unknown',
    topics,
    value: event.value ? scValToNative(event.value) : null,
  };
}

// ---------------------------------------------------------------- arguments

export const scv = {
  address: (value) => nativeToScVal(value, { type: 'address' }),
  i128: (value) => nativeToScVal(BigInt(value), { type: 'i128' }),
  u64: (value) => nativeToScVal(BigInt(value), { type: 'u64' }),
  bool: (value) => nativeToScVal(Boolean(value), { type: 'bool' }),
  string: (value) => nativeToScVal(String(value), { type: 'string' }),
};

/** "1.5" XLM -> 15000000n stroops (7 decimals). */
export function toStroops(text) {
  const clean = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(clean)) throw new ChainError(`not an amount: ${text}`, { kind: 'input' });
  const [whole, frac = ''] = clean.split('.');
  const padded = (frac + '0000000').slice(0, 7);
  return BigInt(whole) * 10_000_000n + BigInt(padded);
}

export function fromStroops(value) {
  const amount = BigInt(value ?? 0);
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}
