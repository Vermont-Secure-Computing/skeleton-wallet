import { FAMILIES, chainInfo, isValidAddress } from '../../core/chains';
import type { Account, ChainFamily, PersistedState, SessionState } from '../../core/types';
import { truncate } from '../../core/util';
import { call } from '../api';
import { h, mount } from '../dom';

const describe = (a: Account) => `${a.label || 'Unlabelled'} · ${truncate(a.address, 6)}`;

/** Toolbar popup: pending requests, connected sites (with account switcher), address book, settings. */
export async function renderHome() {
  const [state, session] = await Promise.all([
    call<PersistedState>({ type: 'getState' }),
    call<SessionState>({ type: 'listPending' }),
  ]);

  const pendingItems = [
    ...Object.entries(session.pendingConnect).map(([id, p]) =>
      card(`Connect · ${FAMILIES[p.request.family].label}`, p.request.dappOrigin, false, id),
    ),
    ...Object.entries(session.pendingSign).map(([id, p]) => card(`${p.envelope.method}`, p.envelope.dappOrigin, !!p.orphaned, id)),
  ];

  const connections = Object.values(state.connections);
  const byFamily = (f: ChainFamily) => state.addresses.filter((a) => a.family === f);

  // --- connected sites, each with an account switcher --------------------------
  const siteRows = connections.map((c) =>
    h('div', { class: 'site' },
      h('div', { class: 'row spread' },
        h('div', { class: 'mono' }, c.origin),
        h('button', { onclick: async () => { await call({ type: 'forgetConnection', origin: c.origin }); void renderHome(); } }, 'Disconnect'),
      ),
      c.accounts.map((acct) => {
        const options = byFamily(acct.family);
        if (!options.some((a) => a.address === acct.address)) options.unshift(acct);
        const sel: HTMLSelectElement = h('select', {
          'aria-label': `${FAMILIES[acct.family].label} account for ${c.origin}`,
          onchange: async () => {
            const next = options[Number(sel.value)]!;
            await call({ type: 'switchAccount', origin: c.origin, account: { ...next, chain: acct.chain } });
            void renderHome();
          },
        }, options.map((a, i) => h('option', { value: String(i), selected: a.address === acct.address }, describe(a))));
        return h('label', { class: 'row switch' }, h('span', { class: 'muted' }, FAMILIES[acct.family].label), sel);
      }),
    ),
  );

  // --- address book ----------------------------------------------------------------
  const enabled = Object.values(FAMILIES).filter((f) => f.enabled);
  const famSel = h('select', { 'aria-label': 'Chain' }, enabled.map((f) => h('option', { value: f.family }, f.label)));
  const newAddr = h('input', { class: 'mono', placeholder: 'Public address', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Public address' });
  const newLabel = h('input', { placeholder: 'Label, e.g. "treasury" or "watch: friend"', autocomplete: 'off', 'aria-label': 'Label' });
  const addMsg = h('div');
  const addBtn = h('button', {
    class: 'primary',
    onclick: async () => {
      const family = famSel.value as ChainFamily;
      const address = newAddr.value.trim();
      if (!isValidAddress(family, address)) {
        addMsg.replaceChildren(h('div', { class: 'note err' }, `Doesn't look like a ${FAMILIES[family].label} address (${FAMILIES[family].addressHint}).`));
        return;
      }
      await call({ type: 'saveAccount', account: { family, chain: FAMILIES[family].chains[0]!.ref, address, label: newLabel.value.trim() || undefined } });
      void renderHome();
    },
  }, 'Add address');

  const bookRows = state.addresses.map((a) =>
    h('div', { class: 'row spread' },
      h('div', {},
        h('div', {}, `${a.label || 'Unlabelled'} · ${FAMILIES[a.family].label}${chainInfo(a.chain)?.testnet ? ` (${chainInfo(a.chain)!.name})` : ''}`),
        h('div', { class: 'mono muted' }, truncate(a.address, 10)),
      ),
      h('button', { onclick: async () => { await call({ type: 'forgetAccount', family: a.family, address: a.address }); void renderHome(); } }, 'Forget'),
    ),
  );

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
    h('div', { class: 'row spread' },
      h('div', { class: 'row' }, h('img', { src: '../icons/icon-32.png', width: 24, height: 24, alt: '' }), h('h1', {}, 'Skeleton Wallet')),
      h('span', { class: 'badge' }, 'no keys · no network'),
    ),

    h('h2', {}, 'Pending requests'),
    pendingItems.length ? pendingItems : h('p', { class: 'muted' }, 'None.'),

    h('h2', {}, 'Connected sites'),
    siteRows.length ? siteRows : h('p', { class: 'muted' }, 'None.'),

    h('h2', {}, 'Addresses'),
    bookRows.length ? bookRows : h('p', { class: 'muted' }, 'No addresses yet. Add one here, or when a site asks to connect.'),
    h('details', { open: state.addresses.length === 0 },
      h('summary', {}, 'Add an address'),
      h('div', { class: 'stack' },
        famSel, newAddr, newLabel, addMsg,
        h('p', { class: 'muted' }, 'Any public address works, including someone else\'s to browse a site as that wallet. Signing only works for addresses whose key you hold.'),
        h('div', { class: 'row end' }, addBtn),
      ),
    ),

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
