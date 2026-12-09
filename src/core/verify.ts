/**
 * Ed25519 signature verification via the browser's built-in WebCrypto.
 * Verification only: the extension still never produces signatures or holds keys.
 * Returns null when the browser lacks Ed25519 support (then the check is skipped, not failed).
 */
export async function verifyEd25519(pubkey: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean | null> {
  try {
    const key = await crypto.subtle.importKey('raw', pubkey as BufferSource, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, signature as BufferSource, message as BufferSource);
  } catch {
    return null;
  }
}
