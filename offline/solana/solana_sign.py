#!/usr/bin/env python3
"""
skeleton-wallet example offline signer for Solana, in Python.

EXAMPLE CODE, PROVIDED AS IS, WITHOUT WARRANTY. Read it before trusting it with a key.
See offline/README.md.

Needs Python 3.8+ and the `cryptography` package (pip install cryptography).
Never touches the network: suitable for an air-gapped machine. For a fresh blockhash
or broadcasting, use solana-sign.mjs on an online machine.

  python3 solana_sign.py inspect envelope.json
  python3 solana_sign.py message envelope.json [--out message.bin]
  python3 solana_sign.py sign    envelope.json --keypair <file|-> [--blockhash <base58>] [--out result.json]

--keypair takes a file holding a solana-keygen JSON array (64 numbers) or a base58 secret key as
Phantom/Solflare export it. "--keypair -" reads the key from stdin (hidden on a terminal).

--blockhash swaps in a blockhash you fetched on an online machine (solana-sign.mjs blockhash, or
copied from a block explorer), then signs. Broadcast within about a minute of fetching it.
Paste the output JSON back into the skeleton-wallet sign window, or broadcast it from an online
machine with solana-sign.mjs broadcast result.json.
"""
import argparse
import base64
import getpass
import json
import sys

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58encode(b: bytes) -> str:
    n = int.from_bytes(b, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = B58[r] + out
    pad = len(b) - len(b.lstrip(b"\0"))
    return "1" * pad + out


def b58decode(s: str) -> bytes:
    n = 0
    for c in s:
        n = n * 58 + B58.index(c)
    body = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    pad = len(s) - len(s.lstrip("1"))
    return b"\0" * pad + body


def shortvec(b: bytes, o: int):
    v = 0
    for i in range(3):
        byte = b[o]
        o += 1
        v |= (byte & 0x7F) << (7 * i)
        if not byte & 0x80:
            return v, o
    raise ValueError("invalid shortvec")


def parse_tx(tx: bytes):
    """Returns (signature offset, number of signatures, message bytes, signer pubkeys, blockhash, blockhash offset in tx)."""
    nsigs, o = shortvec(tx, 0)
    sig_off = o
    msg_off = o + 64 * nsigs
    msg = tx[msg_off:]
    m = 1 if msg[0] & 0x80 else 0
    if m and msg[0] & 0x7F != 0:
        raise ValueError("unsupported transaction version")
    nreq = msg[m]
    nkeys, k = shortvec(msg, m + 3)
    keys = [msg[k + 32 * i: k + 32 * (i + 1)] for i in range(nkeys)]
    bh_off = k + 32 * nkeys
    blockhash = msg[bh_off: bh_off + 32]
    if nreq != nsigs:
        raise ValueError("signature count does not match header")
    return sig_off, nsigs, msg, keys[:nreq], blockhash, msg_off + bh_off


def first_ix_is_advance_nonce(msg: bytes) -> bool:
    """True if the first instruction is SystemProgram.AdvanceNonceAccount (durable nonce)."""
    m = 1 if msg[0] & 0x80 else 0
    nkeys, k = shortvec(msg, m + 3)
    keys = [msg[k + 32 * i: k + 32 * (i + 1)] for i in range(nkeys)]
    o = k + 32 * nkeys + 32
    nix, o = shortvec(msg, o)
    if nix == 0:
        return False
    prog = msg[o]
    nacc, o = shortvec(msg, o + 1)
    o += nacc
    dlen, o = shortvec(msg, o)
    data = msg[o: o + dlen]
    return keys[prog] == bytes(32) and len(data) >= 4 and int.from_bytes(data[:4], "little") == 4


def die(msg: str):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(1)


def load_envelope(path: str) -> dict:
    with open(path) as f:
        env = json.load(f)
    if env.get("version") != 1 or env.get("family") != "solana":
        die("not a skeleton-wallet Solana envelope (v1)")
    return env


def load_keypair(source: str, expected: str) -> Ed25519PrivateKey:
    """solana-keygen JSON array or base58 secret key, from a file or ("-") stdin."""
    if source == "-":
        text = getpass.getpass("Paste secret key (input hidden): ") if sys.stdin.isatty() else sys.stdin.read()
    else:
        with open(source) as f:
            text = f.read()
    text = text.strip()
    if text.startswith("["):
        raw = bytes(json.loads(text))
    elif text and all(c in B58 for c in text):
        raw = b58decode(text)
    else:
        die("secret key must be a solana-keygen JSON array or a base58 string")
    if len(raw) not in (32, 64):
        die(f"secret key must be 64 bytes (or a 32-byte seed), got {len(raw)}")
    key = Ed25519PrivateKey.from_private_bytes(raw[:32])
    pub = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    if len(raw) == 64 and raw[32:] != pub:
        die("secret key is corrupt: its public half does not match its seed")
    if b58encode(pub) != expected:
        die(f"key is for {b58encode(pub)}, but the request is for {expected}")
    return key


def output(obj: dict, out):
    text = json.dumps(obj, indent=2)
    if out:
        with open(out, "w") as f:
            f.write(text + "\n")
        print(f"wrote {out}", file=sys.stderr)
    else:
        print(text)


def main():
    ap = argparse.ArgumentParser(description="skeleton-wallet example offline Solana signer")
    ap.add_argument("command", choices=["inspect", "message", "sign"])
    ap.add_argument("envelope")
    ap.add_argument("--keypair", help="key file, or - to paste it")
    ap.add_argument("--blockhash", help="replace the blockhash before signing (base58)")
    ap.add_argument("--out")
    a = ap.parse_args()

    env = load_envelope(a.envelope)
    payload = base64.b64decode(env["payload"]["data"])
    is_message = env["method"] in ("solana:signMessage", "solana:signIn")

    if a.command == "inspect":
        print(f"request   {env['envelopeId']}  {env['method']}")
        print(f"dApp      {env.get('dappOrigin', '?')}")
        print(f"account   {env['accountAddress']}")
        if is_message:
            print(f"message   {env.get('summary') or f'(binary, {len(payload)} bytes)'}")
            return
        _, _, msg, signers, blockhash, _ = parse_tx(payload)
        print(f"summary   {env.get('summary', '')}")
        print(f"blockhash {b58encode(blockhash)}{' (durable nonce: does not expire)' if first_ix_is_advance_nonce(msg) else ''}")
        for i, s in enumerate(signers):
            print(f"signer {i}  {b58encode(s)}")
        return

    if a.command == "message":
        data = payload if is_message else parse_tx(payload)[2]
        if a.out:
            with open(a.out, "wb") as f:
                f.write(data)
            print(f"wrote {len(data)} bytes to {a.out}", file=sys.stderr)
        else:
            print(base64.b64encode(data).decode())
        return

    # sign
    if not a.keypair:
        die("--keypair <file|-> required")
    base = {"envelopeId": env["envelopeId"], "chain": env.get("chain")}

    if is_message:
        key = load_keypair(a.keypair, env["accountAddress"])
        return output({**base, "signature": b58encode(key.sign(payload))}, a.out)

    tx = bytearray(payload)
    rebuilt = False
    if a.blockhash:
        if not env["rebuild"]["allowed"]:
            die(f"cannot change the blockhash: {env['rebuild'].get('reason')} (other signatures would become invalid)")
        sig_off, nsigs, msg, _, _, bh_off = parse_tx(bytes(tx))
        if first_ix_is_advance_nonce(msg):
            die("transaction uses a durable nonce: it does not expire, so no new blockhash is needed")
        try:
            hb = b58decode(a.blockhash)
        except ValueError:
            die("--blockhash is not valid base58")
        if len(hb) != 32:
            die(f"--blockhash must decode to 32 bytes, got {len(hb)}")
        tx[bh_off: bh_off + 32] = hb
        tx[sig_off: sig_off + 64 * nsigs] = bytes(64 * nsigs)  # old signatures cover the old blockhash
        rebuilt = True
        print("using the given blockhash: broadcast within about a minute of when it was fetched", file=sys.stderr)

    key = load_keypair(a.keypair, env["accountAddress"])
    sig_off, _, msg, signers, _, _ = parse_tx(bytes(tx))
    me = b58decode(env["accountAddress"])
    try:
        idx = [bytes(s) for s in signers].index(me)
    except ValueError:
        die("account is not a signer of this transaction")
    sig = key.sign(bytes(msg))
    tx[sig_off + 64 * idx: sig_off + 64 * (idx + 1)] = sig
    output(
        {
            **base,
            "signedTransaction": base64.b64encode(bytes(tx)).decode(),
            "signature": b58encode(sig),
            "rebuilt": rebuilt,
        },
        a.out,
    )


if __name__ == "__main__":
    main()
