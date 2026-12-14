# Dependencies and supply chain

skeleton-wallet is meant to be reviewable in full. This page lists everything the project
depends on and how to check a build.

## What ships to users

| Shipped | Third-party code |
|---|---|
| Browser extension (`dist/chrome`, `dist/firefox`, `dist/safari`) | **none** |
| Website (`site/`) | one script: GoatCounter visitor counting (`gc.zgo.at/count.js`, no cookies). Fonts are self-hosted (Fira Sans, SIL OFL, `site/fonts/OFL.txt`). The website is separate from the extension, which ships no third-party code |

The extension's Wallet Standard support, transaction parsing, base58/base64 and UI are all in
`src/`. Signature *verification* uses the browser's built-in WebCrypto. Shipped code is bundled
but not minified, so it reads like the source.

## Build and test tools (never shipped)

Pinned to exact versions in `package.json`, with `pnpm-lock.yaml` recording the full tree:

| Tool | Version | Why |
|---|---|---|
| esbuild | 0.28.2 | bundles each script into one file (content scripts cannot be ES modules) |
| typescript | 7.0.2 | type-checking only; emits nothing |
| playwright | 1.63.0 | browser tests only |

`.npmrc` sets `save-exact` and `engine-strict`; pnpm runs install scripts only for esbuild
(`pnpm.onlyBuiltDependencies`), which downloads its platform binary.

## CI

Both workflows (`.github/workflows/ci.yml`, `pages.yml`) use **no third-party actions**: every
step is plain shell, including the checkout. CI pins pnpm (10.28.0) and, for the Python example
signer's tests, `cryptography` (50.0.1). The browser tests download the Chromium build that
Playwright 1.63.0 pins (`playwright install chromium`); branded Google Chrome can't load an
unpacked extension from the command line.

## Example signers (`offline/`)

Examples, not part of the extension; see `offline/README.md` (no warranty).

| Example | Dependencies |
|---|---|
| `solana-sign.mjs` | none (Node's built-in `node:crypto`) |
| `solana_sign.py` | `cryptography`. Python's standard library has no Ed25519, and a pure-Python implementation would not be constant-time |
| `ledger-sign.mjs` | `@ledgerhq/hw-transport-node-hid`, `@ledgerhq/hw-app-solana` (needed to talk to the device; isolated in `offline/solana/package.json`) |

## Verifying a build

The build is deterministic: same source and pinned tools give byte-identical output.

```bash
pnpm install --frozen-lockfile
node scripts/build.mjs        # writes dist/SHA256SUMS
cd dist && sha256sum -c SHA256SUMS
```

Compare `dist/SHA256SUMS` with the hashes in the CI run summary for the same commit, or with a
release's published hashes.
