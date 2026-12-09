/**
 * Storage wrappers.
 *  - persisted (storage.local): accounts, connections, settings
 *  - session (storage.session): pending requests; survives popup close and worker restarts
 *
 * All read-modify-write goes through `mutate*`, serialised by a promise chain, because
 * concurrent messages in the service worker would otherwise race.
 */
import { ext, type StorageArea } from '../platform/browser';
import { STORAGE_KEYS } from '../core/constants';
import type { PersistedState, SessionState } from '../core/types';

const DEFAULT_PERSISTED: PersistedState = {
  version: 1,
  accounts: {},
  connections: {},
  settings: { impersonate: { metamask: false, phantom: false } },
};

const DEFAULT_SESSION: SessionState = { pendingSign: {}, pendingConnect: {} };

/** storage.session where available; otherwise local storage, cleared on browser startup. */
const sessionArea: StorageArea = ext.storage.session ?? ext.storage.local;
export const sessionIsFallback = !ext.storage.session;

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function read<T>(area: StorageArea, key: string, dflt: T): Promise<T> {
  const got = await area.get(key);
  const v = got[key] as T | undefined;
  return v ? { ...structuredClone(dflt), ...v } : structuredClone(dflt);
}

export const getPersisted = () => read(ext.storage.local, STORAGE_KEYS.persisted, DEFAULT_PERSISTED);
export const getSession = () => read(sessionArea, STORAGE_KEYS.session, DEFAULT_SESSION);

export function mutatePersisted<T>(fn: (s: PersistedState) => T): Promise<T> {
  return serial(async () => {
    const s = await getPersisted();
    const out = fn(s);
    await ext.storage.local.set({ [STORAGE_KEYS.persisted]: s });
    return out;
  });
}

export function mutateSession<T>(fn: (s: SessionState) => T): Promise<T> {
  return serial(async () => {
    const s = await getSession();
    const out = fn(s);
    await sessionArea.set({ [STORAGE_KEYS.session]: s });
    return out;
  });
}

export async function clearSessionFallback() {
  if (sessionIsFallback) await ext.storage.local.remove(STORAGE_KEYS.session);
}
