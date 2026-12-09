# Offline signing examples

skeleton-wallet does not sign anything. It hands you an **envelope** (a JSON file describing
what the dApp wants signed) and accepts the result back. How you sign is up to you.

This folder contains **example** signers so the round trip works out of the box.

> **No warranty, no security responsibility.** These are examples, provided as is, without
> warranty of any kind. They are short on purpose so you can read them in full. Whether they
> are appropriate for your keys, your machine and your threat model is your decision. Review
> them, or write your own: the formats below are all you need. Licensed under the
> [MIT License](../LICENSE), which includes the full warranty disclaimer.

## The examples

| Example | Chain | Runs on | Dependencies | Network | Tested in CI |
|---|---|---|---|---|---|
| [`solana/solana-sign.mjs`](solana/solana-sign.mjs) | Solana | Node 18+ | none | only with `--refresh-blockhash` / `--broadcast` | yes |
| [`solana/solana_sign.py`](solana/solana_sign.py) | Solana | Python 3.8+ | `cryptography` | never | yes |
| [`solana/ledger-sign.mjs`](solana/ledger-sign.mjs) | Solana | Node 18+ | `@ledgerhq/*` (see `solana/package.json`) | never (USB) | no, needs a device |

`pnpm build` puts ready-to-copy versions in `dist/offline/` (the Node script is bundled into a
single file with no imports).

### Which one?

- **Keypair file on an air-gapped machine:** `solana_sign.py` if the machine has Python,
  `solana-sign.mjs` if it has Node. Neither touches the network unless you ask.
- **Ledger:** `ledger-sign.mjs` on the machine the device is plugged into.
- **Anything else** (another hardware wallet, an HSM, a multisig service, your own code):
  get the bytes to sign with `solana-sign.mjs message envelope.json`, sign them however you
  like, and paste the 64-byte signature back. The extension attaches it to the transaction.

### Slow pipelines and expiry (Solana)

A Solana transaction expires about a minute after the dApp fetched its blockhash. If your
pipeline takes longer, either:

1. on an online machine, `solana-sign.mjs sign envelope.json --keypair … --refresh-blockhash`
   (new blockhash, then sign), and paste the result; the extension flags it as *rebuilt*; or
2. sign and broadcast yourself (`--broadcast`), then use **I broadcast it myself**, or paste
   the transaction id if the dApp asked the wallet to send.

A blockhash refresh is refused when someone else has already signed the transaction, because
it would invalidate their signature.

## Moving files across the air gap

Any channel works: a USB stick you trust, or QR codes for small payloads, e.g.
`qrencode -o env.png < envelope.json` on one side and `zbarimg --raw env.png > envelope.json`
on the other. Large transactions may need several QR codes.

## Formats

### Envelope (extension → you)

Download it from the sign window. Version 1, defined in [`src/core/types.ts`](../src/core/types.ts)
(`ExportEnvelope`). The fields a signer needs:

```jsonc
{
  "version": 1,
  "envelopeId": "…",              // echo it back so the extension can match the result
  "family": "solana",
  "chain": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",   // CAIP-2
  "method": "solana:signTransaction",                   // or signAndSendTransaction, signMessage
  "accountAddress": "…",          // the address that must sign
  "payload": { "encoding": "base64", "data": "…" },     // full serialized transaction, or message bytes
  "rebuild": { "allowed": true },  // false + reason "co-signed": sign exactly as given
  "expiry": { "kind": "solana-blockhash", "blockhash": "…" }
}
```

### Result (you → extension)

Paste any one of these into the sign window. JSON is recommended because it carries the
`envelopeId`.

| Paste | Meaning |
|---|---|
| `{"envelopeId": "…", "signedTransaction": "<base64>"}` | the signed transaction (may be rebuilt) |
| `{"envelopeId": "…", "signature": "<base58 or base64>"}` | a 64-byte signature over the original message |
| `{"envelopeId": "…", "txid": "…"}` | you broadcast it; the transaction id |
| a bare base58 signature, base64 transaction, or txid | same as above, detected automatically |

Before delivering, the extension checks that your address signed, that the signature is valid,
and whether the transaction was changed, and it tells you what it found.
