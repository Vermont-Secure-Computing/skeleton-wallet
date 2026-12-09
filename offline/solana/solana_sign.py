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
  python3 solana_sign.py sign    envelope.json --keypair key.json [--out result.json]

--keypair takes a solana-keygen JSON file (64-number array: 32-byte seed + 32-byte public key).
Paste the output JSON back into the skeleton-wallet sign window.
"""
import argparse
import base64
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
    """Returns (signature offset, number of signatures, message bytes, signer pubkeys, blockhash)."""
    nsigs, o = shortvec(tx, 0)
    sig_off = o
    msg = tx[o + 64 * nsigs:]
    m = 1 if msg[0] & 0x80 else 0
    if m and msg[0] & 0x7F != 0:
        raise ValueError("unsupported transaction version")
    nreq = msg[m]
    nkeys, k = shortvec(msg, m + 3)
    keys = [msg[k + 32 * i: k + 32 * (i + 1)] for i in range(nkeys)]
    blockhash = msg[k + 32 * nkeys: k + 32 * nkeys + 32]
    if nreq != nsigs:
        raise ValueError("signature count does not match header")
    return sig_off, nsigs, msg, keys[:nreq], blockhash


def die(msg: str):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(1)


def load_envelope(path: str) -> dict:
    with open(path) as f:
        env = json.load(f)
    if env.get("version") != 1 or env.get("family") != "solana":
        die("not a skeleton-wallet Solana envelope (v1)")
    return env


def load_keypair(path: str, expected: str) -> Ed25519PrivateKey:
    with open(path) as f:
        arr = json.load(f)
    if not isinstance(arr, list) or len(arr) != 64:
        die("keypair must be a 64-number JSON array (solana-keygen format)")
    key = Ed25519PrivateKey.from_private_bytes(bytes(arr[:32]))
    pub = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    if b58encode(pub) != expected:
        die(f"keypair is {b58encode(pub)}, but the request is for {expected}")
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
    ap.add_argument("--keypair")
    ap.add_argument("--out")
    a = ap.parse_args()

    env = load_envelope(a.envelope)
    payload = base64.b64decode(env["payload"]["data"])
    is_message = env["method"] == "solana:signMessage"

    if a.command == "inspect":
        print(f"request   {env['envelopeId']}  {env['method']}")
        print(f"dApp      {env['dappOrigin']}")
        print(f"account   {env['accountAddress']}")
        if is_message:
            print(f"message   {env.get('summary') or f'(binary, {len(payload)} bytes)'}")
            return
        _, _, _, signers, blockhash = parse_tx(payload)
        print(f"summary   {env.get('summary', '')}")
        print(f"blockhash {b58encode(blockhash)}")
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
        die("--keypair required")
    key = load_keypair(a.keypair, env["accountAddress"])

    if is_message:
        return output({"envelopeId": env["envelopeId"], "signature": b58encode(key.sign(payload))}, a.out)

    sig_off, _, msg, signers, _ = parse_tx(payload)
    me = b58decode(env["accountAddress"])
    try:
        idx = [bytes(s) for s in signers].index(me)
    except ValueError:
        die("account is not a signer of this transaction")
    sig = key.sign(bytes(msg))
    tx = bytearray(payload)
    tx[sig_off + 64 * idx: sig_off + 64 * (idx + 1)] = sig
    output(
        {
            "envelopeId": env["envelopeId"],
            "signedTransaction": base64.b64encode(bytes(tx)).decode(),
            "signature": b58encode(sig),
        },
        a.out,
    )


if __name__ == "__main__":
    main()
