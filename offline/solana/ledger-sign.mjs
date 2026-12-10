#!/usr/bin/env node
/**
 * skeleton-wallet example signer for a Ledger hardware wallet (Solana app).
 *
 * EXAMPLE CODE, PROVIDED AS IS, WITHOUT WARRANTY. NOT RUN IN CI: it needs a physical
 * device. Read it before use; see offline/README.md.
 *
 * Setup (in this folder):
 *   npm install                      # installs the two @ledgerhq packages from package.json
 *   Ledger: unlock, open the Solana app; enable "blind signing" for non-trivial transactions.
 *
 *   node ledger-sign.mjs address [--path "44'/501'/0'"]
 *   node ledger-sign.mjs sign envelope.json [--path "44'/501'/0'"] [--out result.json]
 *
 * The device signs the transaction MESSAGE and returns a 64-byte signature; this script
 * places it in the transaction. Paste the output back into the skeleton-wallet sign window.
 *
 * Message signing: the Ledger Solana app only signs Solana "off-chain messages" (with their
 * own header), not arbitrary bytes, so most dApp signMessage requests cannot be signed here.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import TransportNodeHid from '@ledgerhq/hw-transport-node-hid';
import Solana from '@ledgerhq/hw-app-solana';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'));
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}

function shortvec(b, o) {
  let v = 0;
  for (let i = 0; i < 3; i++) {
    const byte = b[o++];
    v |= (byte & 0x7f) << (7 * i);
    if (!(byte & 0x80)) return [v, o];
  }
  throw new Error('invalid shortvec');
}

/** Signature offset, message bytes and signer keys of a serialized transaction. */
function parseTx(tx) {
  const [nSigs, sigOff] = shortvec(tx, 0);
  const msg = tx.subarray(sigOff + 64 * nSigs);
  const m = msg[0] & 0x80 ? 1 : 0;
  const nReq = msg[m];
  const [, k] = shortvec(msg, m + 3);
  const signers = Array.from({ length: nReq }, (_, i) => msg.subarray(k + 32 * i, k + 32 * (i + 1)));
  return { sigOff, msg, signers };
}

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const path = opt('path', "44'/501'/0'");
const die = (m) => { console.error(`error: ${m}`); process.exit(1); };

// CJS/ESM interop: these packages export their class as `default`.
const Transport = TransportNodeHid.default ?? TransportNodeHid;
const SolanaApp = Solana.default ?? Solana;
const transport = await Transport.create();
const solana = new SolanaApp(transport);

try {
  const { address } = await solana.getAddress(path); // raw 32-byte public key
  const me = b58(address);

  if (args[0] === 'address') {
    console.log(me);
  } else if (args[0] === 'sign') {
    const env = JSON.parse(readFileSync(args[1] ?? die('envelope file required'), 'utf8'));
    if (env.version !== 1 || env.family !== 'solana') die('not a skeleton-wallet Solana envelope (v1)');
    if (env.accountAddress !== me) die(`device address at ${path} is ${me}, but the request is for ${env.accountAddress}`);
    if (env.method === 'solana:signMessage' || env.method === 'solana:signIn') die('the Ledger Solana app cannot sign arbitrary dApp messages or sign-in requests (see header)');

    const tx = Buffer.from(env.payload.data, 'base64');
    const { sigOff, msg, signers } = parseTx(tx);
    const idx = signers.findIndex((s) => b58(s) === me);
    if (idx < 0) die('device account is not a signer of this transaction');

    console.error('Confirm on the device…');
    const { signature } = await solana.signTransaction(path, Buffer.from(msg));
    signature.copy(tx, sigOff + 64 * idx);

    const result = { envelopeId: env.envelopeId, signedTransaction: tx.toString('base64'), signature: b58(signature) };
    const text = JSON.stringify(result, null, 2);
    const out = opt('out');
    if (out) { writeFileSync(out, text + '\n'); console.error(`wrote ${out}`); } else console.log(text);
  } else {
    die('usage: ledger-sign.mjs address | sign <envelope.json> [--path <bip32>] [--out <file>]');
  }
} finally {
  await transport.close();
}
