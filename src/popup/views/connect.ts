import { FAMILIES, isValidAddress } from '../../core/chains';
import type { Account, ChainRef, PendingConnect, PersistedState } from '../../core/types';
import { call, closeSelf } from '../api';
import { h, mount } from '../dom';

export async function renderConnect(requestId: string) {
  const [pending, state] = await Promise.all([
    call<PendingConnect | null>({ type: 'getPending', id: requestId }),
    call<PersistedState>({ type: 'getState' }),
  ]);
  if (!pending || !('request' in pending)) {
    mount(h('h1', {}, 'Connect'), h('p', { class: 'muted' }, 'This request is no longer pending.'), closeBtn());
    return;
  }
  const req = pending.request;
  const fam = FAMILIES[req.family];
  const initialChain: ChainRef = req.chain ?? fam.chains.find((c) => state.accounts[c.ref])?.ref ?? fam.chains[0]!.ref;

  const chainSel = h(
    'select',
    { onchange: () => fillFromSaved() },
    fam.chains.map((c) =>
      h('option', { value: c.ref, selected: c.ref === initialChain }, c.testnet ? `${c.name} (testnet)` : c.name),
    ),
  );
  const addr = h('input', { class: 'mono', placeholder: fam.addressHint, spellcheck: 'false', autocomplete: 'off', oninput: () => validate() });
  const label = h('input', { placeholder: 'optional, e.g. "Ledger cold #1"', autocomplete: 'off' });
  const msg = h('div');
  const approve = h('button', { class: 'primary', onclick: () => void doApprove() }, 'Connect');

  function fillFromSaved() {
    const saved = state.accounts[chainSel.value as ChainRef];
    addr.value = saved?.address ?? '';
    label.value = saved?.label ?? '';
    validate();
  }

  function validate(): boolean {
    const v = addr.value.trim();
    const valid = v.length > 0 && isValidAddress(req.family, v);
    approve.disabled = !valid;
    msg.replaceChildren(
      v && !valid ? h('div', { class: 'note err' }, `Doesn't look like a ${fam.label} address (${fam.addressHint}).`) : '',
    );
    return valid;
  }

  async function doApprove() {
    if (!validate()) return;
    const account: Account = {
      family: req.family,
      chain: chainSel.value as ChainRef,
      address: addr.value.trim(),
      label: label.value.trim() || undefined,
    };
    await call({ type: 'settleConnect', requestId, settlement: { ok: true, account } });
    closeSelf();
  }

  async function doReject() {
    await call({ type: 'settleConnect', requestId, settlement: { ok: false, reason: 'user-rejected' } });
    closeSelf();
  }

  mount(
    h('h1', {}, 'Connection request'),
    h('p', {}, h('strong', {}, req.dappTitle || req.dappOrigin), ` wants to connect a ${fam.label} account.`),
    h('dl', { class: 'kv' }, h('dt', {}, 'Origin'), h('dd', { class: 'mono' }, req.dappOrigin), h('dt', {}, 'Interface'), h('dd', {}, req.via)),
    h('label', {}, 'Network', chainSel),
    h('label', {}, 'Public address', addr),
    h('label', {}, 'Label', label),
    msg,
    h('p', { class: 'muted' }, 'Only the public address is shared. skeleton-wallet holds no keys and never signs.'),
    h('div', { class: 'row end' }, h('button', { onclick: () => void doReject() }, 'Reject'), approve),
  );
  fillFromSaved();
  addr.focus();
}

const closeBtn = () => h('div', { class: 'row end' }, h('button', { onclick: () => closeSelf() }, 'Close'));
