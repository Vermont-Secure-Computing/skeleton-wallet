#!/usr/bin/env node
/**
 * Build the extension for one or more browsers.
 *
 *   node scripts/build.mjs                 # all targets
 *   node scripts/build.mjs chrome firefox  # selected targets
 *   node scripts/build.mjs --watch chrome  # rebuild on change
 *
 * Output: dist/<target>/  (load unpacked, or zip for store upload)
 *
 * Every script is bundled as a single classic IIFE file: content scripts cannot be
 * ES modules, and one format for everything keeps the targets identical apart from
 * the manifest.
 */
import { build, context } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const watch = args.includes('--watch');
const ALL = ['chrome', 'firefox', 'safari'];
const targets = args.filter((a) => !a.startsWith('--'));
const selected = targets.length ? targets : ALL;

for (const t of selected) if (!ALL.includes(t)) throw new Error(`Unknown target "${t}". Use: ${ALL.join(', ')}`);

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const base = JSON.parse(await readFile(join(root, 'src/manifest.base.json'), 'utf8'));

/** Per-browser manifest differences. Everything else is shared. */
function manifestFor(target) {
  const m = structuredClone(base);
  m.version = pkg.version;
  switch (target) {
    case 'chrome': // also Edge, Brave, Opera, Arc
      m.minimum_chrome_version = '111'; // world: "MAIN" content scripts
      m.background = { service_worker: 'background.js' };
      break;
    case 'firefox':
      // Firefox MV3 runs background scripts as an event page, not a service worker.
      m.background = { scripts: ['background.js'] };
      m.browser_specific_settings = {
        gecko: { id: 'skeleton-wallet@vermontsecurecomputing.com', strict_min_version: '128.0' }, // world: "MAIN"
      };
      break;
    case 'safari':
      // Convert with: xcrun safari-web-extension-converter dist/safari
      m.background = { service_worker: 'background.js' };
      break;
  }
  return m;
}

const entries = {
  background: 'src/background/index.ts',
  injected: 'src/injected/index.ts',
  bridge: 'src/content/bridge.ts',
  'popup/popup': 'src/popup/main.ts',
};

async function buildTarget(target) {
  const out = join(root, 'dist', target);
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, 'popup'), { recursive: true });

  const opts = {
    absWorkingDir: root,
    entryPoints: entries,
    outdir: out,
    bundle: true,
    format: 'iife',
    target: target === 'firefox' ? ['firefox128'] : target === 'safari' ? ['safari16'] : ['chrome111'],
    sourcemap: watch ? 'inline' : false,
    minify: false, // keep the shipped code readable for audits and store review
    legalComments: 'none',
    logLevel: 'warning',
  };

  await writeFile(join(out, 'manifest.json'), JSON.stringify(manifestFor(target), null, 2));
  await cp(join(root, 'src/popup/index.html'), join(out, 'popup/index.html'));
  await cp(join(root, 'src/popup/popup.css'), join(out, 'popup/popup.css'));
  await cp(join(root, 'src/icons'), join(out, 'icons'), { recursive: true, filter: (f) => !f.endsWith('.svg') });

  if (watch) {
    const ctx = await context(opts);
    await ctx.watch();
    console.log(`watching ${target} -> dist/${target}`);
  } else {
    await build(opts);
    console.log(`built ${target} -> dist/${target}`);
  }
}

/** Offline signing scripts: run on the user's signing machine with plain Node, no dependencies. */
async function buildOffline() {
  await rm(join(root, 'dist/offline'), { recursive: true, force: true });
  await build({
    absWorkingDir: root,
    entryPoints: { 'solana/solana-sign': 'offline/solana/solana-sign.mjs' },
    outdir: join(root, 'dist/offline'),
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: ['node18'],
    banner: { js: '#!/usr/bin/env node' },
    logLevel: 'warning',
  });
  // Examples that run as-is (no bundling needed) and the README with the no-warranty notice.
  for (const f of ['README.md', 'solana/solana_sign.py', 'solana/ledger-sign.mjs', 'solana/package.json']) {
    await cp(join(root, 'offline', f), join(root, 'dist/offline', f));
  }
  console.log('built offline -> dist/offline');
}

await Promise.all([...selected.map(buildTarget), watch ? null : buildOffline()]);

/**
 * dist/SHA256SUMS: one line per shipped file, sorted. The build is deterministic (pinned
 * esbuild, no minification, no timestamps), so anyone can rebuild a release from source and
 * compare with `sha256sum -c` or against the hashes CI publishes.
 */
async function writeHashes() {
  const dist = join(root, 'dist');
  const files = (await readdir(dist, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name).slice(dist.length + 1))
    .filter((f) => f !== 'SHA256SUMS')
    .sort();
  const lines = [];
  for (const f of files) lines.push(`${createHash('sha256').update(await readFile(join(dist, f))).digest('hex')}  ${f}`);
  await writeFile(join(dist, 'SHA256SUMS'), lines.join('\n') + '\n');
  console.log(`hashed ${files.length} files -> dist/SHA256SUMS`);
}

if (!watch) await writeHashes();
