# skeleton-wallet

A keyless browser wallet for dApps. It presents itself to dApps as a normal wallet, but holds
no private key, signs nothing and makes no network requests. When a dApp asks for a signature,
a window shows the raw payload; you sign it with whatever you trust (hardware wallet, air-gapped
machine, CLI script) and paste the result back, or tell the dApp you broadcast it yourself.

See [docs/architecture.md](docs/architecture.md) for the design.

## Status

- Done: message relay, connect and sign windows, toolbar popup, per-browser builds.
- Done: **Solana** via Wallet Standard and a `window.solana` shim, with pre-delivery checks
  (signature verification, rebuild detection) and a zero-dependency offline signing script.
- Next: EVM (EIP-1193 + EIP-6963), then Bitcoin, Sui, Cosmos, TON.

## Signing a Solana request offline

```bash
node dist/offline/solana/solana-sign.mjs inspect envelope.json
node dist/offline/solana/solana-sign.mjs sign envelope.json --keypair - --out result.json   # paste key, hidden
# slow, air-gapped pipeline: get a blockhash online, sign offline, broadcast online
node dist/offline/solana/solana-sign.mjs blockhash --network mainnet
node dist/offline/solana/solana-sign.mjs sign envelope.json --keypair - --blockhash <value> --out result.json
node dist/offline/solana/solana-sign.mjs broadcast result.json
```
Paste `result.json` (or the signature, or a txid) into the sign window.

More example signers (Python for air-gapped machines, Ledger) and the paste-back formats are in
[offline/README.md](offline/README.md). They are examples only, without warranty.

## Build

```bash
pnpm install
pnpm build            # typecheck + dist/chrome, dist/firefox, dist/safari
pnpm dev              # watch mode, Chrome
pnpm exec playwright install chromium   # once: the browser the tests use
pnpm test:e2e         # Chromium via Playwright (CHROME=/path for Chromium or Chrome for Testing;
                      # regular Google Chrome can't load the extension from the command line)
```

Load unpacked:

- **Chrome / Edge / Brave:** `chrome://extensions` → Developer mode → Load unpacked → `dist/chrome`
- **Firefox:** `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `dist/firefox/manifest.json`,
  then in `about:addons` allow the extension to access websites (MV3 site access is opt-in in Firefox)
- **Safari:** `xcrun safari-web-extension-converter dist/safari`, then build the generated Xcode project

Check it's running: open any https page, look for `[skeleton-wallet] injected on …` in the console
(verbose level), and `window.skeletonWallet` is defined.

## Layout

```
src/core/        contract (types.ts), chain registry, encodings, paste parser — no browser APIs
src/platform/    cross-browser extension API surface
src/injected/    MAIN world: client, pending registry, (Phase 2+) chain adapters
src/content/     ISOLATED world relay
src/background/  router, storage, request windows
src/popup/       toolbar popup + connect/sign windows
scripts/         build
offline/         example offline signers + formats (copied/bundled to dist/offline)
site/            project website (GitHub Pages; scripts/screenshots.mjs refreshes site/img)
src/icons/       icon sources (SVG) and PNGs; scripts/icons.sh regenerates
test/            end-to-end tests
```

## Dependencies

The extension and website ship no third-party code; build tools are pinned and CI uses no
third-party actions. See [docs/supply-chain.md](docs/supply-chain.md), including how to verify a build
against its published hashes.

## License

[MIT](LICENSE). Provided as is, without warranty; see the license and [offline/README.md](offline/README.md).
