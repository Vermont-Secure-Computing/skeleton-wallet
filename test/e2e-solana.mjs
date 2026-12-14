#!/usr/bin/env node
/**
 * End-to-end: Solana via Wallet Standard, with the real offline script as the signing pipeline.
 *
 *   pnpm test:e2e     (builds first)
 *
 * The test page plays the dApp: it discovers wallets through the Wallet Standard
 * app-ready event, connects, and asks for signatures. Node plays the user's signing
 * machine (offline/solana-sign.mjs + node:crypto keys).
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign as edSign, verify as edVerify, createPublicKey, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extPath = join(root, 'dist/chrome');
const SCRIPT = join(root, 'dist/offline/solana/solana-sign.mjs');
const PY = join(root, 'dist/offline/solana/solana_sign.py');
const tmp = await mkdtemp(join(tmpdir(), 'sw-sol-'));

// --- user's "signing machine" ------------------------------------------------

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  const d = [];
  for (const b of bytes) {
    let c = b;
    for (let i = 0; i < d.length; i++) { c += d[i] << 8; d[i] = c % 58; c = (c / 58) | 0; }
    while (c) { d.push(c % 58); c = (c / 58) | 0; }
  }
  let s = '';
  for (const b of bytes) { if (b) break; s += '1'; }
  for (let i = d.length - 1; i >= 0; i--) s += B58[d[i]];
  return s;
}

async function keypair(name) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const file = join(tmp, `${name}.json`);
  await writeFile(file, JSON.stringify([...seed, ...pub]));
  return { privateKey, pub: new Uint8Array(pub), address: b58(pub), file };
}
const sign = (kp, msg) => new Uint8Array(edSign(null, msg, kp.privateKey));
const verify = (pub, msg, sig) =>
  edVerify(null, msg, createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub)]), format: 'der', type: 'spki' }), sig);

/** Legacy transaction: signers..., one program key, one instruction with `data`. */
function buildTx(signers, blockhash = randomBytes(32), data = Buffer.from('hello')) {
  const program = randomBytes(32);
  const msg = Buffer.concat([
    Buffer.from([signers.length, 0, 1, signers.length + 1]),
    ...signers.map((p) => Buffer.from(p)),
    program,
    blockhash,
    Buffer.from([1, signers.length, 0, data.length]),
    data,
  ]);
  const tx = Buffer.concat([Buffer.from([signers.length]), Buffer.alloc(64 * signers.length), msg]);
  return { tx: new Uint8Array(tx), msg: new Uint8Array(msg), msgOffset: 1 + 64 * signers.length };
}
const msgOf = (tx, nSigs) => tx.subarray(1 + 64 * nSigs);
const sigAt = (tx, i) => tx.subarray(1 + 64 * i, 1 + 64 * (i + 1));

