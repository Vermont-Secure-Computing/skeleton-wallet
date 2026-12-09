/**
 * Chain-agnostic client used by every adapter (Wallet Standard, EIP-1193, ...).
 * Adapters translate their interface's calls into these and map errors back.
 */
import { ENVELOPE_VERSION, type Account, type ChainFamily, type ChainRef, type ConnectReply, type ConnectSettlement, type Connection, type DeliveryResult, type ExportEnvelope, type RejectReason, type Settings, type Settlement, type SignReply, type WalletInterface } from '../../core/types';
import { ERROR } from '../../core/constants';
import { randomId } from '../../core/util';
import { onPush, request } from './rpc';
import { PendingRegistry } from './pending';

export class WalletError extends Error {
  readonly code: number;
  readonly reason?: RejectReason;
  constructor(e: { code: number; message: string }, reason?: RejectReason) {
    super(e.message);
    this.name = 'WalletError';
    this.code = e.code;
    this.reason = reason;
  }
}

const REASON_ERROR: Record<RejectReason, { code: number; message: string }> = {
  'user-rejected': ERROR.USER_REJECTED,
  'broadcast-externally': ERROR.BROADCAST_EXTERNALLY,
  'rebuild-forbidden': ERROR.REBUILD_FORBIDDEN,
  mismatch: ERROR.MISMATCH,
  unsupported: ERROR.UNSUPPORTED_METHOD,
  expired: { code: ERROR.USER_REJECTED.code, message: 'The signing request expired.' },
};

export type SignInput = Omit<ExportEnvelope, 'version' | 'envelopeId' | 'createdAt' | 'dappOrigin' | 'dappTitle'>;

type Listener = (accounts: Account[]) => void;

export class SkeletonClient {
  private connects = new PendingRegistry<ConnectSettlement>();
  private signs = new PendingRegistry<Settlement>();
  private accountListeners = new Set<Listener>();
  private disconnectListeners = new Set<() => void>();

  constructor() {
    onPush((m) => {
      switch (m.type) {
        case 'connectSettled':
          this.connects.settle(m.requestId, m.settlement);
          break;
        case 'signSettled':
          this.signs.settle(m.envelopeId, m.settlement);
          break;
        case 'accountsChanged':
          this.accountListeners.forEach((l) => l(m.accounts));
          break;
        case 'disconnected':
          this.disconnectListeners.forEach((l) => l());
          break;
      }
    });
  }

  async getConnection(): Promise<Connection | null> {
    const r = await request<Connection | null>({ type: 'getConnection' });
    return r.ok ? r.value : null;
  }

  async getSettings(): Promise<Settings | null> {
    const r = await request<Settings>({ type: 'getSettings' });
    return r.ok ? r.value : null;
  }

  /**
   * Ask for an account. Opens the connect window unless this origin is already
   * connected for the family (and chain, if given). `silent` never opens a window.
   */
  async connect(opts: { family: ChainFamily; chain?: ChainRef; via: WalletInterface; silent?: boolean }): Promise<Account> {
    const requestId = randomId();
    const settled = this.connects.wait(requestId);
    const r = await request<ConnectReply>({
      type: 'connect',
      silent: opts.silent,
      request: { requestId, dappTitle: document.title || undefined, family: opts.family, chain: opts.chain, via: opts.via },
    });
    if (!r.ok) {
      this.connects.drop(requestId);
      throw new WalletError(r.error);
    }
    if (r.value.status === 'connected') {
      this.connects.drop(requestId);
      return r.value.account;
    }
    const s = await settled;
    if (!s.ok) throw new WalletError(ERROR.USER_REJECTED, s.reason === 'expired' ? 'expired' : 'user-rejected');
    return s.account;
  }

  async disconnect(): Promise<void> {
    await request({ type: 'disconnect' });
  }

  /**
   * Hand a payload to the user. Resolves with whatever they pasted back;
   * rejects with WalletError for rejections and external broadcasts.
   */
  async requestSignature(input: SignInput): Promise<DeliveryResult> {
    const envelopeId = randomId();
    const envelope: Omit<ExportEnvelope, 'dappOrigin'> = {
      ...input,
      version: ENVELOPE_VERSION,
      envelopeId,
      createdAt: Date.now(),
      dappTitle: document.title || undefined,
    };
    const settled = this.signs.wait(envelopeId);
    const r = await request<SignReply>({ type: 'requestSignature', envelope });
    if (!r.ok) {
      this.signs.drop(envelopeId);
      throw new WalletError(r.error);
    }
    const s = await settled;
    if (!s.ok) {
      const base = REASON_ERROR[s.reason];
      throw new WalletError(s.message ? { code: base.code, message: s.message } : base, s.reason);
    }
    return s.result;
  }

  onAccountsChanged(l: Listener) {
    this.accountListeners.add(l);
    return () => this.accountListeners.delete(l);
  }

  onDisconnect(l: () => void) {
    this.disconnectListeners.add(l);
    return () => this.disconnectListeners.delete(l);
  }
}
