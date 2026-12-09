# skeleton-wallet

A keyless browser wallet for dApps. It presents itself to dApps as a normal wallet, but holds
no private key, signs nothing and makes no network requests. When a dApp asks for a signature,
a window shows the raw payload; you sign it with whatever you trust (hardware wallet, air-gapped
machine, CLI script) and paste the result back, or tell the dApp you broadcast it yourself.

See [docs/architecture.md](docs/architecture.md) for the design.

## Status

- Done: message relay (page ↔ content bridge ↔ background), pending-request registry, connect
  and sign windows, toolbar popup, per-browser builds, end-to-end test in Chrome.
- Next: Solana Wallet Standard adapter and offline signing script (Phase 2), then EVM, Bitcoin, …

## Build

```bash
pnpm install
pnpm build            # typecheck + dist/chrome, dist/firefox, dist/safari
pnpm dev              # watch mode, Chrome
pnpm test:e2e         # real Chrome via Playwright (set CHROME=/path/to/chrome if needed)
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
scripts/         build (and, Phase 2+, offline signing scripts)
test/            end-to-end tests
```
