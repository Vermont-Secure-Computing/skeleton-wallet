export const LOG_PREFIX = '[skeleton-wallet]';

export const WALLET_NAME = 'Skeleton Wallet';

/** CustomEvent names used between the MAIN-world script and the ISOLATED-world bridge. */
export const EVENTS = {
  /** page -> bridge: { id, msg: PageToBackground } */
  request: 'skeleton-wallet:request',
  /** bridge -> page: { id, reply: Reply<unknown> } */
  reply: 'skeleton-wallet:reply',
  /** bridge -> page: BackgroundToPage */
  push: 'skeleton-wallet:push',
} as const;

export const STORAGE_KEYS = {
  persisted: 'sw:state', // chrome.storage.local
  session: 'sw:session', // chrome.storage.session
} as const;

/**
 * Error codes. 4xxx follow EIP-1193 / EIP-1474 so EVM dApps react sensibly;
 * the adapters map these onto each interface's own error types.
 */
export const ERROR = {
  USER_REJECTED: { code: 4001, message: 'User rejected the request.' },
  UNAUTHORIZED: { code: 4100, message: 'Not connected. Call connect / eth_requestAccounts first.' },
  UNSUPPORTED_METHOD: {
    code: 4200,
    message: 'skeleton-wallet does not perform RPC or balance requests. Use your own RPC provider.',
  },
  DISCONNECTED: { code: 4900, message: 'Disconnected.' },
  CHAIN_DISCONNECTED: { code: 4901, message: 'Not connected to the requested chain.' },
  BROADCAST_EXTERNALLY: {
    code: 4001,
    message: 'The user signed and broadcast this transaction outside the dApp. Check the chain before retrying.',
  },
  REBUILD_FORBIDDEN: {
    code: 4002,
    message: 'The transaction was rebuilt, but it is co-signed; a rebuild would invalidate other signatures.',
  },
  MISMATCH: { code: 4003, message: 'The returned data does not match this signing request.' },
  INTERNAL: { code: -32603, message: 'Internal skeleton-wallet error.' },
} as const;

export const POPUP = {
  path: 'src/popup/index.html',
  width: 420,
  height: 640,
} as const;
