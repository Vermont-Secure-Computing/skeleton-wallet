/**
 * window.solana shim for older dApps that look for a Phantom-style injected provider
 * instead of using Wallet Standard discovery. Delegates to the Wallet Standard wallet.
 *
 * Installed only if no other wallet already defined window.solana. Accepts web3.js
 * Transaction / VersionedTransaction objects (or raw bytes) and returns the same type.
 */
import { ERROR } from '../../core/constants';
import { bytesToBase58 } from '../../core/encoding';
import { WalletError } from '../shared/client';
import type { SkeletonSolanaWallet } from './wallet-standard';

type Listener = (...args: unknown[]) => void;

interface PublicKeyLike {
  toBase58(): string;
  toString(): string;
  toBytes(): Uint8Array;
  toBuffer(): Uint8Array;
  toJSON(): string;
  equals(other: { toBase58(): string }): boolean;
}

function publicKeyLike(address: string, bytes: Uint8Array): PublicKeyLike {
  return Object.freeze({
    toBase58: () => address,
    toString: () => address,
    toJSON: () => address,
    toBytes: () => bytes.slice(),
    toBuffer: () => bytes.slice(),
    equals: (o: { toBase58(): string }) => o?.toBase58?.() === address,
  });
}

type TxLike = Uint8Array | { serialize(opts?: unknown): Uint8Array; version?: unknown; constructor: unknown };

function serialize(tx: TxLike): Uint8Array {
  if (tx instanceof Uint8Array) return tx;
  if ('version' in tx) return new Uint8Array(tx.serialize()); // VersionedTransaction
  return new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false })); // legacy Transaction
}

function rehydrate<T extends TxLike>(original: T, bytes: Uint8Array): T {
  if (original instanceof Uint8Array) return bytes as T;
  const ctor = (original as { constructor: { deserialize?: (b: Uint8Array) => T; from?: (b: Uint8Array) => T } }).constructor;
  if (typeof ctor.deserialize === 'function') return ctor.deserialize(bytes);
  if (typeof ctor.from === 'function') return ctor.from(bytes);
  return bytes as unknown as T;
}

export class LegacySolanaProvider {
  readonly isSkeletonWallet = true;
  isPhantom = false;
  publicKey: PublicKeyLike | null = null;
  #listeners = new Map<string, Set<Listener>>();

  constructor(private wallet: SkeletonSolanaWallet) {
    const events = wallet.features['standard:events'] as { on(e: 'change', l: () => void): void };
    events.on('change', () => this.#sync());
  }

  get isConnected() {
    return this.publicKey !== null;
  }

  #feature<T>(name: string): T {
    return this.wallet.features[name] as T;
  }

