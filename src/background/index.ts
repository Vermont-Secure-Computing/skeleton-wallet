/**
 * Background service worker (Chrome, Edge, Safari) / event page (Firefox).
 *
 * Message router and request coordinator. Holds no keys and makes no network requests.
 * The dApp origin always comes from the browser-supplied sender, never from the page.
 */
import { ext, type MessageSender } from '../platform/browser';
import { ERROR, LOG_PREFIX } from '../core/constants';
import { familyOf } from '../core/chains';
import type {
  Account,
  BackgroundToPage,
  ConnectReply,
  ConnectSettlement,
  PageToBackground,
  PopupToBackground,
  Reply,
  Settlement,
  SignReply,
  WireMessage,
} from '../core/types';
import { errReply, okReply } from '../core/util';
import { clearSessionFallback, getPersisted, getSession, mutatePersisted, mutateSession, sameAddress, upsertAddress } from './state';
import { closeWindow, focusWindow, openRequestWindow } from './windows';

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

ext.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  const m = raw as WireMessage | undefined;
  if (!m || (m.channel !== 'page' && m.channel !== 'popup')) return; // pushes and strays
  route(m, sender).then(sendResponse, (err) => {
    console.error(LOG_PREFIX, err);
    sendResponse(errReply(ERROR.INTERNAL, String(err)));
  });
  return true; // async sendResponse (works in Chrome and Firefox)
});

async function route(m: WireMessage, sender: MessageSender): Promise<Reply<unknown>> {
  if (sender.id !== ext.runtime.id) return errReply(ERROR.UNAUTHORIZED);

  if (m.channel === 'page') {
    const origin = senderOrigin(sender);
    const tabId = sender.tab?.id;
    if (!origin || tabId === undefined || isExtensionPage(sender)) return errReply(ERROR.UNAUTHORIZED);
    if (sender.frameId !== undefined && sender.frameId !== 0) return errReply(ERROR.UNAUTHORIZED);
    return handlePage(m.msg as PageToBackground, origin, tabId);
  }
  if (m.channel === 'popup') {
    if (!isExtensionPage(sender)) return errReply(ERROR.UNAUTHORIZED);
    return handlePopup(m.msg as PopupToBackground);
  }
  return errReply(ERROR.INTERNAL, 'Unknown channel.');
}

function senderOrigin(sender: MessageSender): string | undefined {
  if (sender.origin && sender.origin !== 'null') return sender.origin;
  try {
    return sender.url ? new URL(sender.url).origin : undefined;
  } catch {
    return undefined;
  }
}

function isExtensionPage(sender: MessageSender): boolean {
  return !!sender.url && sender.url.startsWith(ext.runtime.getURL(''));
}

// ---------------------------------------------------------------------------
// Page requests (dApp side)
// ---------------------------------------------------------------------------

async function handlePage(msg: PageToBackground, origin: string, tabId: number): Promise<Reply<unknown>> {
  switch (msg.type) {
    case 'hello':
      await orphanTab(tabId);
      await mutateSession((ss) => {
        ss.tabs[String(tabId)] = origin; // remember which site this tab shows, for account switches
      });
      return okReply(null);

    case 'getConnection': {
      const s = await getPersisted();
      return okReply(s.connections[origin] ?? null);
    }

    case 'getSettings':
      return okReply((await getPersisted()).settings);

    case 'connect': {
      const { request, silent } = msg;
      const s = await getPersisted();
      const existing = s.connections[origin]?.accounts.find(
        (a) => a.family === request.family && (!request.chain || a.chain === request.chain),
      );
      if (existing) return okReply<ConnectReply>({ status: 'connected', account: existing });
      if (silent) return errReply(ERROR.UNAUTHORIZED);

      await mutateSession((ss) => {
        ss.pendingConnect[request.requestId] = { request: { ...request, dappOrigin: origin }, tabId };
      });
      const windowId = await openRequestWindow('connect', request.requestId);
      await mutateSession((ss) => {
        const p = ss.pendingConnect[request.requestId];
        if (p) p.windowId = windowId;
      });
      await updateBadge();
      return okReply<ConnectReply>({ status: 'pending' });
    }

    case 'disconnect':
      await mutatePersisted((s) => {
        delete s.connections[origin];
      });
      return okReply(null);

    case 'requestSignature': {
      const env = { ...msg.envelope, dappOrigin: origin };
      const s = await getPersisted();
      const conn = s.connections[origin];
      // Authorise by family + address: one address is valid on every network of its family
      // (e.g. a Solana key on mainnet and devnet). The network the dApp names is shown to the user.
      const authorised = conn?.accounts.some((a) => a.family === env.family && a.address === env.accountAddress);
      if (!authorised) return errReply(ERROR.UNAUTHORIZED, `${env.accountAddress} is not connected to ${origin}.`);
      if (familyOf(env.chain) !== env.family) return errReply(ERROR.CHAIN_DISCONNECTED);

      await mutateSession((ss) => {
        ss.pendingSign[env.envelopeId] = { envelope: env, tabId };
      });
      const windowId = await openRequestWindow('sign', env.envelopeId);
      await mutateSession((ss) => {
        const p = ss.pendingSign[env.envelopeId];
        if (p) p.windowId = windowId;
      });
      await updateBadge();
      return okReply<SignReply>({ status: 'pending' });
    }

    case 'cancel': {
      const windowIds = await mutateSession((ss) => {
        const ids: (number | undefined)[] = [];
        const c = ss.pendingConnect[msg.id];
        if (c && c.tabId === tabId) {
          ids.push(c.windowId);
          delete ss.pendingConnect[msg.id];
        }
        const sg = ss.pendingSign[msg.id];
        if (sg && sg.tabId === tabId) {
          ids.push(sg.windowId);
          delete ss.pendingSign[msg.id];
        }
        return ids;
      });
      await Promise.all(windowIds.map(closeWindow));
      await updateBadge();
      return okReply(null);
    }
  }
  return errReply(ERROR.UNSUPPORTED_METHOD);
}

