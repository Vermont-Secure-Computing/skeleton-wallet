/**
 * skeleton-wallet core contract.
 *
 * This file is the contract between the injected adapters, the content bridge,
 * the background worker, the popup and every offline script. Change it with care
 * and bump ENVELOPE_VERSION when the ExportEnvelope or DeliveryResult shapes change.
 *
 * Invariants (see docs/architecture.md):
 *  - No private keys, no crypto libraries, no network access anywhere in the extension.
 *  - Addresses are entered by hand by the user; the extension never derives or fetches them.
 */

// ---------------------------------------------------------------------------
// Chains
// ---------------------------------------------------------------------------

/** Chain family: one per signing/encoding model, not per network. */
export type ChainFamily = 'solana' | 'evm' | 'bitcoin' | 'sui' | 'aptos' | 'cosmos' | 'ton';

/**
 * A specific network, as a CAIP-2 identifier.
 * Examples: "eip155:1", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
 * "bip122:000000000019d6689c085ae165831e93".
 */
export type ChainRef = `${string}:${string}`;

/** A user-entered public address on one network. */
export interface Account {
  family: ChainFamily;
  chain: ChainRef;
  address: string;
  /** Optional label the user typed, e.g. "Ledger cold #1". */
  label?: string;
}

// ---------------------------------------------------------------------------
// dApp-facing interfaces (one adapter each)
// ---------------------------------------------------------------------------

export type WalletInterface =
  | 'wallet-standard' // Solana, Sui, Aptos (registerWallet / getWallets)
  | 'eip1193' // window.ethereum + EIP-6963 announce
  | 'solana-legacy' // window.solana shim
  | 'unisat' // window.unisat
  | 'sats-connect' // Xverse-style Bitcoin provider
  | 'keplr' // window.keplr
  | 'tonconnect-js'; // TON Connect injected JS bridge

// ---------------------------------------------------------------------------
// Signing methods
// ---------------------------------------------------------------------------

export type SolanaMethod =
  | 'solana:signTransaction'
  | 'solana:signAndSendTransaction'
  | 'solana:signMessage'
  | 'solana:signIn';

export type EvmMethod =
  | 'evm:eth_signTransaction'
  | 'evm:eth_sendTransaction'
  | 'evm:personal_sign'
  | 'evm:eth_signTypedData_v4';

export type BitcoinMethod = 'bitcoin:signPsbt' | 'bitcoin:signMessage' | 'bitcoin:sendBitcoin';

export type SuiMethod = 'sui:signTransaction' | 'sui:signAndExecuteTransaction' | 'sui:signPersonalMessage';

export type AptosMethod = 'aptos:signTransaction' | 'aptos:signMessage';

export type CosmosMethod = 'cosmos:signDirect' | 'cosmos:signAmino' | 'cosmos:signArbitrary';

export type TonMethod = 'ton:sendTransaction' | 'ton:signData';

export type SignMethod =
  | SolanaMethod
  | EvmMethod
  | BitcoinMethod
  | SuiMethod
  | AptosMethod
  | CosmosMethod
  | TonMethod;

/** Methods whose dApp-facing result is a transaction id, not signed bytes. */
export type SendMethod =
  | 'solana:signAndSendTransaction'
  | 'evm:eth_sendTransaction'
  | 'bitcoin:sendBitcoin'
  | 'sui:signAndExecuteTransaction'
  | 'ton:sendTransaction';

// ---------------------------------------------------------------------------
// Export envelope (extension -> user's signing pipeline)
// ---------------------------------------------------------------------------

export const ENVELOPE_VERSION = 1 as const;

export type Encoding = 'base64' | 'base58' | 'hex' | 'utf8' | 'json';

export interface EncodedData {
  encoding: Encoding;
  data: string;
}

/**
 * Freshness constraint carried by the payload, so the popup and offline scripts
 * know whether and how the transaction can go stale.
 */
export type Expiry =
  | { kind: 'none' } // Bitcoin PSBT, messages
  | { kind: 'solana-blockhash'; blockhash: string } // ~150 blocks
  | { kind: 'solana-durable-nonce'; nonceAccount: string; nonce: string }
  | { kind: 'evm-nonce'; nonce?: string } // undefined = script must fill it
  | { kind: 'other'; note: string };

/**
 * Whether the user's pipeline may rebuild the transaction (new blockhash, new
 * nonce, gas fill) before signing. Forbidden when other parties have already
 * signed, because a rebuild would invalidate their signatures.
 */
export type RebuildPolicy =
  | { allowed: true }
  | { allowed: false; reason: 'co-signed' | 'message' | 'unsupported-chain' };

export interface ExportEnvelope {
  version: typeof ENVELOPE_VERSION;
  envelopeId: string;
  createdAt: number; // ms since epoch

  family: ChainFamily;
  chain: ChainRef;
  method: SignMethod;
  via: WalletInterface;

  accountAddress: string;
  dappOrigin: string;
  dappTitle?: string;

  payload: EncodedData;
  /** Method-specific extras, e.g. EIP-712 domain, PSBT inputs to sign, sendOptions. */
  params?: Record<string, unknown>;

  expiry: Expiry;
  rebuild: RebuildPolicy;
  /** Signers required besides the user's account (Solana / Sui / Aptos). */
  otherRequiredSigners?: string[];

  /** Optional human-readable description produced by the adapter (never authoritative). */
  summary?: string;

  signingInstructions: {
    script: string; // filename in scripts/
    steps: string[];
  };
}

