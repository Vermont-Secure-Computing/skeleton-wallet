#!/usr/bin/env node
/**
 * Tests for the example offline signers (Node and Python) against a mock Solana RPC server.
 *   node --test test/offline-solana.mjs        (after `node scripts/build.mjs`)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, sign as edSign, verify as edVerify, createPublicKey, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const NODE_SIGNER = join(root, 'dist/offline/solana/solana-sign.mjs');
const PY_SIGNER = join(root, 'dist/offline/solana/solana_sign.py');
const DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
let tmp;

// --- helpers -------------------------------------------------------------------

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (b) => {
  let n = BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x) break; s = '1' + s; }
  return s;
};

function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { privateKey, pub, seed, address: b58(pub), json: JSON.stringify([...seed, ...pub]), base58: b58(Buffer.concat([seed, pub])) };
}
const verify = (pub, msg, sig) =>
  edVerify(null, msg, createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]), format: 'der', type: 'spki' }), sig);

/** Legacy tx; signers first, then extra keys. Instruction 0 can be AdvanceNonceAccount. */
function buildTx(signers, { nonce = false } = {}) {
  const extra = nonce ? [randomBytes(32), randomBytes(32), Buffer.alloc(32)] : [randomBytes(32)];
  const keys = [...signers, ...extra];
  const ix = nonce
    ? Buffer.from([1, keys.length - 1, 3, signers.length, signers.length + 1, 0, 4, 4, 0, 0, 0])
    : Buffer.from([1, keys.length - 1, 0, 3, 1, 2, 3]);
  const msg = Buffer.concat([Buffer.from([signers.length, 0, extra.length, keys.length]), ...keys.map((k) => Buffer.from(k)), randomBytes(32), ix]);
  return Buffer.concat([Buffer.from([signers.length]), Buffer.alloc(64 * signers.length), msg]);
}
const BH = (nSigs, nKeys) => 1 + 64 * nSigs + 4 + 32 * nKeys; // blockhash offset in tx
const msgOf = (tx, nSigs) => tx.subarray(1 + 64 * nSigs);

async function envelope(tx, address, extra = {}) {
  const env = {
    version: 1, envelopeId: randomBytes(8).toString('hex'), family: 'solana', chain: DEVNET,
    method: 'solana:signTransaction', accountAddress: address,
    payload: { encoding: 'base64', data: tx.toString('base64') },
    rebuild: { allowed: true }, expiry: { kind: 'solana-blockhash', blockhash: '' }, ...extra,
  };
  const f = join(tmp, `${env.envelopeId}.json`);
  await writeFile(f, JSON.stringify(env));
  return { env, file: f };
}

function run(cmd, args, { input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { encoding: 'utf8' }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code ?? 1 : 0, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}
const signer = (args, opts) => run('node', [NODE_SIGNER, ...args], opts);
const py = (args, opts) => run('python3', [PY_SIGNER, ...args], opts);
async function keyFile(content) {
  const f = join(tmp, `k-${randomBytes(4).toString('hex')}`);
  await writeFile(f, content);
  return f;
}

// --- mock RPC ------------------------------------------------------------------

const rpcState = { blockhash: b58(randomBytes(32)), confirmAfterPolls: 1, polls: 0, statusErr: null, blockhashValid: true, sent: [], sendError: null };
let rpcUrl;
const server = createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const { method, params } = JSON.parse(body);
  const reply = (result) => res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  const error = (message, data) => res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32002, message, data } }));
  switch (method) {
    case 'getLatestBlockhash': return reply({ context: { slot: 1 }, value: { blockhash: rpcState.blockhash, lastValidBlockHeight: 1150 } });
    case 'getBlockHeight': return reply(1000);
    case 'sendTransaction': {
      if (rpcState.sendError) return error(rpcState.sendError, { logs: ['Program log: insufficient funds'] });
      const tx = Buffer.from(params[0], 'base64');
      rpcState.sent.push(tx);
      rpcState.polls = 0;
      return reply(b58(tx.subarray(1, 65))); // txid = first signature
    }
    case 'getSignatureStatuses': {
      rpcState.polls++;
      if (rpcState.statusErr) return reply({ value: [{ err: rpcState.statusErr, confirmationStatus: 'processed' }] });
      if (rpcState.confirmAfterPolls !== null && rpcState.polls > rpcState.confirmAfterPolls) return reply({ value: [{ err: null, confirmationStatus: 'confirmed' }] });
      return reply({ value: [null] });
    }
    case 'isBlockhashValid': return reply({ value: rpcState.blockhashValid });
    default: return error(`unknown method ${method}`);
  }
});
const resetRpc = () => Object.assign(rpcState, { confirmAfterPolls: 1, polls: 0, statusErr: null, blockhashValid: true, sent: [], sendError: null });