  #account() {
    const a = this.wallet.accounts[0];
    if (!a) throw new WalletError(ERROR.UNAUTHORIZED);
    return a;
  }

  #sync() {
    const a = this.wallet.accounts[0];
    const prev = this.publicKey?.toBase58();
    if (a && a.address !== prev) {
      this.publicKey = publicKeyLike(a.address, a.publicKey);
      this.#emit(prev ? 'accountChanged' : 'connect', this.publicKey);
    } else if (!a && prev) {
      this.publicKey = null;
      this.#emit('disconnect');
    }
  }

  async connect(opts?: { onlyIfTrusted?: boolean }) {
    const { connect } = this.#feature<{ connect(i: { silent?: boolean }): Promise<{ accounts: unknown[] }> }>('standard:connect');
    const { accounts } = await connect({ silent: opts?.onlyIfTrusted });
    if (!accounts.length) throw new WalletError(ERROR.USER_REJECTED);
    this.#sync();
    return { publicKey: this.publicKey! };
  }

  async disconnect() {
    await this.#feature<{ disconnect(): Promise<void> }>('standard:disconnect').disconnect();
    this.#sync();
  }

  async signTransaction<T extends TxLike>(tx: T): Promise<T> {
    const { signTransaction } = this.#feature<{
      signTransaction(...i: { account: unknown; transaction: Uint8Array }[]): Promise<{ signedTransaction: Uint8Array }[]>;
    }>('solana:signTransaction');
    const [res] = await signTransaction({ account: this.#account(), transaction: serialize(tx) });
    return rehydrate(tx, res!.signedTransaction);
  }

  async signAllTransactions<T extends TxLike>(txs: T[]): Promise<T[]> {
    const out: T[] = [];
    for (const tx of txs) out.push(await this.signTransaction(tx));
    return out;
  }

  async signAndSendTransaction(tx: TxLike) {
    const { signAndSendTransaction } = this.#feature<{
      signAndSendTransaction(...i: { account: unknown; transaction: Uint8Array }[]): Promise<{ signature: Uint8Array }[]>;
    }>('solana:signAndSendTransaction');
    const [res] = await signAndSendTransaction({ account: this.#account(), transaction: serialize(tx) });
    return { signature: bytesToBase58(res!.signature), publicKey: this.publicKey!.toBase58() };
  }

  async signMessage(message: Uint8Array) {
    const { signMessage } = this.#feature<{
      signMessage(...i: { account: unknown; message: Uint8Array }[]): Promise<{ signature: Uint8Array }[]>;
    }>('solana:signMessage');
    const [res] = await signMessage({ account: this.#account(), message });
    return { signature: res!.signature, publicKey: this.publicKey! };
  }

  /** Phantom-style signIn: returns { address, signedMessage, signature }. */
  async signIn(input?: Record<string, unknown>) {
    const { signIn } = this.#feature<{
      signIn(...i: unknown[]): Promise<{ account: { address: string }; signedMessage: Uint8Array; signature: Uint8Array }[]>;
    }>('solana:signIn');
    const [res] = await signIn(input ?? {});
    this.#sync();
    return { address: this.publicKey!, signedMessage: res!.signedMessage, signature: res!.signature };
  }

  /** Phantom-style request(); only the methods above are supported. */
  async request({ method, params }: { method: string; params?: Record<string, unknown> }) {
    switch (method) {
      case 'connect':
        return this.connect(params as { onlyIfTrusted?: boolean });
      case 'disconnect':
        return this.disconnect();
      case 'signMessage':
        return this.signMessage(params?.message as Uint8Array);
      case 'signIn':
        return this.signIn(params);
      default:
        throw new WalletError(ERROR.UNSUPPORTED_METHOD);
    }
  }

  on(event: string, l: Listener) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, new Set());
    this.#listeners.get(event)!.add(l);
    return this;
  }
  off(event: string, l: Listener) {
    this.#listeners.get(event)?.delete(l);
    return this;
  }
  removeListener(event: string, l: Listener) {
    return this.off(event, l);
  }
  removeAllListeners(event?: string) {
    if (event) this.#listeners.delete(event);
    else this.#listeners.clear();
    return this;
  }
  #emit(event: string, ...args: unknown[]) {
    for (const l of this.#listeners.get(event) ?? []) {
      try {
        l(...args);
      } catch (e) {
        console.error(e);
      }
    }
  }
}

export function installLegacySolana(wallet: SkeletonSolanaWallet): LegacySolanaProvider | undefined {
  if ('solana' in window) return undefined; // another wallet owns it; Wallet Standard still works
  const provider = new LegacySolanaProvider(wallet);
  Object.defineProperty(window, 'solana', { value: provider, configurable: true, writable: false });
  return provider;
}

/** Called once settings arrive: optional Phantom impersonation for dApps that only list Phantom. */
export function applyPhantomImpersonation(provider: LegacySolanaProvider) {
  provider.isPhantom = true;
  if (!('phantom' in window)) {
    Object.defineProperty(window, 'phantom', { value: Object.freeze({ solana: provider }), configurable: true });
  }
}
