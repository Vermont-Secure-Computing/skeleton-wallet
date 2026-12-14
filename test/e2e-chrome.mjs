#!/usr/bin/env node
/**
 * End-to-end test of the message relay in a real Chrome with the extension loaded.
 *
 *   pnpm test:e2e            (builds dist/chrome first)
 *   CHROME=/path/to/chrome node test/e2e-chrome.mjs
 *
 * Drives the page-side client directly (window.skeletonWallet.client) and the
 * popup windows the background opens, covering connect, reconnect, paste-back checks,
 * external broadcast, txid paste-back, and tab-close orphaning.
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extPath = join(root, 'dist/chrome');
const SOL_ADDR = '7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs';
const SOL_DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';

const server = createServer((_, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>Test dApp</title><h1>dApp</h1>');
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const ctx = await chromium.launchPersistentContext(await mkdtemp(join(tmpdir(), 'sw-')), {
  // Default: Playwright's own Chromium. Branded Google Chrome ignores --load-extension (since
  // Chrome 137), so CHROME should only point at Chromium or Chrome for Testing.
  executablePath: process.env.CHROME || undefined,
  headless: false,
  args: ['--headless=new', `--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`, '--no-sandbox'],
});

let failures = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}\n       ${e.message}`);
  }
}

const nextPopup = () => ctx.waitForEvent('page', { predicate: (p) => p.url().startsWith('chrome-extension://'), timeout: 10_000 });

const page = await ctx.newPage();
await page.goto(url);
await page.waitForFunction(() => !!window.skeletonWallet, null, { timeout: 10_000 });

const baseEnvelope = (method, data = 'AQID') => ({
  family: 'solana',
  chain: SOL_DEVNET,
  method,
  via: 'wallet-standard',
  accountAddress: SOL_ADDR,
  payload: { encoding: 'base64', data },
  expiry: { kind: 'solana-blockhash', blockhash: '11111111111111111111111111111111' },
  rebuild: { allowed: true },
  signingInstructions: { script: 'solana-sign.js', steps: ['Run the script', 'Paste the output'] },
});

await step('injected script exposes the client', async () => {
  assert.equal(await page.evaluate(() => window.skeletonWallet.version), '0.1.0');
});

await step('silent connect fails when not connected', async () => {
  const code = await page.evaluate(() =>
    window.skeletonWallet.client.connect({ family: 'solana', via: 'wallet-standard', silent: true }).then(() => 0, (e) => e.code),
  );
  assert.equal(code, 4100);
});

await step('connect: popup opens, address entered, promise resolves', async () => {
  const popupP = nextPopup();
  await page.evaluate((chain) => {
    window.__conn = window.skeletonWallet.client.connect({ family: 'solana', chain, via: 'wallet-standard' });
  }, SOL_DEVNET);
  const popup = await popupP;
  await popup.waitForSelector('input.mono');
  assert.match(await popup.textContent('body'), /Connection request/);
  await popup.fill('input.mono', 'not-an-address');
  assert.equal(await popup.isDisabled('button.primary'), true, 'invalid address must disable Connect');
  await popup.fill('input.mono', SOL_ADDR);
  await popup.click('button.primary');
  const acct = await page.evaluate(() => window.__conn);
  assert.equal(acct.address, SOL_ADDR);
  assert.equal(acct.chain, SOL_DEVNET);
});

await step('reconnect resolves without a popup', async () => {
  const acct = await page.evaluate(() => window.skeletonWallet.client.connect({ family: 'solana', via: 'wallet-standard' }));
  assert.equal(acct.address, SOL_ADDR);
});

await step('signing for an unconnected account is refused', async () => {
  const code = await page.evaluate((env) => {
    return window.skeletonWallet.client
      .requestSignature({ ...env, accountAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' })
      .then(() => 0, (e) => e.code);
  }, baseEnvelope('solana:signTransaction'));
  assert.equal(code, 4100);
});

await step('sign: paste-back is checked against the payload (garbage payload → Deliver disabled → Reject)', async () => {
  const popupP = nextPopup();
  await page.evaluate((env) => {
    window.__sig = window.skeletonWallet.client.requestSignature(env).then(() => 'resolved', (e) => e.code);
  }, baseEnvelope('solana:signTransaction'));
  const popup = await popupP;
  await popup.waitForSelector('textarea:not([readonly])');
  await popup.fill('textarea:not([readonly])', Buffer.alloc(64, 7).toString('base64'));
  await popup.waitForFunction(() => !document.body.textContent.includes('Checking…'));
  assert.match(await popup.textContent('body'), /Detected: Signature \(64 bytes\)/);
  assert.equal(await popup.isDisabled('button.primary'), true, 'must not deliver against an unparseable transaction');
  await popup.getByRole('button', { name: 'Reject' }).click();
  assert.equal(await page.evaluate(() => window.__sig), 4001);
});

await step('sign: "I broadcast it myself" (two-step) rejects with broadcast-externally', async () => {
  const popupP = nextPopup();
  await page.evaluate((env) => {
    window.__ext = window.skeletonWallet.client.requestSignature(env).then(
      () => 'resolved',
      (e) => `${e.code}:${e.reason}`,
    );
  }, baseEnvelope('solana:signTransaction'));
  const popup = await popupP;
  const btn = popup.getByRole('button', { name: 'I broadcast it myself' });
  await btn.click();
  await popup.getByRole('button', { name: /Confirm/ }).click();
  assert.equal(await page.evaluate(() => window.__ext), '4001:broadcast-externally');
});

await step('signAndSend: signed tx is refused, base58 txid resolves as broadcastReceipt', async () => {
  const popupP = nextPopup();
  await page.evaluate((env) => {
    window.__send = window.skeletonWallet.client.requestSignature(env);
  }, baseEnvelope('solana:signAndSendTransaction'));
  const popup = await popupP;
  const box = 'textarea:not([readonly])';
  await popup.waitForSelector(box);
  await popup.fill(box, Buffer.alloc(200, 1).toString('base64'));
  assert.match(await popup.textContent('body'), /expects a transaction id/);
  assert.equal(await popup.isDisabled('button.primary'), true);
  const txid = '5'.repeat(87); // shape-valid base58, 64 bytes
  await popup.fill(box, txid);
  await popup.click('button.primary');
  const res = await page.evaluate(() => window.__send);
  assert.equal(res.kind, 'broadcastReceipt');
  assert.equal(res.txid, txid);
});

await step('closing the dApp tab orphans its sign request; popup says so', async () => {
  const popupP = nextPopup();
  await page.evaluate((env) => {
    window.skeletonWallet.client.requestSignature(env).catch(() => {});
  }, baseEnvelope('solana:signTransaction'));
  const popup = await popupP;
  await popup.waitForSelector('textarea');
  await page.close();
  await popup.waitForTimeout(300);
  await popup.reload();
  await popup.waitForSelector('textarea');
  assert.match(await popup.textContent('body'), /tab was closed or reloaded/);
});

await step('stored v1 state (one address per chain) migrates into the address book', async () => {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  await sw.evaluate((addr) => chrome.storage.local.set({ 'sw:state': {
    version: 1,
    accounts: { 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': { family: 'solana', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: addr, label: 'old cold' } },
    connections: {}, settings: { impersonate: { metamask: false, phantom: false } },
  } }), '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin');
  const home = await ctx.newPage();
  await home.goto(`chrome-extension://${id}/popup/index.html`);
  await home.waitForSelector('h1');
  assert.match(await home.textContent('body'), /old cold/);
  const st = await home.evaluate(async () => (await chrome.runtime.sendMessage({ channel: 'popup', msg: { type: 'getState' } })).value);
  assert.equal(st.version, 2);
  assert.equal(st.addresses[0].address, '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin');
  assert.equal(st.accounts, undefined);
  await home.close();
});

await step('manifest requests no host permissions and blocks network from extension pages', async () => {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const m = await sw.evaluate(() => chrome.runtime.getManifest());
  assert.deepEqual(m.permissions, ['storage']);
  assert.equal(m.host_permissions, undefined);
  assert.match(m.content_security_policy.extension_pages, /connect-src 'none'/);
});

await ctx.close();
server.close();
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