// ---------------------------------------------------------------------------
// Popup requests (user side)
// ---------------------------------------------------------------------------

async function handlePopup(msg: PopupToBackground): Promise<Reply<unknown>> {
  switch (msg.type) {
    case 'listPending':
      return okReply(await getSession());

    case 'getPending': {
      const ss = await getSession();
      return okReply(ss.pendingSign[msg.id] ?? ss.pendingConnect[msg.id] ?? null);
    }

    case 'getState':
      return okReply(await getPersisted());

    case 'settleConnect':
      await settleConnect(msg.requestId, msg.settlement);
      return okReply(null);

    case 'settleSign': {
      const p = (await getSession()).pendingSign[msg.envelopeId];
      if (!p) return errReply(ERROR.INTERNAL, 'Request no longer pending.');
      if (p.orphaned) return errReply(ERROR.DISCONNECTED, 'The dApp tab is gone; nothing to deliver to.');
      await mutateSession((ss) => {
        delete ss.pendingSign[msg.envelopeId];
      });
      await push(p.tabId, { type: 'signSettled', envelopeId: msg.envelopeId, settlement: msg.settlement });
      await updateBadge();
      return okReply(null);
    }

    case 'dismissSign': {
      const p = await mutateSession((ss) => {
        const x = ss.pendingSign[msg.envelopeId];
        delete ss.pendingSign[msg.envelopeId];
        return x;
      });
      if (p && !p.orphaned) {
        await push(p.tabId, {
          type: 'signSettled',
          envelopeId: msg.envelopeId,
          settlement: { ok: false, reason: 'user-rejected' },
        });
      }
      await updateBadge();
      return okReply(null);
    }

    case 'openRequest': {
      const ss = await getSession();
      const sign = ss.pendingSign[msg.id];
      const conn = ss.pendingConnect[msg.id];
      const p = sign ?? conn;
      if (!p) return errReply(ERROR.INTERNAL, 'Request no longer pending.');
      if (p.windowId !== undefined && (await focusWindow(p.windowId))) return okReply(null);
      const windowId = await openRequestWindow(sign ? 'sign' : 'connect', msg.id);
      await mutateSession((s2) => {
        const q = s2.pendingSign[msg.id] ?? s2.pendingConnect[msg.id];
        if (q) q.windowId = windowId;
      });
      return okReply(null);
    }

    case 'updateSettings':
      return okReply(
        await mutatePersisted((s) => {
          s.settings = { ...s.settings, ...msg.settings };
          return s.settings;
        }),
      );

    case 'saveAccount':
      await mutatePersisted((s) => {
        upsertAddress(s, msg.account);
      });
      return okReply(null);

    case 'forgetAccount':
      // Removes it from the address book only; sites currently connected with it stay connected.
      await mutatePersisted((s) => {
        s.addresses = s.addresses.filter((a) => !sameAddress(a, msg));
      });
      return okReply(null);

    case 'switchAccount': {
      const accounts = await mutatePersisted((s) => {
        const conn = s.connections[msg.origin];
        if (!conn) return null;
        upsertAddress(s, msg.account);
        conn.accounts = [...conn.accounts.filter((a) => a.family !== msg.account.family), msg.account];
        return conn.accounts;
      });
      if (!accounts) return errReply(ERROR.UNAUTHORIZED, `${msg.origin} is not connected.`);
      await pushToOrigin(msg.origin, { type: 'accountsChanged', accounts });
      return okReply(null);
    }

    case 'forgetConnection':
      await mutatePersisted((s) => {
        delete s.connections[msg.origin];
      });
      await pushToOrigin(msg.origin, { type: 'disconnected' });
      return okReply(null);
  }
  return errReply(ERROR.UNSUPPORTED_METHOD);
}