before(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'sw-offline-'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  rpcUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const FAST = ['--interval', '20'];

// --- blockhash -----------------------------------------------------------------

test('blockhash: prints the latest blockhash, and validity with --json', async () => {
  resetRpc();
  const plain = await signer(['blockhash', '--rpc', rpcUrl]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(plain.stdout.trim(), rpcState.blockhash);
  assert.match(plain.stderr, /150 more blocks/);
  const j = JSON.parse((await signer(['blockhash', '--rpc', rpcUrl, '--json'])).stdout);
  assert.deepEqual({ ...j }, { blockhash: rpcState.blockhash, lastValidBlockHeight: 1150, blockHeight: 1000, blocksLeft: 150 });
});

test('blockhash: unknown network is refused', async () => {
  const r = await signer(['blockhash', '--network', 'moonnet']);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /unknown network/);
});

// --- keys ----------------------------------------------------------------------

test('keys: JSON array file, base58 file, base58 via stdin, JSON via stdin all sign', async () => {
  const A = keypair();
  const tx = buildTx([A.pub]);
  const { file } = await envelope(tx, A.address);
  for (const [label, args, input] of [
    ['json file', ['--keypair', await keyFile(A.json)]],
    ['base58 file', ['--keypair', await keyFile(A.base58 + '\n')]],
    ['base58 stdin', ['--keypair', '-'], A.base58 + '\n'],
    ['json stdin', ['--keypair', '-'], A.json],
  ]) {
    const r = await signer(['sign', file, ...args], { input });
    assert.equal(r.code, 0, `${label}: ${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.chain, DEVNET);
    assert.ok(verify(A.pub, msgOf(tx, 1), Buffer.from(out.signedTransaction, 'base64').subarray(1, 65)), label);
  }
});

test('keys: wrong key and corrupt 64-byte key are refused', async () => {
  const A = keypair();
  const B = keypair();
  const { file } = await envelope(buildTx([A.pub]), A.address);
  const wrong = await signer(['sign', file, '--keypair', '-'], { input: B.base58 });
  assert.match(wrong.stderr, /but the request is for/);
  const corrupt = b58(Buffer.concat([A.seed, B.pub]));
  const bad = await signer(['sign', file, '--keypair', '-'], { input: corrupt });
  assert.match(bad.stderr, /corrupt/);
});

// --- offline blockhash swap -------------------------------------------------------

test('sign --blockhash: offline rebuild with a typed blockhash, signature valid', async () => {
  const A = keypair();
  const tx = buildTx([A.pub]);
  const { file } = await envelope(tx, A.address);
  const hash = randomBytes(32);
  const r = await signer(['sign', file, '--keypair', await keyFile(A.json), '--blockhash', b58(hash)]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const signed = Buffer.from(out.signedTransaction, 'base64');
  assert.equal(out.rebuilt, true);
  assert.deepEqual(signed.subarray(BH(1, 2), BH(1, 2) + 32), hash);
  assert.ok(verify(A.pub, msgOf(signed, 1), signed.subarray(1, 65)));
});

test('sign --blockhash: refused for co-signed, durable-nonce, and malformed hashes', async () => {
  const A = keypair();
  const co = await envelope(buildTx([A.pub]), A.address, { rebuild: { allowed: false, reason: 'co-signed' } });
  assert.match((await signer(['sign', co.file, '--keypair', await keyFile(A.json), '--blockhash', b58(randomBytes(32))])).stderr, /cannot change the blockhash: co-signed/);
  const nonce = await envelope(buildTx([A.pub], { nonce: true }), A.address);
  assert.match((await signer(['sign', nonce.file, '--keypair', await keyFile(A.json), '--blockhash', b58(randomBytes(32))])).stderr, /durable nonce/);
  const plain = await envelope(buildTx([A.pub]), A.address);
  assert.match((await signer(['sign', plain.file, '--keypair', await keyFile(A.json), '--blockhash', b58(randomBytes(20))])).stderr, /32 bytes/);
});

test('sign --refresh-blockhash: fetches from RPC and records lastValidBlockHeight', async () => {
  resetRpc();
  const A = keypair();
  const { file } = await envelope(buildTx([A.pub]), A.address);
  const r = await signer(['sign', file, '--keypair', await keyFile(A.json), '--refresh-blockhash', '--rpc', rpcUrl]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.lastValidBlockHeight, 1150);
  const signed = Buffer.from(out.signedTransaction, 'base64');
  assert.equal(b58(signed.subarray(BH(1, 2), BH(1, 2) + 32)), rpcState.blockhash);
});

// --- broadcast ---------------------------------------------------------------------

test('broadcast result.json: sends, waits, reports confirmed with txid and envelopeId', async () => {
  resetRpc();
  rpcState.confirmAfterPolls = 2;
  const A = keypair();
  const { file, env } = await envelope(buildTx([A.pub]), A.address);
  const res = join(tmp, 'res.json');
  await signer(['sign', file, '--keypair', await keyFile(A.json), '--out', res]);
  const r = await signer(['broadcast', res, '--rpc', rpcUrl, ...FAST]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const signed = JSON.parse(await readFile(res, 'utf8'));
  assert.equal(out.envelopeId, env.envelopeId);
  assert.equal(out.txid, signed.signature);
  assert.equal(out.status, 'confirmed');
  assert.equal(rpcState.sent.length, 1);
  assert.ok(rpcState.polls >= 3);
});

test('broadcast: --no-wait, bare base64 input', async () => {
  resetRpc();
  const A = keypair();
  const { file } = await envelope(buildTx([A.pub]), A.address);
  const signed = JSON.parse((await signer(['sign', file, '--keypair', await keyFile(A.json)])).stdout);
  const r = await signer(['broadcast', signed.signedTransaction, '--rpc', rpcUrl, '--no-wait']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).status, 'sent');
  assert.equal(rpcState.polls, 0);
});

test('broadcast: expired blockhash, on-chain failure, preflight error with logs, unsigned tx', async () => {
  const A = keypair();
  const { file } = await envelope(buildTx([A.pub]), A.address);
  const signed = JSON.parse((await signer(['sign', file, '--keypair', await keyFile(A.json)])).stdout).signedTransaction;

  resetRpc(); rpcState.confirmAfterPolls = null; rpcState.blockhashValid = false;
  const expired = await signer(['broadcast', signed, '--rpc', rpcUrl, ...FAST]);
  assert.notEqual(expired.code, 0);
  assert.match(expired.stderr, /expired/);

  resetRpc(); rpcState.statusErr = { InstructionError: [0, 'Custom'] };
  const failed = await signer(['broadcast', signed, '--rpc', rpcUrl, ...FAST]);
  assert.match(failed.stderr, /failed on chain/);

  resetRpc(); rpcState.sendError = 'Transaction simulation failed';
  const pre = await signer(['broadcast', signed, '--rpc', rpcUrl, ...FAST]);
  assert.match(pre.stderr, /simulation failed[\s\S]*insufficient funds/);

  resetRpc();
  const unsigned = await signer(['broadcast', buildTx([A.pub]).toString('base64'), '--rpc', rpcUrl]);
  assert.match(unsigned.stderr, /not fully signed/);
  assert.equal(rpcState.sent.length, 0);
});

test('sign --broadcast for signAndSendTransaction outputs only the txid', async () => {
  resetRpc();
  const A = keypair();
  const { file, env } = await envelope(buildTx([A.pub]), A.address, { method: 'solana:signAndSendTransaction' });
  const r = await signer(['sign', file, '--keypair', await keyFile(A.json), '--refresh-blockhash', '--broadcast', '--rpc', rpcUrl, ...FAST]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out).sort(), ['chain', 'envelopeId', 'status', 'txid']);
  assert.equal(out.envelopeId, env.envelopeId);
  assert.equal(out.status, 'confirmed');
});

test('unreachable RPC gives a clear error', async () => {
  const r = await signer(['blockhash', '--rpc', 'http://127.0.0.1:9']);
  assert.match(r.stderr, /cannot reach/);
});

// --- Python ------------------------------------------------------------------------

test('python: --blockhash offline rebuild, base58 key via stdin, durable nonce refused', async () => {
  const A = keypair();
  const tx = buildTx([A.pub]);
  const { file } = await envelope(tx, A.address);
  const hash = randomBytes(32);
  const r = await py(['sign', file, '--keypair', '-', '--blockhash', b58(hash)], { input: A.base58 });
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const signed = Buffer.from(out.signedTransaction, 'base64');
  assert.equal(out.rebuilt, true);
  assert.equal(out.chain, DEVNET);
  assert.deepEqual(signed.subarray(BH(1, 2), BH(1, 2) + 32), hash);
  assert.ok(verify(A.pub, msgOf(signed, 1), signed.subarray(1, 65)));

  const nonce = await envelope(buildTx([A.pub], { nonce: true }), A.address);
  assert.match((await py(['sign', nonce.file, '--keypair', '-', '--blockhash', b58(hash)], { input: A.base58 })).stderr, /durable nonce/);
  assert.match((await py(['inspect', nonce.file])).stdout, /durable nonce/);

  const B = keypair();
  assert.match((await py(['sign', file, '--keypair', '-'], { input: B.json })).stderr, /but the request is for/);
});

test('python and node produce byte-identical results for the same key and blockhash', async () => {
  const A = keypair();
  const { file } = await envelope(buildTx([A.pub]), A.address);
  const hash = b58(randomBytes(32));
  const k = await keyFile(A.json);
  const n = JSON.parse((await signer(['sign', file, '--keypair', k, '--blockhash', hash])).stdout);
  const p = JSON.parse((await py(['sign', file, '--keypair', k, '--blockhash', hash])).stdout);
  assert.equal(p.signedTransaction, n.signedTransaction); // Ed25519 is deterministic
});

test('signIn envelopes: Node and Python sign the SIWS text; inspect flags it as a sign-in', async () => {
  const A = keypair();
  const text = `127.0.0.1 wants you to sign in with your Solana account:\n${A.address}\n\nNonce: abc123`;
  const { file } = await envelope(Buffer.from(text), A.address, { method: 'solana:signIn', summary: text });
  const k = await keyFile(A.json);
  const n = JSON.parse((await signer(['sign', file, '--keypair', k])).stdout);
  const p = JSON.parse((await py(['sign', file, '--keypair', k])).stdout);
  for (const out of [n, p]) assert.ok(verify(A.pub, Buffer.from(text), Buffer.from(base58Decode(out.signature))));
  assert.equal(n.signature, p.signature);
  assert.match((await signer(['inspect', file])).stdout, /Sign-In With Solana/);
});

function base58Decode(s) {
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(B58.indexOf(c));
  const hex = n.toString(16);
  const body = Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex');
  const lead = s.match(/^1*/)[0].length;
  return Buffer.concat([Buffer.alloc(lead), body]);
}
