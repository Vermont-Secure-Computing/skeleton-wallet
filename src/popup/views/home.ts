import { FAMILIES, chainInfo, familyOf } from '../../core/chains';
import type { ChainRef, PersistedState, SessionState } from '../../core/types';
import { truncate } from '../../core/util';
import { call } from '../api';
import { h, mount } from '../dom';

/** Toolbar popup: pending requests, saved addresses, connected sites, settings. */
export async function renderHome() {
  const [state, session] = await Promise.all([
    call<PersistedState>({ type: 'getState' }),
    call<SessionState>({ type: 'listPending' }),
  ]);

  const pendingItems = [
    ...Object.entries(session.pendingConnect).map(([id, p]) =>
      card(`Connect · ${FAMILIES[p.request.family].label}`, p.request.dappOrigin, false, id),
    ),
    ...Object.entries(session.pendingSign).map(([id, p]) =>
      card(`${p.envelope.method}`, p.envelope.dappOrigin, !!p.orphaned, id),
    ),
  ];

  const accounts = Object.values(state.accounts).filter((a) => !!a);
  const connections = Object.values(state.connections);

  const toggle = (key: 'metamask' | 'phantom', text: string) =>
    h('label', { class: 'row' },
      h('input', {
        type: 'checkbox',
        checked: state.settings.impersonate[key],
        onchange: async (e: Event) => {
          const impersonate = { ...state.settings.impersonate, [key]: (e.target as HTMLInputElement).checked };
          state.settings = await call({ type: 'updateSettings', settings: { impersonate } });
        },
      }),
      text,
    );

  mount(
    h('div', { class: 'row spread' }, h('div', { class: 'row' }, h('img', { src: '../icons/icon-32.png', width: 24, height: 24, alt: '' }), h('h1', {}, 'Skeleton Wallet')), h('span', { class: 'badge' }, 'no keys · no network')),

    h('h2', {}, 'Pending requests'),
    pendingItems.length ? pendingItems : h('p', { class: 'muted' }, 'None.'),

    h('h2', {}, 'Saved addresses'),
    accounts.length
      ? accounts.map((a) => {
          const fam = familyOf(a.chain);
          return h('div', { class: 'row spread' },
            h('div', {}, h('div', {}, `${fam ? FAMILIES[fam].label : a.chain} · ${chainInfo(a.chain)?.name ?? a.chain}${a.label ? ` · ${a.label}` : ''}`), h('div', { class: 'mono muted' }, truncate(a.address, 10))),
            h('button', { onclick: async () => { await call({ type: 'forgetAccount', chain: a.chain as ChainRef }); void renderHome(); } }, 'Forget'),
          );
        })
      : h('p', { class: 'muted' }, 'Addresses are entered when a dApp asks to connect.'),

    h('h2', {}, 'Connected sites'),
    connections.length
      ? connections.map((c) =>
          h('div', { class: 'row spread' },
            h('div', {}, h('div', { class: 'mono' }, c.origin), h('div', { class: 'muted' }, c.accounts.map((a) => FAMILIES[a.family].label).join(', '))),
            h('button', { onclick: async () => { await call({ type: 'forgetConnection', origin: c.origin }); void renderHome(); } }, 'Disconnect'),
          ),
        )
      : h('p', { class: 'muted' }, 'None.'),

    h('h2', {}, 'Compatibility'),
    h('p', { class: 'muted' }, 'Some dApps only list wallets they recognise. These flags make skeleton-wallet show up there. Takes effect on page reload.'),
    toggle('metamask', 'Present as MetaMask (EVM)'),
    toggle('phantom', 'Present as Phantom (Solana)'),
  );
}

function card(title: string, origin: string, orphaned: boolean, id: string) {
  return h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('strong', {}, title), orphaned ? h('span', { class: 'badge' }, 'tab closed') : ''),
    h('div', { class: 'mono muted' }, origin),
    h('div', { class: 'row end' }, h('button', { class: 'primary', onclick: () => void call({ type: 'openRequest', id }).then(() => window.close()) }, 'Open')),
  );
}
