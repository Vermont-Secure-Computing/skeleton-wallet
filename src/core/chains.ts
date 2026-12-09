import type { ChainFamily, ChainRef, Encoding, WalletInterface } from './types';

export interface ChainInfo {
  ref: ChainRef;
  name: string;
  testnet?: boolean;
}

export interface FamilyInfo {
  family: ChainFamily;
  label: string;
  /** Cheap syntactic check for the hand-entered address. Not a checksum verification. */
  addressPattern: RegExp;
  addressHint: string;
  interfaces: WalletInterface[];
  payloadEncoding: Encoding;
  /** One-line freshness note shown in the sign screen. */
  expiryNote: string;
  chains: ChainInfo[];
  /** Implemented in this build. Families listed but not enabled are roadmap slots. */
  enabled: boolean;
}

const BASE58 = '[1-9A-HJ-NP-Za-km-z]';

export const FAMILIES: Record<ChainFamily, FamilyInfo> = {
  solana: {
    family: 'solana',
    label: 'Solana',
    addressPattern: new RegExp(`^${BASE58}{32,44}$`),
    addressHint: 'Base58 public key, 32–44 characters',
    interfaces: ['wallet-standard', 'solana-legacy'],
    payloadEncoding: 'base64',
    expiryNote:
      'Expires about 150 blocks (~1 minute) after the dApp fetched its blockhash, unless it uses a durable nonce. Your script may rebuild with a fresh blockhash.',
    chains: [
      { ref: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', name: 'Mainnet' },
      { ref: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', name: 'Devnet', testnet: true },
      { ref: 'solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z', name: 'Testnet', testnet: true },
    ],
    enabled: true,
  },
  evm: {
    family: 'evm',
    label: 'Ethereum & EVM',
    addressPattern: /^0x[0-9a-fA-F]{40}$/,
    addressHint: '0x followed by 40 hex characters',
    interfaces: ['eip1193'],
    payloadEncoding: 'json',
    expiryNote: 'No expiry, but the nonce must still be unused when it is broadcast. Your script fills nonce and gas.',
    chains: [
      { ref: 'eip155:1', name: 'Ethereum' },
      { ref: 'eip155:8453', name: 'Base' },
      { ref: 'eip155:42161', name: 'Arbitrum One' },
      { ref: 'eip155:10', name: 'OP Mainnet' },
      { ref: 'eip155:137', name: 'Polygon' },
      { ref: 'eip155:11155111', name: 'Sepolia', testnet: true },
    ],
    enabled: false,
  },
  bitcoin: {
    family: 'bitcoin',
    label: 'Bitcoin',
    addressPattern: /^(bc1|tb1)[0-9a-z]{25,87}$|^[13mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/,
    addressHint: 'bc1… / 1… / 3… (testnet: tb1… / m… / n… / 2…)',
    interfaces: ['unisat', 'sats-connect'],
    payloadEncoding: 'base64',
    expiryNote: 'PSBTs do not expire, but inputs can be spent elsewhere in the meantime.',
    chains: [
      { ref: 'bip122:000000000019d6689c085ae165831e93', name: 'Mainnet' },
      { ref: 'bip122:000000000933ea01ad0ee984209779ba', name: 'Testnet', testnet: true },
    ],
    enabled: false,
  },
  sui: {
    family: 'sui',
    label: 'Sui',
    addressPattern: /^0x[0-9a-fA-F]{64}$/,
    addressHint: '0x followed by 64 hex characters',
    interfaces: ['wallet-standard'],
    payloadEncoding: 'base64',
    expiryNote: 'Optional epoch-based expiry; the gas object must not be spent in the meantime.',
    chains: [
      { ref: 'sui:mainnet', name: 'Mainnet' },
      { ref: 'sui:testnet', name: 'Testnet', testnet: true },
    ],
    enabled: false,
  },
  aptos: {
    family: 'aptos',
    label: 'Aptos',
    addressPattern: /^0x[0-9a-fA-F]{1,64}$/,
    addressHint: '0x followed by up to 64 hex characters',
    interfaces: ['wallet-standard'],
    payloadEncoding: 'hex',
    expiryNote: 'Has an expiration timestamp and a sequence number set by the dApp.',
    chains: [
      { ref: 'aptos:1', name: 'Mainnet' },
      { ref: 'aptos:2', name: 'Testnet', testnet: true },
    ],
    enabled: false,
  },
  cosmos: {
    family: 'cosmos',
    label: 'Cosmos',
    addressPattern: /^[a-z]{2,20}1[02-9ac-hj-np-z]{38,58}$/,
    addressHint: 'bech32 address, e.g. cosmos1…, osmo1…',
    interfaces: ['keplr'],
    payloadEncoding: 'base64',
    expiryNote: 'Uses account sequence; optional timeout height.',
    chains: [
      { ref: 'cosmos:cosmoshub-4', name: 'Cosmos Hub' },
      { ref: 'cosmos:osmosis-1', name: 'Osmosis' },
    ],
    enabled: false,
  },
  ton: {
    family: 'ton',
    label: 'TON',
    addressPattern: /^(?:[EU]Q[A-Za-z0-9_-]{46}|-?\d:[0-9a-fA-F]{64})$/,
    addressHint: 'User-friendly (EQ…/UQ…) or raw (0:…) address',
    interfaces: ['tonconnect-js'],
    payloadEncoding: 'base64',
    expiryNote: 'TON Connect requests carry a valid_until timestamp set by the dApp.',
    chains: [
      { ref: 'ton:-239', name: 'Mainnet' },
      { ref: 'ton:-3', name: 'Testnet', testnet: true },
    ],
    enabled: false,
  },
};

export function familyOf(ref: ChainRef): ChainFamily | undefined {
  const ns = ref.split(':')[0];
  switch (ns) {
    case 'solana':
      return 'solana';
    case 'eip155':
      return 'evm';
    case 'bip122':
      return 'bitcoin';
    case 'sui':
      return 'sui';
    case 'aptos':
      return 'aptos';
    case 'cosmos':
      return 'cosmos';
    case 'ton':
      return 'ton';
    default:
      return undefined;
  }
}

export function chainInfo(ref: ChainRef): ChainInfo | undefined {
  const fam = familyOf(ref);
  return fam ? FAMILIES[fam].chains.find((c) => c.ref === ref) : undefined;
}

export function isValidAddress(family: ChainFamily, address: string): boolean {
  return FAMILIES[family].addressPattern.test(address.trim());
}
