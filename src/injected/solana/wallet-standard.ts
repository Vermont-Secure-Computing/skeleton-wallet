/**
 * Solana adapter for the Wallet Standard (https://github.com/wallet-standard/wallet-standard).
 *
 * Implements the registration protocol and features by hand, so the extension has no
 * runtime dependencies:
 *   standard:connect, standard:disconnect, standard:events,
 *   solana:signTransaction, solana:signAndSendTransaction, solana:signMessage, solana:signIn
 */
import { ERROR, WALLET_NAME } from '../../core/constants';
import { base58ToBytes } from '../../core/encoding';
import { decodeData } from '../../core/checks';
import { withSignature, parseTransaction, signerIndex } from '../../core/solana/wire';
import type { Account, DeliveryResult } from '../../core/types';
import { WalletError, type SkeletonClient } from '../shared/client';
import { ICON } from '../shared/icon';
import { messageInput, signInInput, transactionInput, WS_TO_CAIP } from './envelope';
import { completeSignInFields, sanitizeSignInInput } from '../../core/solana/siws';

const SOLANA_CHAINS = Object.keys(WS_TO_CAIP) as `${string}:${string}`[];
const ACCOUNT_FEATURES = ['solana:signTransaction', 'solana:signAndSendTransaction', 'solana:signMessage', 'solana:signIn'] as const;

// --- minimal Wallet Standard types (structural; matches @wallet-standard/base 1.x) ---

interface WalletAccount {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly chains: readonly `${string}:${string}`[];
  readonly features: readonly `${string}:${string}`[];
  readonly label?: string;
  readonly icon?: string;
}
interface TxInput {
  account: WalletAccount;
  transaction: Uint8Array;
  chain?: string;
  options?: Record<string, unknown>;
}
interface MsgInput {
  account: WalletAccount;
  message: Uint8Array;
}
type ChangeListener = (props: { accounts?: readonly WalletAccount[] }) => void;

function makeAccount(a: Account): WalletAccount {
  return Object.freeze({
    address: a.address,
    publicKey: base58ToBytes(a.address),
    chains: Object.freeze([...SOLANA_CHAINS]), // a Solana address is valid on every cluster
    features: Object.freeze([...ACCOUNT_FEATURES]),
    label: a.label,
  });
}

export class SkeletonSolanaWallet {
  readonly version = '1.0.0' as const;
  readonly name = WALLET_NAME;
  readonly icon = ICON;
  readonly chains = SOLANA_CHAINS;
  readonly features: Record<string, unknown>;

  #accounts: WalletAccount[] = [];
  #listeners = new Set<ChangeListener>();