// ---------------------------------------------------------------------------
// Delivery (user's pipeline -> extension -> dApp)
// ---------------------------------------------------------------------------

/** What the user pastes back. The adapter turns it into the dApp-facing result. */
export type DeliveryResult =
  | {
      kind: 'signedTransaction';
      data: EncodedData;
      /** Set by the popup after comparing against the original payload. */
      rebuilt?: boolean;
    }
  | {
      /** Raw signature over the ORIGINAL message; the adapter attaches it. */
      kind: 'signature';
      data: EncodedData;
    }
  | {
      /** User broadcast it themselves. Resolves SendMethods; rejects sign-only methods. */
      kind: 'broadcastReceipt';
      txid: string;
    }
  | {
      kind: 'signedMessage';
      signature: EncodedData;
      /** Some interfaces return the signed bytes alongside the signature. */
      signedMessage?: EncodedData;
    };

export type RejectReason =
  | 'user-rejected' // user clicked reject / closed the window
  | 'broadcast-externally' // user handled it outside, no txid supplied
  | 'rebuild-forbidden' // returned tx was rebuilt but policy forbids it
  | 'mismatch' // pasted bytes do not belong to this request
  | 'unsupported' // method not supported by skeleton-wallet
  | 'expired'; // request abandoned (tab gone, timeout)

export type Settlement =
  | { ok: true; result: DeliveryResult }
  | { ok: false; reason: RejectReason; message?: string };

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

export interface ConnectRequest {
  requestId: string;
  dappOrigin: string;
  dappTitle?: string;
  family: ChainFamily;
  /** Network the dApp asked for, if any. User may change it in the connect screen. */
  chain?: ChainRef;
  via: WalletInterface;
}

export type ConnectSettlement =
  | { ok: true; account: Account }
  | { ok: false; reason: 'user-rejected' | 'expired' };

export interface Connection {
  origin: string;
  accounts: Account[];
  connectedAt: number;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** chrome.storage.local — survives restarts. */
export interface PersistedState {
  version: 2;
  /**
   * Address book: every address the user has entered, with labels. Several per chain are fine
   * (cold wallets, treasury, watch-only addresses of others). Most recently used first.
   */
  addresses: Account[];
  connections: Record<string, Connection>; // keyed by origin
  settings: Settings;
}

export interface Settings {
  /** Present as a known wallet for dApps that only list those. Off by default. */
  impersonate: { metamask: boolean; phantom: boolean };
}

/** chrome.storage.session — survives popup close and worker restarts, not browser restart. */
export interface SessionState {
  pendingSign: Record<string, PendingSign>; // keyed by envelopeId
  pendingConnect: Record<string, PendingConnect>; // keyed by requestId
  /** Open tabs with the injected script, by tab id -> page origin; lets account switches reach live pages. */
  tabs: Record<string, string>;
}

export interface PendingSign {
  envelope: ExportEnvelope;
  tabId: number;
  windowId?: number; // popup window, if open
  /** The dApp tab closed or navigated away. The payload stays viewable; delivery is impossible. */
  orphaned?: boolean;
}

export interface PendingConnect {
  request: ConnectRequest;
  tabId: number;
  windowId?: number;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** Page (injected) -> background, via the content bridge. Each expects a Reply. */
export type PageToBackground =
  | { type: 'hello' } // sent by the bridge on page load; orphans stale requests for the tab
  | { type: 'getConnection' }
  | { type: 'connect'; request: Omit<ConnectRequest, 'dappOrigin'>; silent?: boolean }
  | { type: 'disconnect' }
  | { type: 'requestSignature'; envelope: Omit<ExportEnvelope, 'dappOrigin'> }
  | { type: 'cancel'; id: string }
  | { type: 'getSettings' };

/** Reply values for page requests that may need user interaction. */
export type ConnectReply = { status: 'connected'; account: Account } | { status: 'pending' };
export type SignReply = { status: 'pending' };

/** Background -> page, pushed through the content bridge (no reply). */
export type BackgroundToPage =
  | { type: 'connectSettled'; requestId: string; settlement: ConnectSettlement }
  | { type: 'signSettled'; envelopeId: string; settlement: Settlement }
  | { type: 'accountsChanged'; accounts: Account[] }
  | { type: 'disconnected' };

/** Popup -> background. */
export type PopupToBackground =
  | { type: 'listPending' }
  | { type: 'getPending'; id: string }
  | { type: 'settleConnect'; requestId: string; settlement: ConnectSettlement }
  | { type: 'settleSign'; envelopeId: string; settlement: Settlement }
  | { type: 'dismissSign'; envelopeId: string } // remove an orphaned request
  | { type: 'openRequest'; id: string } // focus or open the request window
  | { type: 'getState' }
  | { type: 'updateSettings'; settings: Partial<Settings> }
  | { type: 'saveAccount'; account: Account } // add to the address book, or update its label
  | { type: 'forgetAccount'; family: ChainFamily; address: string }
  | { type: 'switchAccount'; origin: string; account: Account } // change a connected site's account
  | { type: 'forgetConnection'; origin: string };

/** Wire format for chrome.runtime messages. */
export type WireMessage =
  | { channel: 'page'; msg: PageToBackground }
  | { channel: 'popup'; msg: PopupToBackground }
  | { channel: 'push'; msg: BackgroundToPage };

/** The dApp origin is always stamped by the background from sender.origin, never trusted from the page. */
export type Reply<T> = { ok: true; value: T } | { ok: false; error: { code: number; message: string } };
