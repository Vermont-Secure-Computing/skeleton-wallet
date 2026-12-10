/**
 * skeleton-wallet example Solana signer. Zero dependencies: Node 18+ only.
 * Built into dist/offline/solana/solana-sign.mjs (shares the wire parser with the extension).
 *
 * EXAMPLE CODE, PROVIDED AS IS, WITHOUT WARRANTY. See offline/README.md.
 *
 * Offline (air-gapped machine):
 *   inspect   <envelope.json>
 *   message   <envelope.json> [--out message.bin]
 *   sign      <envelope.json> --keypair <file|-> [--blockhash <base58>] [--out result.json]
 *   attach    <envelope.json> --signature <base58|base64> [--out result.json]
 *
 * Online:
 *   blockhash [--network mainnet|devnet|testnet | --rpc <url>] [--json]
 *   broadcast <result.json | base64 tx> [--network … | --rpc <url>] [--no-wait]
 *   sign …    --refresh-blockhash and/or --broadcast   (fetch / send in one step)
 *
 * Keys: --keypair takes a file holding either a solana-keygen JSON array (64 numbers) or a
 * base58 secret key as Phantom/Solflare export it. Use "--keypair -" to paste the key instead:
 * input is hidden on a terminal and never lands in shell history.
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

const USAGE = `skeleton-wallet example Solana signer (no dependencies). Example code, no warranty.

Offline:
  node solana-sign.mjs inspect   <envelope.json>
  node solana-sign.mjs message   <envelope.json> [--out message.bin]
  node solana-sign.mjs sign      <envelope.json> --keypair <file|-> [--blockhash <base58>] [--out result.json]
  node solana-sign.mjs attach    <envelope.json> --signature <base58|base64> [--out result.json]

Online:
  node solana-sign.mjs blockhash [--network mainnet|devnet|testnet | --rpc <url>] [--json]
  node solana-sign.mjs broadcast <result.json | base64-tx> [--network … | --rpc <url>] [--no-wait]
  node solana-sign.mjs sign …    [--refresh-blockhash] [--broadcast] [--rpc <url>]

Keys: --keypair <file> (solana-keygen JSON array or base58 secret key), or --keypair - to paste it (hidden).
Air-gapped refresh: run "blockhash" online (or copy one from a block explorer), then sign offline with
--blockhash <value> within about a minute. Carry result.json back and run "broadcast" online.
Paste result.json (or the printed txid) into the skeleton-wallet sign window.`;

const MESSAGE_METHODS = ['solana:signMessage', 'solana:signIn'];
const isMessage = (env) => MESSAGE_METHODS.includes(env.method);

const NETWORKS = {
  mainnet: { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', rpc: 'https://api.mainnet-beta.solana.com' },
  devnet: { chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', rpc: 'https://api.devnet.solana.com' },
  testnet: { chain: 'solana:4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z', rpc: 'https://api.testnet.solana.com' },
};
const networkOfChain = (chain) => Object.entries(NETWORKS).find(([, n]) => n.chain === chain)?.[0];

const FLAGS = ['refresh-blockhash', 'broadcast', 'no-wait', 'json'];

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const positional = [];
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '-' || !a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const key = a.slice(2);
    if (FLAGS.includes(key)) opts[key] = true;
    else opts[key] = rest[++i] ?? die(`--${key} needs a value`);
  }
  return { cmd, positional, opts };
}

function die(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

const info = (msg) => console.error(msg);

function loadEnvelope(file) {
  if (!file) die('envelope file required');
  const env = JSON.parse(readFileSync(file, 'utf8'));
  if (env.version !== 1 || env.family !== 'solana') die('not a skeleton-wallet Solana envelope (v1)');
  return env;
}

/** RPC endpoint: --rpc wins, then --network, then the network the envelope/result names, then mainnet. */
function rpcUrl(opts, chain) {
  if (opts.rpc) return opts.rpc;
  if (opts.network) return (NETWORKS[opts.network] ?? die(`unknown network ${opts.network} (mainnet, devnet, testnet)`)).rpc;
  const net = networkOfChain(chain);
  if (chain && !net) die(`unknown chain ${chain}; pass --rpc <url>`);
  return NETWORKS[net ?? 'mainnet'].rpc;
}

