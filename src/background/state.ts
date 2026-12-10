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
import type { Account, PersistedState, SessionState } from '../core/types';

const DEFAULT_PERSISTED: PersistedState = {
  version: 2,
  addresses: [],
  connections: {},
  settings: { impersonate: { metamask: false, phantom: false } },
};

const DEFAULT_SESSION: SessionState = { pendingSign: {}, pendingConnect: {}, tabs: {} };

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

export const getPersisted = async (): Promise<PersistedState> => migrate(await read(ext.storage.local, STORAGE_KEYS.persisted, DEFAULT_PERSISTED));

/** v1 kept one address per chain in `accounts`; v2 keeps a list in `addresses`. */
function migrate(s: PersistedState & { accounts?: Record<string, Account | undefined> }): PersistedState {
  if (s.accounts) {
    const old = Object.values(s.accounts).filter((a): a is Account => !!a);
    for (const a of old) if (!s.addresses.some((b) => sameAddress(a, b))) s.addresses.push(a);
    delete s.accounts;
  }
  s.version = 2;
  return s;
}

export const sameAddress = (a: Pick<Account, 'family' | 'address'>, b: Pick<Account, 'family' | 'address'>) =>
  a.family === b.family && a.address === b.address;

/** Insert or update an address-book entry and move it to the front (most recently used). */
export function upsertAddress(s: PersistedState, acct: Account) {
  const prev = s.addresses.find((a) => sameAddress(a, acct));
  const merged: Account = { ...prev, ...acct, label: acct.label ?? prev?.label };
  s.addresses = [merged, ...s.addresses.filter((a) => !sameAddress(a, acct))];
  return merged;
}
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
