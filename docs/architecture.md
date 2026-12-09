# skeleton-wallet architecture

A keyless browser wallet. dApps see a normal wallet; the extension hands every
signing request to the user's own pipeline and passes the result back.

## Invariants

1. **No keys, no crypto.** No private keys, no signing, no crypto libraries.
   Parsing transaction wire formats to compare bytes is allowed; producing signatures is not.
2. **No network.** No host permissions, `connect-src 'none'` on extension pages,
   no RPC, no balances. Everything that needs the network lives in the offline scripts.
3. **Addresses entered by hand.** On connect, the user picks a chain and pastes a public
   address. The last address per chain is remembered and pre-filled.
4. **The user decides how to sign.** The extension never prescribes a workflow.

## Layers

```
dApp page (MAIN world)
  injected adapters: Wallet Standard, EIP-1193 + EIP-6963, window.solana shim,
  Unisat / sats-connect, window.keplr, TON Connect JS bridge
  -> builds ExportEnvelope, holds the pending promise
        |  CustomEvent (skeleton-wallet:request / reply / push)
content bridge (ISOLATED world)   — relay only, no logic
        |  chrome.runtime messaging
background service worker
  - stamps dApp origin from sender (never trusted from the page)
  - storage.local: accounts, connections, settings
  - storage.session: pending connect / sign requests
  - opens popup windows (chrome.windows.create, type "popup")
        |
popup window (React)
  - Connect screen: choose chain, paste address, approve
  - Sign screen: payload, copy/download, paste-back, "I broadcast it myself"

offline scripts (outside the extension; may use network and keys)
  - fill / refresh blockhash, nonce, gas; sign; optionally broadcast
```

A dedicated popup window is used, not the toolbar popup, because the toolbar popup
closes as soon as the user switches to a terminal or another app.

## Supported interfaces

| Interface | Chains | Phase |
|---|---|---|
| Wallet Standard | Solana (then Sui, Aptos) | 2 (Sui/Aptos 5) |
| `window.solana` shim | Solana, legacy dApps | 2 |
| EIP-1193 + EIP-6963 | EVM | 3 |
| Unisat, sats-connect | Bitcoin | 4 |
| `window.keplr` | Cosmos | 5 |
| TON Connect JS bridge | TON | 5 |
| WalletConnect protocol | — | Deferred: needs a relay connection, conflicts with "no network" |

Impersonation flags (`isMetaMask`, `isPhantom`) for dApps that only list known wallets:
off by default, toggle in settings.

## Unsupported calls

Anything that would need RPC (`eth_call`, `eth_getBalance`, `eth_estimateGas`, …) is rejected
with error 4200 and a message telling the dApp to use its own RPC. Modern dApps (wagmi/viem,
Solana wallet-adapter) do reads through their own connection and are unaffected.

## Paste-back results

| Pasted | Sign methods | Send methods (`signAndSend`, `eth_sendTransaction`, …) |
|---|---|---|
| Signed transaction | Returned as-is | Rejected with a hint: broadcast it and paste the txid instead |
| Raw signature | Attached to the original message by the adapter | Same as left, then rejected as above |
| Transaction id | Rejected (`broadcast-externally`) | Resolves; dApp tracks it normally |
| Nothing ("I broadcast it myself") | Rejected (`broadcast-externally`) | Rejected (`broadcast-externally`) |

## Rebuilt transactions (changed blockhash / nonce)

- The popup compares the returned transaction with the original. If anything other than
  signatures changed, it is marked **rebuilt** and the user is warned before delivery.
- **Allowed** when the user's account is the only required signer.
- **Forbidden** when the original already carries other signatures (co-signed or sponsored):
  a rebuild invalidates them. The popup offers only the broadcast-externally path.
- A raw signature cannot be combined with a rebuild; it only fits the original message.
- Known failure: a dApp may confirm against its original `lastValidBlockHeight` and report
  "expired" even though the rebuilt transaction landed. Mitigations: prefer the txid path for
  send methods, warn before delivery, and show the signature with an explorer link.

## Errors

Every rejection maps onto the interface's standard error (EIP-1193 codes, Wallet Standard
errors) so dApps show a sensible message instead of hanging. See `src/core/constants.ts`.

## Lifetime of a request

Pending requests live in `storage.session` (background) and as promises in the page.
Closing the popup does not lose the request; reopening the extension shows it again.
Closing or reloading the dApp tab ends the dApp's side of the flow; the background then
drops the request and the user can still broadcast externally.
