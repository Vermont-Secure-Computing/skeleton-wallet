/**
 * Regenerate the website screenshots (site/img) from the real extension.
 * Needs dist/chrome built, Playwright, Chrome, and permission to bind port 80 (for a clean http://localhost origin).
 *   node scripts/screenshots.mjs
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
const ext = root + 'dist/chrome';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (b) => { let n = BigInt('0x' + Buffer.from(b).toString('hex')); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x) break; s = '1' + s; } return s; };
const keyOf = (s) => { let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c)); return Buffer.from(n.toString(16).padStart(64, '0'), 'hex'); };
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32), pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
writeFileSync('/tmp/kp.json', JSON.stringify([...seed, ...pub]));
const addr = b58(pub);
const compute = keyOf('ComputeBudget111111111111111111111111111111'), token = keyOf('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const msg = Buffer.concat([Buffer.from([1,0,2,5]), pub, randomBytes(32), randomBytes(32), compute, token, randomBytes(32), Buffer.from([2, 3,0,5, 2,0x80,0x1a,0x06,0x00, 4,3,1,2,0,9, 3,0x40,0x42,0x0f,0,0,0,0,0])]);
const tx = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), msg]);
const s = createServer((_, r) => { r.writeHead(200, {'content-type':'text/html'}); r.end('<title>Example dApp</title>'); }).listen(80,'127.0.0.1');
await new Promise(r => s.once('listening', r));
const ctx = await chromium.launchPersistentContext('/tmp/shot' + Date.now(), { executablePath: '/usr/bin/google-chrome', headless: false, deviceScaleFactor: 2, args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox', '--force-device-scale-factor=2'] });
const page = await ctx.newPage();
await page.goto('http://localhost/');
await page.waitForFunction(() => !!window.skeletonWallet);
await page.evaluate(() => { window.__wallets=[]; const api={register:(w)=>{window.__wallets.push(w);return()=>{}}}; window.dispatchEvent(new CustomEvent('wallet-standard:app-ready',{detail:api})); window.__w=()=>window.__wallets[0]; });
const fit = async (p) => { await p.setViewportSize({ width: 420, height: 1200 }); };
let pp = ctx.waitForEvent('page');
await page.evaluate(() => { window.__c = window.__w().features['standard:connect'].connect(); 0; });
let popup = await pp; await popup.waitForSelector('input.mono'); await popup.emulateMedia({ colorScheme: 'light' });
await popup.fill('input.mono', addr); await popup.fill('input:not(.mono)', 'Ledger cold #1');
await fit(popup); await popup.locator('main').screenshot({ path: root + 'site/img/connect-window.png' });
await popup.click('button.primary'); await page.evaluate(() => window.__c);
pp = ctx.waitForEvent('page');
await page.evaluate((t) => { const w = window.__w(); window.__s = w.features['solana:signTransaction'].signTransaction({ account: w.accounts[0], transaction: new Uint8Array(t), chain: 'solana:mainnet' }); 0; }, [...tx]);
popup = await pp; await popup.waitForSelector('textarea'); await popup.emulateMedia({ colorScheme: 'light' });
const id = decodeURIComponent(popup.url().split('#/sign/')[1]);
const env = await popup.evaluate(async (id) => (await chrome.runtime.sendMessage({ channel: 'popup', msg: { type: 'getPending', id } })).value.envelope, id);
writeFileSync('/tmp/env.json', JSON.stringify(env));
const out = execFileSync('node', [root + 'dist/offline/solana/solana-sign.mjs', 'sign', '/tmp/env.json', '--keypair', '/tmp/kp.json'], { encoding: 'utf8' });
await popup.fill('textarea:not([readonly])', out);
await popup.waitForFunction(() => !document.body.textContent.includes('Checking…'));
await fit(popup); await popup.locator('main').screenshot({ path: root + 'site/img/sign-window.png' });
await ctx.close(); s.close();
