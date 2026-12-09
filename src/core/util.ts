import type { Reply } from './types';

/** Random id for envelopes and requests. Uses the platform RNG; not key material. */
export function randomId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export const okReply = <T>(value: T): Reply<T> => ({ ok: true, value });

export const errReply = (e: { code: number; message: string }, detail?: string): Reply<never> => ({
  ok: false,
  error: { code: e.code, message: detail ? `${e.message} ${detail}` : e.message },
});

export function truncate(s: string, keep = 6): string {
  return s.length <= keep * 2 + 1 ? s : `${s.slice(0, keep)}…${s.slice(-keep)}`;
}