async function settleConnect(requestId: string, settlement: ConnectSettlement) {
  const p = await mutateSession((ss) => {
    const x = ss.pendingConnect[requestId];
    delete ss.pendingConnect[requestId];
    return x;
  });
  if (!p) return;
  let accounts: Account[] = [];
  if (settlement.ok) {
    const acct = settlement.account;
    accounts = await mutatePersisted((s) => {
      upsertAddress(s, acct);
      const origin = p.request.dappOrigin;
      const conn = s.connections[origin] ?? { origin, accounts: [], connectedAt: Date.now() };
      // One account per family per origin: replace any previous one.
      conn.accounts = [...conn.accounts.filter((a) => a.family !== acct.family), acct];
      s.connections[origin] = conn;
      return conn.accounts;
    });
  }
  await push(p.tabId, { type: 'connectSettled', requestId, settlement });
  if (settlement.ok) await push(p.tabId, { type: 'accountsChanged', accounts });
  await updateBadge();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

async function push(tabId: number, msg: BackgroundToPage) {
  const wire: WireMessage = { channel: 'push', msg };
  try {
    await ext.tabs.sendMessage(tabId, wire, { frameId: 0 });
  } catch {
    /* tab gone; handled by orphanTab */
  }
}

/** The tab closed or loaded a new page: its promises are gone. */
async function orphanTab(tabId: number) {
  const closeIds = await mutateSession((ss) => {
    const ids: (number | undefined)[] = [];
    for (const [id, c] of Object.entries(ss.pendingConnect)) {
      if (c.tabId === tabId) {
        ids.push(c.windowId);
        delete ss.pendingConnect[id];
      }
    }
    // Sign requests stay visible (the user may still need the payload) but cannot be delivered.
    for (const sg of Object.values(ss.pendingSign)) if (sg.tabId === tabId) sg.orphaned = true;
    return ids;
  });
  await Promise.all(closeIds.map(closeWindow));
  await updateBadge();
}

/** Push to every open tab currently showing `origin`. */
async function pushToOrigin(origin: string, msg: BackgroundToPage) {
  const { tabs } = await getSession();
  await Promise.all(Object.entries(tabs).filter(([, o]) => o === origin).map(([id]) => push(Number(id), msg)));
}

ext.tabs.onRemoved.addListener((tabId) => {
  void orphanTab(tabId);
  void mutateSession((ss) => {
    delete ss.tabs[String(tabId)];
  });
});

ext.windows.onRemoved.addListener(async (windowId) => {
  const ss = await getSession();
  // Closing a connect window = reject. Closing a sign window keeps the request (reopen from the toolbar).
  for (const [id, c] of Object.entries(ss.pendingConnect)) {
    if (c.windowId === windowId) await settleConnect(id, { ok: false, reason: 'user-rejected' });
  }
  await mutateSession((s2) => {
    for (const sg of Object.values(s2.pendingSign)) if (sg.windowId === windowId) sg.windowId = undefined;
  });
});

async function updateBadge() {
  if (!ext.action) return;
  const ss = await getSession();
  const n =
    Object.values(ss.pendingSign).filter((p) => !p.orphaned).length + Object.keys(ss.pendingConnect).length;
  try {
    await ext.action.setBadgeBackgroundColor({ color: '#b45309' });
    await ext.action.setBadgeText({ text: n ? String(n) : '' });
  } catch {
    /* not supported */
  }
}

ext.runtime.onStartup.addListener(() => void clearSessionFallback().then(updateBadge));
ext.runtime.onInstalled.addListener(() => void updateBadge());