const runScript = (...args) => execFileSync('node', [SCRIPT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const A = await keypair('user');
const WRONG = await keypair('wrong');
const C = await keypair('cosigner');

// --- browser ---------------------------------------------------------------------

const server = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>Test dApp</title><h1>dApp</h1>');
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

const ctx = await chromium.launchPersistentContext(await mkdtemp(join(tmpdir(), 'sw-prof-')), {
  // Default: Playwright's own Chromium. Branded Google Chrome ignores --load-extension (since
  // Chrome 137), so CHROME should only point at Chromium or Chrome for Testing.
  executablePath: process.env.CHROME || undefined,
  headless: false,
  args: ['--headless=new', `--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, '--no-sandbox'],
});

let failures = 0;
async function step(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failures++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').slice(0, 4).join('\n       ')}`); }
}
const nextPopup = () => ctx.waitForEvent('page', { predicate: (p) => p.url().startsWith('chrome-extension://'), timeout: 10_000 });
const BOX = 'textarea:not([readonly])';

async function envelopeFrom(popup) {
  await popup.waitForSelector(BOX);
  const id = decodeURIComponent(popup.url().split('#/sign/')[1]);
  return popup.evaluate(async (id) => (await chrome.runtime.sendMessage({ channel: 'popup', msg: { type: 'getPending', id } })).value.envelope, id);
}
async function pasteAndCheck(popup, text) {
  await popup.fill(BOX, text);
  await popup.waitForFunction(() => !document.body.textContent.includes('Checking…'));
  return popup.textContent('body');
}
async function saveEnvelope(env) {
  const f = join(tmp, `${env.envelopeId}.json`);
  await writeFile(f, JSON.stringify(env));
  return f;
}

const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.waitForFunction(() => !!window.skeletonWallet);

// dApp side of the Wallet Standard: discover wallets.
await page.evaluate(() => {
  window.__wallets = [];
  const api = { register: (w) => { window.__wallets.push(w); return () => {}; } };
  window.addEventListener('wallet-standard:register-wallet', (e) => e.detail(api));
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
  window.__w = () => window.__wallets.find((w) => w.name === 'Skeleton Wallet');
});

/** Start a feature call in the page; returns a handle to await later. */
async function start(js, arg) {
  const popupP = nextPopup();
  await page.evaluate(`window.__r = (async (arg) => { ${js} })(${JSON.stringify(arg)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code, msg: e.message })); undefined`); // don't await the call itself
  return popupP;
}
const result = () => page.evaluate(() => window.__r);

await step('Wallet Standard discovery: registered with Solana features and chains', async () => {
  const info = await page.evaluate(() => {
    const w = window.__w();
    return w && { version: w.version, chains: [...w.chains], features: Object.keys(w.features), icon: w.icon.slice(0, 26) };
  });
  assert.ok(info, 'wallet not found');
  assert.equal(info.version, '1.0.0');
  assert.ok(info.chains.includes('solana:devnet'));
  for (const f of ['standard:connect', 'standard:disconnect', 'standard:events', 'solana:signTransaction', 'solana:signAndSendTransaction', 'solana:signMessage', 'solana:signIn']) {
    assert.ok(info.features.includes(f), `missing ${f}`);
  }
  assert.equal(info.icon, 'data:image/svg+xml;base64,');
});

await step('silent connect before authorisation returns no accounts', async () => {
  const n = await page.evaluate(async () => (await window.__w().features['standard:connect'].connect({ silent: true })).accounts.length);
  assert.equal(n, 0);
});

await step('standard:connect opens the connect window; account has 32-byte publicKey; change event fires', async () => {
  await page.evaluate(() => { window.__changes = 0; window.__w().features['standard:events'].on('change', () => window.__changes++); });
  const popup = await start(`const r = await window.__w().features['standard:connect'].connect(); return r.accounts.map(a => ({ address: a.address, pk: a.publicKey.length, chains: [...a.chains] }));`);
  await popup.waitForSelector('input.mono');
  await popup.fill('input.mono', A.address);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.equal(r.v[0].address, A.address);
  assert.equal(r.v[0].pk, 32);
  assert.ok((await page.evaluate(() => window.__changes)) >= 1);
});

const SIGN_TX = `const w = window.__w(); const [res] = await w.features['solana:signTransaction'].signTransaction({ account: w.accounts[0], transaction: new Uint8Array(arg), chain: 'solana:devnet' }); return [...res.signedTransaction];`;

await step('signTransaction → offline script `sign` → paste result.json → verified, identical, delivered', async () => {
  const { tx, msg } = buildTx([A.pub]);
  const popup = await start(SIGN_TX, [...tx]);
  const env = await envelopeFrom(popup);
  assert.equal(env.method, 'solana:signTransaction');
  assert.equal(env.chain, 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1');
  assert.equal(env.expiry.kind, 'solana-blockhash');
  assert.equal(env.rebuild.allowed, true);
  const out = runScript('sign', await saveEnvelope(env), '--keypair', A.file);
  const body = await pasteAndCheck(popup, out);
  assert.match(body, /Identical to the transaction the dApp built/);
  assert.match(body, /Signature verified/);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  const signed = new Uint8Array(r.v);
  assert.ok(verify(A.pub, msg, sigAt(signed, 0)), 'returned signature does not verify');
});

await step('Python example signer (solana_sign.py) → paste → verified, identical, delivered', async () => {
  const { tx, msg } = buildTx([A.pub]);
  const popup = await start(SIGN_TX, [...tx]);
  const env = await envelopeFrom(popup);
  const envFile = await saveEnvelope(env);
  assert.match(execFileSync('python3', [PY, 'inspect', envFile], { encoding: 'utf8' }), new RegExp(`signer 0  ${A.address}`));
  const out = execFileSync('python3', [PY, 'sign', envFile, '--keypair', A.file], { encoding: 'utf8' });
  const body = await pasteAndCheck(popup, out);
  assert.match(body, /Identical to the transaction the dApp built/);
  assert.match(body, /Signature verified/);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.ok(verify(A.pub, msg, sigAt(new Uint8Array(r.v), 0)));
  assert.throws(() => execFileSync('python3', [PY, 'sign', envFile, '--keypair', WRONG.file], { stdio: 'pipe' }), /but the request is for/);
});

await step('signature-only pipeline: `message` bytes signed externally, signature attached by the adapter', async () => {
  const { tx, msg } = buildTx([A.pub]);
  const popup = await start(SIGN_TX, [...tx]);
  const env = await envelopeFrom(popup);
  const msgB64 = runScript('message', await saveEnvelope(env)).trim();
  assert.deepEqual(new Uint8Array(Buffer.from(msgB64, 'base64')), msg);
  const body = await pasteAndCheck(popup, b58(sign(A, msg)));
  assert.match(body, /Signature verified/);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.ok(verify(A.pub, msg, sigAt(new Uint8Array(r.v), 0)));
});

await step('wrong key: signature rejected in the popup, Deliver disabled; Reject → 4001', async () => {
  const { tx, msg } = buildTx([A.pub]);
  const popup = await start(SIGN_TX, [...tx]);
  await envelopeFrom(popup);
  const body = await pasteAndCheck(popup, b58(sign(WRONG, msg)));
  assert.match(body, /does not match the original transaction/);
  assert.equal(await popup.isDisabled('button.primary'), true);
  await popup.getByRole('button', { name: 'Reject' }).click();
  const r = await result();
  assert.equal(r.ok, false);
  assert.equal(r.code, 4001);
});

await step('rebuilt (new blockhash) transaction: warning, "Deliver anyway", dApp gets the rebuilt tx', async () => {
  const { tx } = buildTx([A.pub]);
  const popup = await start(SIGN_TX, [...tx]);
  await envelopeFrom(popup);
  // Simulate --refresh-blockhash: new blockhash, re-sign.
  const re = Buffer.from(tx);
  const newHash = randomBytes(32);
  newHash.copy(re, 1 + 64 + 4 + 64);
  sign(A, msgOf(re, 1)).forEach((b, i) => (re[1 + i] = b));
  const body = await pasteAndCheck(popup, JSON.stringify({ signedTransaction: re.toString('base64') }));
  assert.match(body, /Rebuilt with a new blockhash/);
  assert.equal(await popup.textContent('button.primary'), 'Deliver anyway');
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.deepEqual(Buffer.from(r.v).subarray(1 + 64 + 4 + 64, 1 + 64 + 4 + 96), newHash);
});

await step('co-signed transaction: rebuild forbidden (script refuses, popup blocks); exact signature delivered', async () => {
  const { tx, msg } = buildTx([C.pub, A.pub]); // co-signer is fee payer and has already signed
  sign(C, msg).forEach((b, i) => (tx[1 + i] = b));
  const popup = await start(SIGN_TX, [...tx]);
  const env = await envelopeFrom(popup);
  assert.deepEqual(env.rebuild, { allowed: false, reason: 'co-signed' });
  assert.match(await popup.textContent('body'), /Other parties have already signed/);
  const envFile = await saveEnvelope(env);
  assert.throws(() => runScript('sign', envFile, '--keypair', A.file, '--refresh-blockhash', '--rpc', 'http://127.0.0.1:9'), /cannot change the blockhash/);
  // A rebuilt version must be refused by the popup.
  const re = Buffer.from(tx);
  randomBytes(32).copy(re, 1 + 128 + 4 + 96);
  re.fill(0, 1, 129);
  sign(A, msgOf(re, 2)).forEach((b, i) => (re[1 + 64 + i] = b));
  assert.match(await pasteAndCheck(popup, re.toString('base64')), /original is co-signed/);
  assert.equal(await popup.isDisabled('button.primary'), true);
  // The exact transaction, signed by the script, goes through with both signatures intact.
  const body = await pasteAndCheck(popup, runScript('sign', envFile, '--keypair', A.file));
  assert.match(body, /Identical/);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  const signed = new Uint8Array(r.v);
  assert.ok(verify(C.pub, msg, sigAt(signed, 0)), 'co-signer signature lost');
  assert.ok(verify(A.pub, msg, sigAt(signed, 1)), 'user signature invalid');
});

await step('signMessage: text shown in the popup, script signature verified and returned', async () => {
  const text = 'Sign in to Test dApp\nNonce: 8f3a91';
  const popup = await start(
    `const w = window.__w(); const [res] = await w.features['solana:signMessage'].signMessage({ account: w.accounts[0], message: new TextEncoder().encode(arg) }); return [...res.signature];`,
    text,
  );
  const env = await envelopeFrom(popup);
  assert.match(await popup.textContent('body'), /Nonce: 8f3a91/);
  const body = await pasteAndCheck(popup, runScript('sign', await saveEnvelope(env), '--keypair', A.file));
  assert.match(body, /Signature verified/);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.ok(verify(A.pub, Buffer.from(text), new Uint8Array(r.v)));
});

await step('signAndSendTransaction: pasted txid returned as the 64-byte signature', async () => {
  const { tx } = buildTx([A.pub]);
  const popup = await start(
    `const w = window.__w(); const [res] = await w.features['solana:signAndSendTransaction'].signAndSendTransaction({ account: w.accounts[0], transaction: new Uint8Array(arg), chain: 'solana:devnet' }); return [...res.signature];`,
    [...tx],
  );
  await envelopeFrom(popup);
  const fakeTxid = randomBytes(64);
  const body = await pasteAndCheck(popup, b58(fakeTxid));
  assert.match(body, /Transaction id/);
  assert.match(body, /explorer\.solana\.com\/tx\/.+cluster=devnet/);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.deepEqual(Buffer.from(r.v), fakeTxid);
});

/** Independent re-implementation of the SIWS text format, to check the extension's output. */
function siwsText(f) {
  let m = `${f.domain} wants you to sign in with your Solana account:\n${f.address}`;
  if (f.statement) m += `\n\n${f.statement}`;
  const lines = [];
  for (const [k, label] of [['uri', 'URI'], ['version', 'Version'], ['chainId', 'Chain ID'], ['nonce', 'Nonce'], ['issuedAt', 'Issued At'], ['expirationTime', 'Expiration Time'], ['notBefore', 'Not Before'], ['requestId', 'Request ID']]) {
    if (f[k]) lines.push(`${label}: ${f[k]}`);
  }
  if (f.resources) lines.push('Resources:', ...f.resources.map((r) => `- ${r}`));
  if (lines.length) m += `\n\n${lines.join('\n')}`;
  return m;
}

const SIGN_IN = `const w = window.__w(); const [res] = await w.features['solana:signIn'].signIn(arg); return { address: res.account.address, msg: new TextDecoder().decode(res.signedMessage), sig: [...res.signature], type: res.signatureType };`;

await step('signIn from disconnected: connect window, then sign-in window with fields; SIWS text exact, signature valid', async () => {
  await page.evaluate(() => window.__w().features['standard:disconnect'].disconnect());
  const host = new URL(page.url()).host;
  const input = { domain: host, statement: 'Sign in to Test dApp', uri: page.url(), version: '1', chainId: 'devnet', nonce: 'a1b2c3d4', issuedAt: '2026-12-09T12:00:00Z', resources: ['https://example.org/terms'] };
  const connectP = nextPopup();
  await page.evaluate(`window.__r = (async (arg) => { ${SIGN_IN} })(${JSON.stringify(input)}).then(v => ({ ok: true, v }), e => ({ ok: false, code: e.code, msg: e.message })); undefined`);
  const connect = await connectP;
  await connect.waitForSelector('input.mono');
  await connect.fill('input.mono', A.address);
  const signP = nextPopup();
  await connect.click('button.primary');
  const popup = await signP;
  const env = await envelopeFrom(popup);
  assert.equal(env.method, 'solana:signIn');
  const body = await popup.textContent('body');
  assert.match(body, /Sign-in request/);
  assert.match(body, /Nonce\s*a1b2c3d4/);
  assert.doesNotMatch(body, /Do not sign/);
  const out = runScript('sign', await saveEnvelope(env), '--keypair', A.file);
  assert.match(await pasteAndCheck(popup, out), /Signature verified/);
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.equal(r.v.address, A.address);
  assert.equal(r.v.type, 'ed25519');
  assert.equal(r.v.msg, siwsText({ ...input, address: A.address }));
  assert.ok(verify(A.pub, Buffer.from(r.v.msg), new Uint8Array(r.v.sig)));
});

await step('signIn with no fields: wallet fills domain and address only; missing-nonce warning', async () => {
  const popup = await start(SIGN_IN, {});
  const env = await envelopeFrom(popup);
  const host = new URL(page.url()).host;
  assert.equal(env.summary, siwsText({ domain: host, address: A.address }));
  assert.match(await popup.textContent('body'), /No nonce/);
  await popup.getByRole('button', { name: 'Skip sign-in (browse read-only)' }).click();
  assert.equal((await result()).code, 4001);
});

await step('signIn for another domain: blocking warning shown (phishing check)', async () => {
  const popup = await start(SIGN_IN, { domain: 'bank.example', nonce: 'x1' });
  await envelopeFrom(popup);
  const body = await popup.textContent('body');
  assert.match(body, /for "bank\.example", but the request comes from/);
  assert.match(body, /Do not sign/);
  await popup.getByRole('button', { name: 'Skip sign-in (browse read-only)' }).click();
  assert.equal((await result()).code, 4001);
});

await step('signIn for a different address than the connected one is refused without a window', async () => {
  const r = await page.evaluate(async (other) => {
    try { await window.__w().features['solana:signIn'].signIn({ address: other }); return 'resolved'; } catch (e) { return e.message; }
  }, C.address);
  assert.match(r, /connected account is/);
});

await step('legacy window.solana.signIn returns address, signedMessage, signature', async () => {
  const popup = await start(`const r = await window.solana.signIn({ nonce: 'n9' }); return { addr: r.address.toBase58(), sig: [...r.signature], msg: new TextDecoder().decode(r.signedMessage) };`);
  const env = await envelopeFrom(popup);
  await pasteAndCheck(popup, runScript('sign', await saveEnvelope(env), '--keypair', A.file));
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.equal(r.v.addr, A.address);
  assert.match(r.v.msg, /Nonce: n9/);
  assert.ok(verify(A.pub, Buffer.from(r.v.msg), new Uint8Array(r.v.sig)));
});

await step('legacy window.solana: trusted connect, signTransaction with raw bytes', async () => {
  const info = await page.evaluate(async () => {
    const p = window.solana;
    const { publicKey } = await p.connect({ onlyIfTrusted: true });
    return { skeleton: p.isSkeletonWallet, phantom: p.isPhantom, pk: publicKey.toBase58(), bytes: publicKey.toBytes().length };
  });
  assert.deepEqual(info, { skeleton: true, phantom: false, pk: A.address, bytes: 32 });
  const { tx, msg } = buildTx([A.pub]);
  const popup = await start(`return [...await window.solana.signTransaction(new Uint8Array(arg))];`, [...tx]);
  await envelopeFrom(popup);
  await pasteAndCheck(popup, b58(sign(A, msg)));
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.ok(verify(A.pub, msg, sigAt(new Uint8Array(r.v), 0)));
});

await step('transaction not requiring the connected account is refused before any popup', async () => {
  const { tx } = buildTx([C.pub]);
  const r = await page.evaluate(async (arr) => {
    const w = window.__w();
    try {
      await w.features['solana:signTransaction'].signTransaction({ account: w.accounts[0], transaction: new Uint8Array(arr) });
      return 'resolved';
    } catch (e) { return e.message; }
  }, [...tx]);
  assert.match(r, /does not require a signature/);
});

// --- address book and account switching -------------------------------------------

const extId = await (async () => {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  return new URL(sw.url()).host;
})();
async function openHome() {
  const home = await ctx.newPage();
  await home.goto(`chrome-extension://${extId}/popup/index.html`);
  await home.waitForSelector('h1');
  return home;
}

await step('address book: add a labelled address from the toolbar popup', async () => {
  const home = await openHome();
  await home.click('summary:has-text("Add an address")');
  await home.fill('input[aria-label="Public address"]', WRONG.address);
  await home.fill('input[aria-label="Label"]', 'watch: other');
  await home.click('button:has-text("Add address")');
  await home.waitForFunction(() => document.body.textContent.includes('watch: other'));
  await home.close();
});

await step('switch account from the toolbar: dApp gets a change event and the new address (Wallet Standard + window.solana)', async () => {
  await page.evaluate(() => {
    window.__ch = [];
    window.__w().features['standard:events'].on('change', (p) => p.accounts && window.__ch.push(p.accounts[0]?.address ?? null));
    window.__legacy = [];
    window.solana.on('accountChanged', (pk) => window.__legacy.push(pk.toBase58()));
  });
  const home = await openHome();
  const sel = home.locator('select[aria-label^="Solana account for"]');
  const optionText = await sel.locator('option', { hasText: 'watch: other' }).textContent();
  await sel.selectOption({ label: optionText });
  await page.waitForFunction((b) => window.__w().accounts[0]?.address === b, WRONG.address, { timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.__ch), [WRONG.address]);
  assert.deepEqual(await page.evaluate(() => window.__legacy), [WRONG.address]);
  assert.equal(await page.evaluate(() => window.solana.publicKey.toBase58()), WRONG.address);
  await home.close();
});

await step('disconnect from the toolbar reaches the open dApp page', async () => {
  const home = await openHome();
  await home.locator('.site button:has-text("Disconnect")').click();
  await page.waitForFunction(() => window.__w().accounts.length === 0, null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.solana.isConnected), false);
  await home.close();
});

await step('connect window lists saved addresses (most recent first); picking one connects it', async () => {
  const popup = await start(`const r = await window.__w().features['standard:connect'].connect(); return r.accounts[0].address;`);
  await popup.waitForSelector('fieldset.picker');
  const labels = await popup.locator('.pick-label').allTextContents();
  assert.equal(labels[0], 'watch: other');
  assert.ok(labels.includes('Another address'));
  assert.match(await popup.textContent('body'), /Connecting shares this address so the site can show what it owns/);
  assert.equal(await popup.isDisabled('button.primary'), false, 'first saved address is preselected');
  await popup.locator('label.pick', { hasText: A.address.slice(0, 8) }).click();
  await popup.click('button.primary');
  const r = await result();
  assert.ok(r.ok, r.msg);
  assert.equal(r.v, A.address);
});

await step('sign-in window offers "Skip sign-in (browse read-only)" instead of Reject', async () => {
  const popup = await start(SIGN_IN, { nonce: 'skip1' });
  await envelopeFrom(popup);
  assert.equal(await popup.getByRole('button', { name: 'Reject' }).count(), 0);
  await popup.getByRole('button', { name: 'Skip sign-in (browse read-only)' }).click();
  assert.equal((await result()).code, 4001);
});

await ctx.close();
server.close();
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
