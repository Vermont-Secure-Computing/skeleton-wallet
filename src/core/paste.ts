/**
 * Interpret what the user pastes back into the sign screen.
 *
 * Accepts the JSON file an offline script produced, or a bare string (base64, hex,
 * base58). Classification depends on the request's method and chain, because
 * the same 64 bytes can be a Solana signature or a transaction id.
 *
 * Chain-specific byte comparison (was the transaction rebuilt? does it belong to this
 * request?) lives in the chain modules and runs after this step.
 */
import {
  base58ToBytes,
  base64ToBytes,
  bytesToBase64,
  hexToBytes,
  isBase58,
  isBase64,
  isHex,
} from './encoding';
import { isMessageMethod, isSendMethod } from './methods';
import type { DeliveryResult, EncodedData, ExportEnvelope } from './types';

export type PasteParse =
  | { ok: true; result: DeliveryResult; description: string }
  | { ok: false; error: string };

const fail = (error: string): PasteParse => ({ ok: false, error });

export function parsePaste(input: string, env: ExportEnvelope): PasteParse {
  const text = input.trim();
  if (!text) return fail('Nothing pasted.');
  if (text.startsWith('{')) return parseJson(text, env);
  return parseBare(text, env);
}

function parseJson(text: string, env: ExportEnvelope): PasteParse {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(text);
  } catch {
    return fail('Looks like JSON but does not parse.');
  }
  if (typeof obj.envelopeId === 'string' && obj.envelopeId !== env.envelopeId) {
    return fail(`This file belongs to request ${obj.envelopeId}, not ${env.envelopeId}.`);
  }
  const str = (k: string) => (typeof obj[k] === 'string' ? (obj[k] as string) : undefined);

  const txid = str('txid') ?? str('txHash') ?? str('transactionHash');
  if (txid) return receipt(txid, env);

  const signed = str('signedTransaction') ?? str('signedBytes') ?? str('signedTx');
  if (signed) return parseBare(signed, env, 'transaction');

  const sig = str('signature');
  if (sig) return parseBare(sig, env, 'signature');

  return fail('JSON has none of: signedTransaction, signature, txid.');
}

type Hint = 'transaction' | 'signature' | undefined;

function parseBare(text: string, env: ExportEnvelope, hint?: Hint): PasteParse {
  const decoded = decode(text, env);
  if (!decoded) return fail('Not recognisable as base64, hex or base58.');
  const { bytes, data } = decoded;

  if (isMessageMethod(env.method)) {
    return ok({ kind: 'signedMessage', signature: data }, `Message signature (${bytes.length} bytes)`);
  }

  // Bare strings that are shaped like a transaction id.
  if (hint === undefined && looksLikeTxid(text, bytes.length, env)) {
    return receipt(text, env);
  }

  const sigLen = env.family === 'evm' ? 65 : 64;
  if (hint === 'signature' || (hint === undefined && bytes.length === sigLen)) {
    if (isSendMethod(env.method)) {
      return fail(
        'This request expects a transaction id. Broadcast the transaction yourself, then paste its id.',
      );
    }
    return ok({ kind: 'signature', data }, `Signature (${bytes.length} bytes), attached to the original transaction`);
  }

  if (isSendMethod(env.method)) {
    return fail(
      'This request (send) expects a transaction id, because the dApp wants the wallet to broadcast. ' +
        'skeleton-wallet does not broadcast: send the signed transaction yourself, then paste its id.',
    );
  }
  return ok({ kind: 'signedTransaction', data }, `Signed transaction (${bytes.length} bytes)`);
}

function looksLikeTxid(text: string, len: number, env: ExportEnvelope): boolean {
  switch (env.family) {
    case 'solana':
      // A Solana txid IS the first signature: base58, 64 bytes. Only treat as txid for send methods.
      return isSendMethod(env.method) && isBase58(text) && len === 64;
    case 'evm':
      return /^0x[0-9a-fA-F]{64}$/.test(text);
    case 'bitcoin':
      return /^[0-9a-fA-F]{64}$/.test(text);
    default:
      return isSendMethod(env.method) && len === 32;
  }
}

function receipt(txid: string, env: ExportEnvelope): PasteParse {
  if (!isSendMethod(env.method)) {
    return ok(
      { kind: 'broadcastReceipt', txid },
      'Transaction id. This request only asked for a signature, so the dApp will be told you broadcast it yourself.',
    );
  }
  return ok({ kind: 'broadcastReceipt', txid }, 'Transaction id, returned to the dApp');
}

function decode(text: string, env: ExportEnvelope): { bytes: Uint8Array; data: EncodedData } | null {
  const t = text.replace(/\s+/g, '');
  try {
    if (t.startsWith('0x') && isHex(t)) {
      return { bytes: hexToBytes(t), data: { encoding: 'hex', data: t } };
    }
    // Solana signatures and ids are customarily base58; prefer it for that family.
    if (env.family === 'solana' && isBase58(t) && t.length >= 80 && t.length <= 90) {
      const bytes = base58ToBytes(t);
      return { bytes, data: { encoding: 'base64', data: bytesToBase64(bytes) } };
    }
    if (isHex(t) && env.family !== 'solana') {
      return { bytes: hexToBytes(t), data: { encoding: 'hex', data: t } };
    }
    if (isBase64(t)) {
      const bytes = base64ToBytes(t);
      return { bytes, data: { encoding: 'base64', data: bytesToBase64(bytes) } };
    }
  } catch {
    return null;
  }
  return null;
}

const ok = (result: DeliveryResult, description: string): PasteParse => ({ ok: true, result, description });
