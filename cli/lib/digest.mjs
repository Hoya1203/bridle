// Receipt-chain digest, byte-for-byte the same recipe as the contract:
//   sha256(prev_hash ‖ id(u64 BE) ‖ ts(u64 BE) ‖ agent(strkey utf8)
//          ‖ merchant(strkey utf8) ‖ amount(i128 BE) ‖ memo_hash(32))
import { createHash } from 'node:crypto';

function u64be(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(value));
  return buf;
}

function i128be(value) {
  let v = BigInt(value);
  if (v < 0n) v += 1n << 128n;
  return Buffer.from(v.toString(16).padStart(32, '0'), 'hex');
}

export function receiptDigest({ prevHash, id, ts, agent, merchant, amount, memoHash }) {
  return createHash('sha256')
    .update(
      Buffer.concat([
        Buffer.from(prevHash),
        u64be(id),
        u64be(ts),
        Buffer.from(agent, 'utf8'),
        Buffer.from(merchant, 'utf8'),
        i128be(amount),
        Buffer.from(memoHash),
      ]),
    )
    .digest();
}

export const ZERO_HASH = Buffer.alloc(32);

/**
 * Walk receipts in id order and recompute every link.
 * Returns { ok, checked, brokenAt, reason }.
 */
export function verifyReceipts(receipts) {
  const ordered = [...receipts].sort((a, b) => Number(a.id - b.id));
  let prev = ZERO_HASH;
  let expected = 1n;
  for (const receipt of ordered) {
    if (BigInt(receipt.id) !== expected) {
      return { ok: false, checked: Number(expected - 1n), brokenAt: Number(receipt.id), reason: 'gap in receipt ids' };
    }
    if (!Buffer.from(receipt.prevHash).equals(prev)) {
      return { ok: false, checked: Number(expected - 1n), brokenAt: Number(receipt.id), reason: 'prev_hash does not match the previous receipt' };
    }
    const digest = receiptDigest(receipt);
    if (!digest.equals(Buffer.from(receipt.hash))) {
      return { ok: false, checked: Number(expected - 1n), brokenAt: Number(receipt.id), reason: 'receipt digest does not match its contents' };
    }
    prev = Buffer.from(receipt.hash);
    expected += 1n;
  }
  return { ok: true, checked: ordered.length, head: prev, brokenAt: null, reason: null };
}
