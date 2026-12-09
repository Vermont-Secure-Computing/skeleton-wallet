/**
 * skeleton-wallet offline Solana signer. Zero dependencies: Node 18+ only.
 * Built into dist/offline/solana-sign.mjs (shares the wire parser with the extension).
 *
 *   node solana-sign.mjs inspect  <envelope.json>
 *   node solana-sign.mjs message  <envelope.json> [--out message.bin]
 *   node solana-sign.mjs sign     <envelope.json> --keypair <file> [--refresh-blockhash] [--broadcast] [--rpc <url>] [--out result.json]
 *   node solana-sign.mjs attach   <envelope.json> --signature <base58|base64> [--broadcast] [--rpc <url>] [--out result.json]
 *
 * --keypair takes a solana-keygen JSON file (64-byte array). Nothing touches the network
 * unless --refresh-blockhash or --broadcast is given, so `sign` runs on an air-gapped machine.
 * Output (stdout or --out) is the JSON to paste back into the extension's sign window.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { base58ToBytes, base64ToBytes, bytesToBase58, bytesToBase64 } from '../../src/core/encoding.ts';
import {
  describeTransaction,
  durableNonceAccount,
  isZero,
  parseTransaction,
  signerIndex,
  withBlockhash,
  withSignature,
} from '../../src/core/solana/wire.ts';

const USAGE = `skeleton-wallet offline Solana signer (no dependencies)

  node solana-sign.mjs inspect  <envelope.json>
  node solana-sign.mjs message  <envelope.json> [--out message.bin]
  node solana-sign.mjs sign     <envelope.json> --keypair <file> [--refresh-blockhash] [--broadcast] [--rpc <url>] [--out result.json]
  node solana-sign.mjs attach   <envelope.json> --signature <base58|base64> [--broadcast] [--rpc <url>] [--out result.json]

Without --refresh-blockhash / --broadcast nothing touches the network.
Paste the output JSON (or the printed txid) back into the skeleton-wallet sign window.`;

const RPC_DEFAULT = {
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': 'https://api.mainnet-beta.solana.com',
  'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1': 'https://api.devnet.solana.com',
  'solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z': 'https://api.testnet.solana.com',
};

// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const [cmd, file, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) die(`Unexpected argument ${a}`);
    const key = a.slice(2);
    if (['refresh-blockhash', 'broadcast'].includes(key)) opts[key] = true;
    else opts[key] = rest[++i] ?? die(`--${key} needs a value`);
  }
  return { cmd, file, opts };
}

function die(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

function loadEnvelope(file) {
  if (!file) die('envelope file required');
  const env = JSON.parse(readFileSync(file, 'utf8'));
  if (env.version !== 1 || env.family !== 'solana') die('not a skeleton-wallet Solana envelope (v1)');
  return env;
}

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

function loadKeypair(file, expectedAddress) {
  const arr = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(arr) || arr.length !== 64) die('keypair must be a 64-number JSON array (solana-keygen format)');
  const seed = Buffer.from(arr.slice(0, 32));
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
  const pub = new Uint8Array(createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32));
  const address = bytesToBase58(pub);
  if (address !== expectedAddress) die(`keypair is ${address}, but the request is for ${expectedAddress}`);
  return { key, pub };
}

const signBytes = (key, msg) => new Uint8Array(edSign(null, msg, key));

async function rpc(url, method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json();
  if (body.error) die(`${method}: ${body.error.message}`);
  return body.result;
}

function output(obj, opts) {
  const text = JSON.stringify(obj, null, 2);
  if (opts.out) {
    writeFileSync(opts.out, text + '\n');
    console.error(`wrote ${opts.out}`);
  } else {
    console.log(text);
  }
}

async function maybeBroadcast(env, tx, opts, result) {
  if (!opts.broadcast) return result;
  const url = opts.rpc ?? RPC_DEFAULT[env.chain] ?? die('--rpc required');
  const txid = await rpc(url, 'sendTransaction', [bytesToBase64(tx), { encoding: 'base64' }]);
  console.error(`broadcast: ${txid}`);
  return { ...result, txid };
}

// ---------------------------------------------------------------------------

async function main() {
  const { cmd, file, opts } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(USAGE);
    return;
  }
  const env = loadEnvelope(file);
  const isMessage = env.method === 'solana:signMessage';
  const payload = base64ToBytes(env.payload.data);

  if (cmd === 'inspect') {
    console.log(`request   ${env.envelopeId}  ${env.method}`);
    console.log(`dApp      ${env.dappOrigin}`);
    console.log(`account   ${env.accountAddress}`);
    console.log(`network   ${env.chain}`);
    if (isMessage) {
      console.log(`message   ${env.summary ?? `(binary, ${payload.length} bytes)`}`);
      return;
    }
    const tx = parseTransaction(payload);
    console.log(`summary   ${describeTransaction(tx)}`);
    console.log(`blockhash ${bytesToBase58(tx.blockhash)}${durableNonceAccount(tx) ? ' (durable nonce)' : ''}`);
    tx.accountKeys.slice(0, tx.numRequiredSignatures).forEach((k, i) => {
      console.log(`signer ${i}  ${bytesToBase58(k)}  ${isZero(tx.signatures[i]) ? 'unsigned' : 'signed'}`);
    });
    console.log(`rebuild   ${env.rebuild.allowed ? 'allowed' : `forbidden (${env.rebuild.reason})`}`);
    return;
  }

  if (cmd === 'message') {
    const bytes = isMessage ? payload : parseTransaction(payload).message;
    if (opts.out) {
      writeFileSync(opts.out, bytes);
      console.error(`wrote ${bytes.length} bytes to ${opts.out}`);
    } else {
      console.log(bytesToBase64(bytes));
    }
    return;
  }

  if (cmd === 'sign') {
    if (!opts.keypair) die('--keypair required');
    const { key } = loadKeypair(opts.keypair, env.accountAddress);

    if (isMessage) {
      return output({ envelopeId: env.envelopeId, signature: bytesToBase58(signBytes(key, payload)) }, opts);
    }

    let tx = payload;
    let rebuilt = false;
    let lastValidBlockHeight;
    if (opts['refresh-blockhash']) {
      if (!env.rebuild.allowed) die(`cannot refresh the blockhash: ${env.rebuild.reason} (other signatures would become invalid)`);
      if (durableNonceAccount(parseTransaction(tx))) die('transaction uses a durable nonce; no refresh needed');
      const url = opts.rpc ?? RPC_DEFAULT[env.chain] ?? die('--rpc required');
      const { value } = await rpc(url, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
      tx = withBlockhash(tx, base58ToBytes(value.blockhash));
      lastValidBlockHeight = value.lastValidBlockHeight;
      rebuilt = true;
      console.error(`new blockhash ${value.blockhash} (valid until block height ${lastValidBlockHeight})`);
    }

    const parsed = parseTransaction(tx);
    const idx = signerIndex(parsed, base58ToBytes(env.accountAddress));
    if (idx < 0) die('account is not a signer of this transaction');
    const sig = signBytes(key, parsed.message);
    tx = withSignature(tx, idx, sig);

    const missing = parsed.accountKeys
      .slice(0, parsed.numRequiredSignatures)
      .filter((_, i) => i !== idx && isZero(parseTransaction(tx).signatures[i]));
    if (missing.length) console.error(`warning: still missing ${missing.length} other signature(s)`);

    const result = {
      envelopeId: env.envelopeId,
      signedTransaction: bytesToBase64(tx),
      signature: bytesToBase58(sig),
      rebuilt,
      ...(lastValidBlockHeight ? { lastValidBlockHeight } : {}),
    };
    const final = await maybeBroadcast(env, tx, opts, result);
    // For send requests the dApp needs only the id; keep the output unambiguous.
    if (final.txid && env.method === 'solana:signAndSendTransaction') return output({ envelopeId: env.envelopeId, txid: final.txid }, opts);
    return output(final, opts);
  }

  if (cmd === 'attach') {
    if (!opts.signature) die('--signature required');
    const s = opts.signature;
    const sig = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(s) ? base58ToBytes(s) : base64ToBytes(s);
    if (sig.length !== 64) die(`signature must be 64 bytes, got ${sig.length}`);
    const pub = base58ToBytes(env.accountAddress);
    const parsed = parseTransaction(payload);
    const idx = signerIndex(parsed, pub);
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub)]);
    const ok = edVerify(null, parsed.message, createPublicKey({ key: spki, format: 'der', type: 'spki' }), sig);
    if (!ok) die('signature does not verify against the transaction and account');
    const tx = withSignature(payload, idx, sig);
    return output(await maybeBroadcast(env, tx, opts, { envelopeId: env.envelopeId, signedTransaction: bytesToBase64(tx), signature: bytesToBase58(sig) }), opts);
  }

  die(`unknown command ${cmd}`);
}

main().catch((e) => die(e.message));