async function rpc(url, method, params) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  } catch (e) {
    die(`${method}: cannot reach ${url} (${e.cause?.code ?? e.message})`);
  }
  const body = await res.json().catch(() => die(`${method}: ${url} returned HTTP ${res.status}, not JSON`));
  if (body.error) {
    const logs = body.error.data?.logs;
    die(`${method}: ${body.error.message}${logs?.length ? `\n  ${logs.join('\n  ')}` : ''}`);
  }
  return body.result;
}

function output(obj, opts) {
  const text = JSON.stringify(obj, null, 2);
  if (opts.out) {
    writeFileSync(opts.out, text + '\n');
    info(`wrote ${opts.out}`);
  } else {
    console.log(text);
  }
}

// ---------------------------------------------------------------------------
// keys
// ---------------------------------------------------------------------------

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** Read a secret key from stdin; hidden when stdin is a terminal. */
async function readSecretFromStdin() {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    let data = '';
    for await (const chunk of stdin) data += chunk;
    return data.trim();
  }
  process.stderr.write('Paste secret key (input hidden), then Enter: ');
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve) => {
    let buf = '';
    const onData = (s) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          return resolve(buf.trim());
        }
        if (ch === '\u0003') {
          process.stderr.write('\n');
          process.exit(130); // Ctrl-C
        }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/** Accepts a solana-keygen JSON array (64 numbers) or a base58 secret key (64 bytes, or a 32-byte seed). */
function secretToSeed(text) {
  let bytes;
  const t = text.trim();
  if (t.startsWith('[')) {
    const arr = JSON.parse(t);
    if (!Array.isArray(arr)) die('keypair JSON must be an array');
    bytes = Uint8Array.from(arr);
  } else if (/^[1-9A-HJ-NP-Za-km-z]+$/.test(t)) {
    bytes = base58ToBytes(t);
  } else {
    die('secret key must be a solana-keygen JSON array or a base58 string');
  }
  if (bytes.length !== 64 && bytes.length !== 32) die(`secret key must be 64 bytes (or a 32-byte seed), got ${bytes.length}`);
  return { seed: bytes.subarray(0, 32), embeddedPub: bytes.length === 64 ? bytes.subarray(32) : undefined };
}

async function loadKey(source, expectedAddress) {
  const text = source === '-' ? await readSecretFromStdin() : readFileSync(source, 'utf8');
  const { seed, embeddedPub } = secretToSeed(text);
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
  const pub = new Uint8Array(createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32));
  if (embeddedPub && !embeddedPub.every((b, i) => b === pub[i])) die('secret key is corrupt: its public half does not match its seed');
  const address = bytesToBase58(pub);
  if (expectedAddress && address !== expectedAddress) die(`key is for ${address}, but the request is for ${expectedAddress}`);
  return { key, pub, address };
}

const signBytes = (key, msg) => new Uint8Array(edSign(null, msg, key));

function verifySig(pub, msg, sig) {
  const k = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(pub)]), format: 'der', type: 'spki' });
  return edVerify(null, msg, k, sig);
}

// ---------------------------------------------------------------------------
// network steps
// ---------------------------------------------------------------------------

