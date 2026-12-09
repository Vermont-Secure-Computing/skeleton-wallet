/**
 * Check a parsed paste-back against the original request before it is delivered.
 * Chain-specific; families without checks pass through.
 */
import { base58ToBytes, base64ToBytes, hexToBytes, bytesToBase58 } from './encoding';
import { isSendMethod } from './methods';
import { compareMessages, isZero, parseTransaction, signerIndex } from './solana/wire';
import type { DeliveryResult, EncodedData, ExportEnvelope } from './types';
import { verifyEd25519 } from './verify';

export interface DeliveryCheck {
  level: 'ok' | 'warn' | 'error';
  messages: string[];
  /** Possibly annotated (e.g. rebuilt: true). */
  result: DeliveryResult;
}

export function decodeData(d: EncodedData): Uint8Array {
  switch (d.encoding) {
    case 'base64':
      return base64ToBytes(d.data);
    case 'base58':
      return base58ToBytes(d.data);
    case 'hex':
      return hexToBytes(d.data);
    case 'utf8':
      return new TextEncoder().encode(d.data);
    case 'json':
      throw new Error('JSON payload has no byte form');
  }
}

export async function checkDelivery(env: ExportEnvelope, result: DeliveryResult): Promise<DeliveryCheck> {
  if (env.family === 'solana') return checkSolana(env, result);
  return { level: 'ok', messages: [], result };
}

async function checkSolana(env: ExportEnvelope, result: DeliveryResult): Promise<DeliveryCheck> {
  const pub = base58ToBytes(env.accountAddress);
  const ok = (messages: string[], r = result): DeliveryCheck => ({ level: 'ok', messages, result: r });
  const warn = (messages: string[], r = result): DeliveryCheck => ({ level: 'warn', messages, result: r });
  const error = (m: string): DeliveryCheck => ({ level: 'error', messages: [m], result });
  const verifiedNote = (v: boolean | null) =>
    v === null ? 'Signature not verified (this browser lacks Ed25519 support).' : 'Signature verified against your address.';

  if (result.kind === 'broadcastReceipt') {
    return ok(isSendMethod(env.method) ? [`Explorer: ${solanaExplorer(env.chain, result.txid)}`] : []);
  }

  if (result.kind === 'signedMessage') {
    const msg = decodeData(env.payload);
    const sig = decodeData(result.signature);
    if (sig.length !== 64) return error(`Expected a 64-byte signature, got ${sig.length} bytes.`);
    const v = await verifyEd25519(pub, msg, sig);
    if (v === false) return error('This signature does not match the message and your address.');
    return ok([verifiedNote(v)]);
  }

  const original = parseTransaction(decodeData(env.payload));
  const idx = signerIndex(original, pub);
  if (idx < 0) return error('Your address is not a signer of the original transaction.');

  if (result.kind === 'signature') {
    const sig = decodeData(result.data);
    const v = await verifyEd25519(pub, original.message, sig);
    if (v === false) {
      return error('This signature does not match the original transaction and your address. If your script changed the blockhash, paste the full signed transaction instead.');
    }
    return ok([verifiedNote(v), 'It will be attached to the transaction the dApp built.']);
  }

  // signedTransaction
  let returned;
  try {
    returned = parseTransaction(decodeData(result.data));
  } catch (e) {
    return error(`Not a valid Solana transaction: ${(e as Error).message}`);
  }
  const rIdx = signerIndex(returned, pub);
  if (rIdx < 0) return error('Your address is not a signer of this transaction.');
  const sig = returned.signatures[rIdx]!;
  if (isZero(sig)) return error('Your signature slot is empty: this transaction is not signed.');
  const v = await verifyEd25519(pub, returned.message, sig);
  if (v === false) return error('The signature in your slot is not valid for your address. Wrong key?');

  const messages = [verifiedNote(v)];
  const missing = returned.accountKeys
    .slice(0, returned.numRequiredSignatures)
    .filter((_, i) => i !== rIdx && isZero(returned.signatures[i]!))
    .map((k) => bytesToBase58(k));
  if (missing.length) messages.push(`Still missing signatures from: ${missing.map((m) => `${m.slice(0, 4)}…${m.slice(-4)}`).join(', ')}.`);

  const diff = compareMessages(original.message, returned.message);
  if (diff === 'identical') {
    return ok(['Identical to the transaction the dApp built.', ...messages], { ...result, rebuilt: false });
  }
  if (!env.rebuild.allowed) {
    return error('This transaction was rebuilt, but the original is co-signed: a rebuild invalidates the other signatures. Sign the original exactly as given.');
  }
  const rebuilt = { ...result, rebuilt: true } as DeliveryResult;
  if (diff === 'blockhash-only') {
    return warn([
      'Rebuilt with a new blockhash. The dApp may report it as expired even if it lands; check the explorer.',
      ...messages,
    ], rebuilt);
  }
  return warn([
    'The transaction contents differ from what the dApp built (instructions or accounts changed, e.g. converted to a durable nonce). Deliver only if your script did this on purpose.',
    ...messages,
  ], rebuilt);
}

export function solanaExplorer(chain: string, sig: string): string {
  const cluster = chain === 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' ? '?cluster=devnet' : chain === 'solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z' ? '?cluster=testnet' : '';
  return `https://explorer.solana.com/tx/${sig}${cluster}`;
}
