/**
 * MAIN-world side of the bridge. Runs at document_start, before page scripts,
 * so it captures the native functions it needs before a page can replace them.
 */
import { ERROR, EVENTS } from '../../core/constants';
import type { BackgroundToPage, PageToBackground, Reply } from '../../core/types';
import { randomId } from '../../core/util';

const _dispatch = window.dispatchEvent.bind(window);
const _addListener = window.addEventListener.bind(window);
const _CustomEvent = CustomEvent;
const _parse = JSON.parse;
const _stringify = JSON.stringify;
const _setTimeout = setTimeout;
const _clearTimeout = clearTimeout;

const REPLY_TIMEOUT_MS = 15_000; // background replies fast; user interaction is async via push

type Waiter = (r: Reply<unknown>) => void;
const waiters = new Map<string, Waiter>();
const pushListeners = new Set<(m: BackgroundToPage) => void>();

_addListener(EVENTS.reply, (e) => {
  const detail = (e as CustomEvent).detail;
  if (typeof detail !== 'string') return;
  let parsed: { id: string; reply: Reply<unknown> };
  try {
    parsed = _parse(detail);
  } catch {
    return;
  }
  const w = waiters.get(parsed.id);
  if (w) {
    waiters.delete(parsed.id);
    w(parsed.reply);
  }
});

_addListener(EVENTS.push, (e) => {
  const detail = (e as CustomEvent).detail;
  if (typeof detail !== 'string') return;
  let msg: BackgroundToPage;
  try {
    msg = _parse(detail);
  } catch {
    return;
  }
  for (const l of pushListeners) {
    try {
      l(msg);
    } catch (err) {
      console.error(err);
    }
  }
});

export function request<T>(msg: PageToBackground): Promise<Reply<T>> {
  const id = randomId();
  return new Promise((resolve) => {
    const timer = _setTimeout(() => {
      waiters.delete(id);
      resolve({ ok: false, error: { ...ERROR.DISCONNECTED, message: 'skeleton-wallet did not respond.' } });
    }, REPLY_TIMEOUT_MS);
    waiters.set(id, (r) => {
      _clearTimeout(timer);
      resolve(r as Reply<T>);
    });
    _dispatch(new _CustomEvent(EVENTS.request, { detail: _stringify({ id, msg }) }));
  });
}

export function onPush(listener: (m: BackgroundToPage) => void): () => void {
  pushListeners.add(listener);
  return () => pushListeners.delete(listener);
}