  constructor(private client: SkeletonClient) {
    const supportedTransactionVersions = Object.freeze(['legacy', 0] as const);
    this.features = Object.freeze({
      'standard:connect': { version: '1.0.0', connect: this.#connect },
      'standard:disconnect': { version: '1.0.0', disconnect: this.#disconnect },
      'standard:events': { version: '1.0.0', on: this.#on },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions, signTransaction: this.#signTransaction },
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions,
        signAndSendTransaction: this.#signAndSendTransaction,
      },
      'solana:signMessage': { version: '1.0.0', signMessage: this.#signMessage },
      'solana:signIn': { version: '1.0.0', signIn: this.#signIn },
    });

    client.onAccountsChanged((accounts) => {
      const sol = accounts.find((a) => a.family === 'solana');
      if (sol && sol.address !== this.#accounts[0]?.address) this.#setAccount(sol);
    });
    client.onDisconnect(() => this.#setAccount(undefined));
  }

  get accounts(): readonly WalletAccount[] {
    return this.#accounts.slice();
  }

  #setAccount(a: Account | undefined) {
    this.#accounts = a ? [makeAccount(a)] : [];
    for (const l of this.#listeners) l({ accounts: this.accounts });
  }

  #on = (event: string, listener: ChangeListener) => {
    if (event !== 'change') return () => {};
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #connect = async (input?: { silent?: boolean }) => {
    try {
      const acct = await this.client.connect({ family: 'solana', via: 'wallet-standard', silent: input?.silent });
      if (acct.address !== this.#accounts[0]?.address) this.#setAccount(acct);
    } catch (e) {
      if (input?.silent) return { accounts: this.accounts }; // silent connect never throws for "not authorised"
      throw e;
    }
    return { accounts: this.accounts };
  };

  #disconnect = async () => {
    await this.client.disconnect();
    this.#setAccount(undefined);
  };

  #checkAccount(account: WalletAccount) {
    if (!this.#accounts.some((a) => a.address === account.address)) {
      throw new WalletError(ERROR.UNAUTHORIZED);
    }
  }

  #signTransaction = async (...inputs: TxInput[]) => {
    const out: { signedTransaction: Uint8Array }[] = [];
    for (const input of inputs) {
      this.#checkAccount(input.account);
      const res = await this.client.requestSignature(
        transactionInput(input.transaction, input.account.address, 'solana:signTransaction', input.chain),
      );
      out.push({ signedTransaction: toSignedTransaction(res, input.transaction, input.account.publicKey) });
    }
    return out;
  };

  #signAndSendTransaction = async (...inputs: TxInput[]) => {
    const out: { signature: Uint8Array }[] = [];
    for (const input of inputs) {
      this.#checkAccount(input.account);
      const res = await this.client.requestSignature(
        transactionInput(input.transaction, input.account.address, 'solana:signAndSendTransaction', input.chain),
      );
      if (res.kind !== 'broadcastReceipt') throw new WalletError(ERROR.MISMATCH);
      out.push({ signature: base58ToBytes(res.txid) });
    }
    return out;
  };

  #signMessage = async (...inputs: MsgInput[]) => {
    const out: { signedMessage: Uint8Array; signature: Uint8Array }[] = [];
    for (const input of inputs) {
      this.#checkAccount(input.account);
      const res = await this.client.requestSignature(messageInput(input.message, input.account.address));
      if (res.kind !== 'signedMessage') throw new WalletError(ERROR.MISMATCH);
      out.push({ signedMessage: input.message, signature: decodeData(res.signature) });
    }
    return out;
  };

  /**
   * Sign-In With Solana: connect (opening the connect window if needed), then sign the
   * SIWS message built from the dApp's fields. One sign window per input.
   */
  #signIn = async (...inputs: unknown[]) => {
    const out: { account: WalletAccount; signedMessage: Uint8Array; signature: Uint8Array; signatureType: 'ed25519' }[] = [];
    for (const raw of inputs.length ? inputs : [{}]) {
      const input = sanitizeSignInInput(raw);
      if (!this.#accounts.length || (input.address && input.address !== this.#accounts[0]!.address)) {
        await this.#connect();
      }
      const account = this.#accounts[0];
      if (!account) throw new WalletError(ERROR.USER_REJECTED);
      if (input.address && input.address !== account.address) {
        throw new WalletError({
          code: ERROR.MISMATCH.code,
          message: `Sign-in requested for ${input.address}, but the connected account is ${account.address}.`,
        });
      }
      const fields = completeSignInFields(input, location.host, account.address);
      const { input: env, message } = signInInput(fields);
      const res = await this.client.requestSignature(env);
      if (res.kind !== 'signedMessage') throw new WalletError(ERROR.MISMATCH);
      out.push({ account, signedMessage: message, signature: decodeData(res.signature), signatureType: 'ed25519' });
    }
    return out;
  };
}

/** Turn whatever the user pasted into the signed transaction bytes the dApp expects. */
export function toSignedTransaction(res: DeliveryResult, original: Uint8Array, pubkey: Uint8Array): Uint8Array {
  if (res.kind === 'signedTransaction') return decodeData(res.data);
  if (res.kind === 'signature') {
    const idx = signerIndex(parseTransaction(original), pubkey);
    return withSignature(original, idx, decodeData(res.data));
  }
  throw new WalletError(ERROR.MISMATCH);
}

// --- registration protocol ---------------------------------------------------

type RegisterApi = { register(wallet: unknown): () => void };

export function registerWallet(wallet: unknown) {
  const callback = ({ register }: RegisterApi) => register(wallet);
  try {
    window.dispatchEvent(new RegisterWalletEvent(callback));
  } catch (e) {
    console.error('wallet-standard:register-wallet event could not be dispatched\n', e);
  }
  try {
    window.addEventListener('wallet-standard:app-ready', (e) => callback((e as CustomEvent<RegisterApi>).detail));
  } catch (e) {
    console.error('wallet-standard:app-ready event listener could not be added\n', e);
  }
}

class RegisterWalletEvent extends Event {
  readonly #detail: (api: RegisterApi) => void;
  get detail() {
    return this.#detail;
  }
  override get type() {
    return 'wallet-standard:register-wallet' as const;
  }
  constructor(callback: (api: RegisterApi) => void) {
    super('wallet-standard:register-wallet', { bubbles: false, cancelable: false, composed: false });
    this.#detail = callback;
  }
}
