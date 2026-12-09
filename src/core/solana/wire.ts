/**
 * Solana transaction wire format: parsing and byte-level edits. No crypto, no dependencies.
 *
 * transaction = shortvec(numSignatures) || signature[64] * n || message
 * message     = [0x80 | version]? || header[3] || shortvec(numKeys) || key[32] * n
 *               || recentBlockhash[32] || shortvec(numIx) || instruction * n || (v0: lookups)
 *
 * The first `numRequiredSignatures` static keys are the signers, in signature-slot order.
 */
import { bytesToBase58 } from '../encoding';

export interface Instruction {
  programIdIndex: number;
  accounts: number[];
  data: Uint8Array;
}

export interface ParsedMessage {
  version: 'legacy' | number;
  numRequiredSignatures: number;
  numReadonlySigned: number;
  numReadonlyUnsigned: number;
  accountKeys: Uint8Array[]; // static keys only
  blockhash: Uint8Array;
  blockhashOffset: number; // within the message
  instructions: Instruction[];
}

export interface ParsedTransaction extends ParsedMessage {
  signatures: Uint8Array[];
  sigOffset: number; // offset of the first signature within the transaction
  message: Uint8Array;
}

class Reader {
  o = 0;
  constructor(readonly b: Uint8Array) {}
  u8(): number {
    if (this.o >= this.b.length) throw new Error('Transaction truncated');
    return this.b[this.o++]!;
  }
  bytes(n: number): Uint8Array {
    if (this.o + n > this.b.length) throw new Error('Transaction truncated');
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  shortvec(): number {
    let v = 0;
    for (let i = 0; i < 3; i++) {
      const byte = this.u8();
      v |= (byte & 0x7f) << (7 * i);
      if ((byte & 0x80) === 0) return v;
    }
    throw new Error('Invalid shortvec');
  }
}

export function parseMessage(msg: Uint8Array): ParsedMessage {
  const r = new Reader(msg);
  let version: 'legacy' | number = 'legacy';
  if (msg[0]! & 0x80) {
    version = r.u8() & 0x7f;
    if (version !== 0) throw new Error(`Unsupported transaction version ${version}`);
  }
  const numRequiredSignatures = r.u8();
  const numReadonlySigned = r.u8();
  const numReadonlyUnsigned = r.u8();
  const nKeys = r.shortvec();
  const accountKeys: Uint8Array[] = [];
  for (let i = 0; i < nKeys; i++) accountKeys.push(r.bytes(32));
  const blockhashOffset = r.o;
  const blockhash = r.bytes(32);
  const nIx = r.shortvec();
  const instructions: Instruction[] = [];
  for (let i = 0; i < nIx; i++) {
    const programIdIndex = r.u8();
    const nAcc = r.shortvec();
    const accounts = Array.from(r.bytes(nAcc));
    const data = r.bytes(r.shortvec());
    instructions.push({ programIdIndex, accounts, data });
  }
  if (numRequiredSignatures > nKeys) throw new Error('Header claims more signers than keys');
  return { version, numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned, accountKeys, blockhash, blockhashOffset, instructions };
}

export function parseTransaction(bytes: Uint8Array): ParsedTransaction {
  const r = new Reader(bytes);
  const nSigs = r.shortvec();
  const sigOffset = r.o;
  const signatures: Uint8Array[] = [];
  for (let i = 0; i < nSigs; i++) signatures.push(r.bytes(64));
  const message = bytes.subarray(r.o);
  const m = parseMessage(message);
  if (m.numRequiredSignatures !== nSigs) throw new Error('Signature count does not match message header');
  return { ...m, signatures, sigOffset, message };
}

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
export const isZero = (b: Uint8Array) => b.every((x) => x === 0);

/** Signature slot of `pubkey`, or -1 if it is not a required signer. */
export function signerIndex(m: ParsedMessage, pubkey: Uint8Array): number {
  for (let i = 0; i < m.numRequiredSignatures; i++) if (eq(m.accountKeys[i]!, pubkey)) return i;
  return -1;
}

/** Copy of the transaction with `sig` placed in slot `index`. */
export function withSignature(tx: Uint8Array, index: number, sig: Uint8Array): Uint8Array {
  const p = parseTransaction(tx);
  if (index < 0 || index >= p.signatures.length) throw new Error('Signer index out of range');
  if (sig.length !== 64) throw new Error('Signature must be 64 bytes');
  const out = tx.slice();
  out.set(sig, p.sigOffset + 64 * index);
  return out;
}

/** Copy of the transaction with a new blockhash and all signatures cleared. */
export function withBlockhash(tx: Uint8Array, blockhash: Uint8Array): Uint8Array {
  const p = parseTransaction(tx);
  const out = tx.slice();
  const msgStart = tx.length - p.message.length;
  out.set(blockhash, msgStart + p.blockhashOffset);
  out.fill(0, p.sigOffset, p.sigOffset + 64 * p.signatures.length);
  return out;
}

export type MessageDiff = 'identical' | 'blockhash-only' | 'different';

export function compareMessages(a: Uint8Array, b: Uint8Array): MessageDiff {
  if (eq(a, b)) return 'identical';
  if (a.length !== b.length) return 'different';
  const off = parseMessage(a).blockhashOffset;
  for (let i = 0; i < a.length; i++) {
    if (i >= off && i < off + 32) continue;
    if (a[i] !== b[i]) return 'different';
  }
  return 'blockhash-only';
}

// --- interpretation -----------------------------------------------------------

const SYSTEM_PROGRAM = new Uint8Array(32); // 11111111111111111111111111111111

/** If the first instruction is SystemProgram.AdvanceNonceAccount, the nonce account. */
export function durableNonceAccount(m: ParsedMessage): Uint8Array | undefined {
  const ix = m.instructions[0];
  if (!ix || !eq(m.accountKeys[ix.programIdIndex] ?? new Uint8Array(), SYSTEM_PROGRAM)) return undefined;
  if (ix.data.length < 4) return undefined;
  const tag = ix.data[0]! | (ix.data[1]! << 8) | (ix.data[2]! << 16) | (ix.data[3]! << 24);
  if (tag !== 4) return undefined; // AdvanceNonceAccount
  const idx = ix.accounts[0];
  return idx === undefined ? undefined : m.accountKeys[idx];
}

const KNOWN_PROGRAMS: Record<string, string> = {
  '11111111111111111111111111111111': 'System',
  ComputeBudget111111111111111111111111111111: 'Compute Budget',
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: 'Token',
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: 'Token-2022',
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: 'Associated Token',
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: 'Memo',
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: 'Jupiter',
};

export function describeTransaction(t: ParsedTransaction): string {
  const programs = [...new Set(t.instructions.map((ix) => bytesToBase58(t.accountKeys[ix.programIdIndex] ?? new Uint8Array())))]
    .map((p) => KNOWN_PROGRAMS[p] ?? `${p.slice(0, 4)}…${p.slice(-4)}`);
  const feePayer = t.accountKeys[0] ? bytesToBase58(t.accountKeys[0]) : '?';
  const v = t.version === 'legacy' ? 'Legacy' : `v${t.version}`;
  return `${v} transaction · ${t.instructions.length} instruction${t.instructions.length === 1 ? '' : 's'} · programs: ${programs.join(', ') || 'none'} · fee payer ${feePayer.slice(0, 4)}…${feePayer.slice(-4)}${t.numRequiredSignatures > 1 ? ` · ${t.numRequiredSignatures} signers` : ''}`;
}