async function latestBlockhash(url) {
  const [{ value }, height] = await Promise.all([
    rpc(url, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    rpc(url, 'getBlockHeight', [{ commitment: 'confirmed' }]),
  ]);
  return { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight, blockHeight: height };
}

/**
 * Send a signed transaction and (unless noWait) poll until it is confirmed, fails, or its
 * blockhash expires. Returns { txid, status }.
 */
async function sendAndConfirm(url, tx, { noWait = false, intervalMs = 2000, timeoutMs = 120_000 } = {}) {
  const parsed = parseTransaction(tx);
  const txid = await rpc(url, 'sendTransaction', [bytesToBase64(tx), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
  info(`sent ${txid}`);
  if (noWait) return { txid, status: 'sent' };

  const blockhash = bytesToBase58(parsed.blockhash);
  const nonce = !!durableNonceAccount(parsed);
  const deadline = Date.now() + timeoutMs;
  info('waiting for confirmation…');
  for (;;) {
    const { value } = await rpc(url, 'getSignatureStatuses', [[txid], { searchTransactionHistory: false }]);
    const st = value?.[0];
    if (st?.err) die(`transaction ${txid} failed on chain: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
      info(`${st.confirmationStatus}`);
      return { txid, status: st.confirmationStatus };
    }
    if (!st && !nonce) {
      const valid = await rpc(url, 'isBlockhashValid', [blockhash, { commitment: 'confirmed' }]);
      if (valid && valid.value === false) {
        die(`transaction ${txid} expired: its blockhash is no longer valid and it never landed. Sign again with a fresh blockhash.`);
      }
    }
    if (Date.now() > deadline) {
      info(`not confirmed after ${timeoutMs / 1000}s; it may still land. Check an explorer for ${txid}.`);
      return { txid, status: 'unconfirmed' };
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

const pollOpts = (opts) => ({
  noWait: !!opts['no-wait'],
  intervalMs: opts.interval ? Number(opts.interval) : 2000,
  timeoutMs: opts.timeout ? Number(opts.timeout) * 1000 : 120_000,
});

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

async function cmdBlockhash(opts) {
  const url = rpcUrl(opts);
  const b = await latestBlockhash(url);
  const blocksLeft = b.lastValidBlockHeight - b.blockHeight;
  if (opts.json) return console.log(JSON.stringify({ ...b, blocksLeft }, null, 2));
  console.log(b.blockhash);
  info(`valid for about ${blocksLeft} more blocks (~${Math.round(blocksLeft * 0.4)} s at 400 ms/block), until block height ${b.lastValidBlockHeight}`);
}

function cmdInspect(env) {
  const payload = base64ToBytes(env.payload.data);
  console.log(`request   ${env.envelopeId}  ${env.method}`);
  console.log(`dApp      ${env.dappOrigin}`);
  console.log(`account   ${env.accountAddress}`);
  console.log(`network   ${networkOfChain(env.chain) ?? env.chain}`);
  if (isMessage(env)) {
    if (env.method === 'solana:signIn') console.log('type      Sign-In With Solana: check the domain below is the site you meant');
    console.log(`message   ${env.summary ?? `(binary, ${payload.length} bytes)`}`);
    return;
  }
  const tx = parseTransaction(payload);
  console.log(`summary   ${describeTransaction(tx)}`);
  console.log(`blockhash ${bytesToBase58(tx.blockhash)}${durableNonceAccount(tx) ? ' (durable nonce: does not expire)' : ''}`);
  tx.accountKeys.slice(0, tx.numRequiredSignatures).forEach((k, i) => {
    console.log(`signer ${i}  ${bytesToBase58(k)}  ${isZero(tx.signatures[i]) ? 'unsigned' : 'signed'}`);
  });
  console.log(`rebuild   ${env.rebuild.allowed ? 'allowed' : `forbidden (${env.rebuild.reason})`}`);
}

function cmdMessage(env, opts) {
  const payload = base64ToBytes(env.payload.data);
  const bytes = isMessage(env) ? payload : parseTransaction(payload).message;
  if (opts.out) {
    writeFileSync(opts.out, bytes);
    info(`wrote ${bytes.length} bytes to ${opts.out}`);
  } else {
    console.log(bytesToBase64(bytes));
  }
}

async function cmdSign(env, opts) {
  if (!opts.keypair) die('--keypair <file|-> required');
  if (opts.blockhash && opts['refresh-blockhash']) die('use either --blockhash or --refresh-blockhash, not both');
  const payload = base64ToBytes(env.payload.data);
  const base = { envelopeId: env.envelopeId, chain: env.chain };

  if (isMessage(env)) {
    const { key } = await loadKey(opts.keypair, env.accountAddress);
    return output({ ...base, signature: bytesToBase58(signBytes(key, payload)) }, opts);
  }

  let tx = payload;
  let rebuilt = false;
  let lastValidBlockHeight;
  if (opts.blockhash || opts['refresh-blockhash']) {
    if (!env.rebuild.allowed) die(`cannot change the blockhash: ${env.rebuild.reason} (other signatures would become invalid)`);
    if (durableNonceAccount(parseTransaction(tx))) die('transaction uses a durable nonce: it does not expire, so no new blockhash is needed');
    let hash = opts.blockhash;
    if (!hash) {
      const b = await latestBlockhash(rpcUrl(opts, env.chain));
      hash = b.blockhash;
      lastValidBlockHeight = b.lastValidBlockHeight;
      info(`new blockhash ${hash} (valid until block height ${lastValidBlockHeight})`);
    }
    let hb;
    try {
      hb = base58ToBytes(hash);
    } catch {
      die('--blockhash is not valid base58');
    }
    if (hb.length !== 32) die(`--blockhash must decode to 32 bytes, got ${hb.length}`);
    tx = withBlockhash(tx, hb);
    rebuilt = true;
    if (opts.blockhash) info('using the given blockhash: broadcast within about a minute of when it was fetched');
  }

  // Load the key only after the cheap checks, so a mistake doesn't make you paste it twice.
  const { key } = await loadKey(opts.keypair, env.accountAddress);
  const parsed = parseTransaction(tx);
  const idx = signerIndex(parsed, base58ToBytes(env.accountAddress));
  if (idx < 0) die('account is not a signer of this transaction');
  const sig = signBytes(key, parsed.message);
  tx = withSignature(tx, idx, sig);

  const missing = parsed.accountKeys
    .slice(0, parsed.numRequiredSignatures)
    .filter((_, i) => i !== idx && isZero(parseTransaction(tx).signatures[i]));
  if (missing.length) info(`warning: still missing ${missing.length} other signature(s)`);

  const result = {
    ...base,
    signedTransaction: bytesToBase64(tx),
    signature: bytesToBase58(sig),
    rebuilt,
    ...(lastValidBlockHeight ? { lastValidBlockHeight } : {}),
  };
  if (!opts.broadcast) return output(result, opts);

  const sent = await sendAndConfirm(rpcUrl(opts, env.chain), tx, pollOpts(opts));
  // For send requests the dApp needs only the id; keep that output unambiguous.
  if (env.method === 'solana:signAndSendTransaction') return output({ ...base, txid: sent.txid, status: sent.status }, opts);
  return output({ ...result, txid: sent.txid, status: sent.status }, opts);
}

async function cmdAttach(env, opts) {
  if (!opts.signature) die('--signature required');
  const s = opts.signature;
  const sig = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(s) ? base58ToBytes(s) : base64ToBytes(s);
  if (sig.length !== 64) die(`signature must be 64 bytes, got ${sig.length}`);
  const payload = base64ToBytes(env.payload.data);
  const pub = base58ToBytes(env.accountAddress);
  const parsed = parseTransaction(payload);
  const idx = signerIndex(parsed, pub);
  if (idx < 0) die('account is not a signer of this transaction');
  if (!verifySig(pub, parsed.message, sig)) die('signature does not verify against the transaction and account');
  const tx = withSignature(payload, idx, sig);
  output({ envelopeId: env.envelopeId, chain: env.chain, signedTransaction: bytesToBase64(tx), signature: bytesToBase58(sig) }, opts);
}

/** Send a transaction signed elsewhere: result.json from sign/attach, or a bare base64 transaction. */
async function cmdBroadcast(input, opts) {
  if (!input) die('result.json (or a base64 transaction) required');
  let tx;
  let meta = {};
  let text;
  try {
    text = readFileSync(input, 'utf8').trim();
  } catch {
    text = input.trim(); // not a file: treat the argument itself as the transaction
  }
  if (text.startsWith('{')) {
    meta = JSON.parse(text);
    if (!meta.signedTransaction) die('JSON has no signedTransaction');
    tx = base64ToBytes(meta.signedTransaction);
  } else {
    tx = base64ToBytes(text);
  }
  const parsed = parseTransaction(tx); // validates before sending
  parsed.signatures.forEach((s, i) => {
    if (isZero(s)) die(`signature slot ${i} (${bytesToBase58(parsed.accountKeys[i])}) is empty; the transaction is not fully signed`);
  });
  const sent = await sendAndConfirm(rpcUrl(opts, meta.chain), tx, pollOpts(opts));
  output({ ...(meta.envelopeId ? { envelopeId: meta.envelopeId } : {}), txid: sent.txid, status: sent.status }, opts);
}

// ---------------------------------------------------------------------------

async function main() {
  const { cmd, positional, opts } = parseArgs(process.argv.slice(2));
  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      return console.log(USAGE);
    case 'blockhash':
      return cmdBlockhash(opts);
    case 'broadcast':
      return cmdBroadcast(positional[0], opts);
    case 'inspect':
      return cmdInspect(loadEnvelope(positional[0]));
    case 'message':
      return cmdMessage(loadEnvelope(positional[0]), opts);
    case 'sign':
      return cmdSign(loadEnvelope(positional[0]), opts);
    case 'attach':
      return cmdAttach(loadEnvelope(positional[0]), opts);
    default:
      die(`unknown command ${cmd}\n\n${USAGE}`);
  }
}

main().catch((e) => die(e.message));
