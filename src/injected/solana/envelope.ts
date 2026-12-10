/** Build the chain-specific parts of a Solana ExportEnvelope from raw transaction / message bytes. */
import { ERROR } from '../../core/constants';
import { base58ToBytes, bytesToBase58, bytesToBase64 } from '../../core/encoding';
import { describeTransaction, durableNonceAccount, isZero, parseTransaction, signerIndex } from '../../core/solana/wire';
import type { ChainRef, SolanaMethod } from '../../core/types';
import type { SignInput } from '../shared/client';
import { createSignInMessage, type SignInFields } from '../../core/solana/siws';
import { WalletError } from '../shared/client';

export const SCRIPT = 'solana-sign.mjs';

/** Wallet Standard chain ids <-> CAIP-2. */
export const WS_TO_CAIP: Record<string, ChainRef> = {
  'solana:mainnet': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  'solana:devnet': 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  'solana:testnet': 'solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z',
};
export const toCaip = (wsChain?: string): ChainRef =>
  (wsChain && WS_TO_CAIP[wsChain]) || (wsChain?.startsWith('solana:') ? (wsChain as ChainRef) : WS_TO_CAIP['solana:mainnet']!);

const TX_STEPS = [
  'Download the envelope JSON (button above) and move it to your signing machine.',
  `Sign: node ${SCRIPT} sign envelope.json --keypair <file, or - to paste the key> --out result.json`,
  `Taking more than ~60 s? On an online machine run: node ${SCRIPT} blockhash (or copy a recent blockhash from a block explorer), then add --blockhash <value> when signing. Not possible if the transaction is co-signed.`,
  `Hardware or other signer: node ${SCRIPT} message envelope.json --out message.bin, sign those bytes, and paste the 64-byte signature here.`,
  `Paste result.json (or the signature) below and click Deliver. Or send it yourself from an online machine with node ${SCRIPT} broadcast result.json, then click "I broadcast it myself".`,
];

const SEND_STEPS = [
  'This dApp expects the wallet to send the transaction, so paste back a transaction id.',
  `Online: node ${SCRIPT} sign envelope.json --keypair - --refresh-blockhash --broadcast`,
  `Air-gapped: sign offline with --blockhash <value>, carry result.json to an online machine, run node ${SCRIPT} broadcast result.json.`,
  'Paste the printed txid (or the broadcast output JSON) below and click Deliver.',
];

export function transactionInput(tx: Uint8Array, address: string, method: SolanaMethod, wsChain?: string): SignInput {
  let parsed;
  try {
    parsed = parseTransaction(tx);
  } catch (e) {
    throw new WalletError({ code: ERROR.MISMATCH.code, message: `Could not parse transaction: ${(e as Error).message}` });
  }
  const pub = base58ToBytes(address);
  const idx = signerIndex(parsed, pub);
  if (idx < 0) {
    throw new WalletError({ code: ERROR.MISMATCH.code, message: `Transaction does not require a signature from ${address}.` });
  }

  const others = parsed.accountKeys.slice(0, parsed.numRequiredSignatures).map((k, i) => ({ k, i })).filter(({ i }) => i !== idx);
  const coSigned = others.some(({ i }) => !isZero(parsed.signatures[i]!));
  const nonce = durableNonceAccount(parsed);

  return {
    family: 'solana',
    chain: toCaip(wsChain),
    method,
    via: 'wallet-standard',
    accountAddress: address,
    payload: { encoding: 'base64', data: bytesToBase64(tx) },
    params: { signerIndex: idx, version: parsed.version },
    expiry: nonce
      ? { kind: 'solana-durable-nonce', nonceAccount: bytesToBase58(nonce), nonce: bytesToBase58(parsed.blockhash) }
      : { kind: 'solana-blockhash', blockhash: bytesToBase58(parsed.blockhash) },
    rebuild: coSigned ? { allowed: false, reason: 'co-signed' } : { allowed: true },
    otherRequiredSigners: others.length ? others.map(({ k }) => bytesToBase58(k)) : undefined,
    summary: describeTransaction(parsed),
    signingInstructions: { script: SCRIPT, steps: method === 'solana:signAndSendTransaction' ? SEND_STEPS : TX_STEPS },
  };
}

export function messageInput(message: Uint8Array, address: string): SignInput {
  return {
    family: 'solana',
    chain: toCaip(),
    method: 'solana:signMessage',
    via: 'wallet-standard',
    accountAddress: address,
    payload: { encoding: 'base64', data: bytesToBase64(message) },
    expiry: { kind: 'none' },
    rebuild: { allowed: false, reason: 'message' },
    summary: previewText(message),
    signingInstructions: {
      script: SCRIPT,
      steps: [
        'Download the envelope JSON (button above).',
        `node ${SCRIPT} sign envelope.json --keypair <file> --out result.json  (or sign the raw message bytes with your device)`,
        'Paste result.json or the 64-byte signature below and click Deliver.',
      ],
    },
  };
}

/** Readable preview for text messages (e.g. Sign-In With Solana); undefined for binary. */
function previewText(bytes: Uint8Array): string | undefined {
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000e-\u001f]/.test(s)) return undefined;
    return s.length > 600 ? `${s.slice(0, 600)}…` : s;
  } catch {
    return undefined;
  }
}

export function signInInput(fields: SignInFields, wsChain?: string): { input: SignInput; message: Uint8Array } {
  const text = createSignInMessage(fields);
  const message = new TextEncoder().encode(text);
  return {
    message,
    input: {
      family: 'solana',
      chain: toCaip(wsChain ?? (fields.chainId?.startsWith('solana:') ? fields.chainId : fields.chainId ? `solana:${fields.chainId}` : undefined)),
      method: 'solana:signIn',
      via: 'wallet-standard',
      accountAddress: fields.address,
      payload: { encoding: 'base64', data: bytesToBase64(message) },
      params: { signIn: fields },
      expiry: { kind: 'none' },
      rebuild: { allowed: false, reason: 'message' },
      summary: text,
      signingInstructions: {
        script: SCRIPT,
        steps: [
          'This is a sign-in message (Sign-In With Solana). Check that the domain is the site you are on.',
          'Download the envelope JSON (button above).',
          `node ${SCRIPT} sign envelope.json --keypair <file, or - to paste the key> --out result.json  (or sign the message bytes with your device: node ${SCRIPT} message envelope.json --out message.bin)`,
          'Paste result.json or the 64-byte signature below and click Deliver.',
        ],
      },
    },
  };
}
