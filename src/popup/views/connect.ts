import { FAMILIES, isValidAddress } from '../../core/chains';
import type { Account, ChainRef, PendingConnect, PersistedState } from '../../core/types';
import { truncate } from '../../core/util';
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
  const saved = state.addresses.filter((a) => a.family === req.family); // most recently used first
  const initialChain: ChainRef = req.chain ?? saved[0]?.chain ?? fam.chains[0]!.ref;

  const chainSel = h(
    'select',
    {},
    fam.chains.map((c) =>
      h('option', { value: c.ref, selected: c.ref === initialChain }, c.testnet ? `${c.name} (testnet)` : c.name),
    ),
  );

  // --- choice: a saved address, or another one --------------------------------
  const group = `pick-${requestId}`;
  const savedRadios = saved.map((a, i) =>
    h('input', { type: 'radio', name: group, value: String(i), checked: i === 0, onchange: () => validate() }),
  );
  const otherRadio = h('input', { type: 'radio', name: group, value: 'other', checked: saved.length === 0, onchange: () => validate() });
  const addr = h('input', {
    class: 'mono',
    placeholder: fam.addressHint,
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': 'Another public address',
    oninput: () => {
      if (addr.value.trim()) otherRadio.checked = true;
      validate();
    },
  });
  const label = h('input', { placeholder: 'optional, e.g. "Ledger cold #1"', autocomplete: 'off', 'aria-label': 'Label for this address' });
  const msg = h('div');
  const approve = h('button', { class: 'primary', onclick: () => void doApprove() }, 'Connect');

  function selected(): Account | null {
    const i = savedRadios.findIndex((r) => r.checked);
    if (i >= 0) return { ...saved[i]!, chain: chainSel.value as ChainRef };
    const v = addr.value.trim();
    if (!v || !isValidAddress(req.family, v)) return null;
    return { family: req.family, chain: chainSel.value as ChainRef, address: v, label: label.value.trim() || undefined };
  }

  function validate(): boolean {
    const v = addr.value.trim();
    const badOther = otherRadio.checked && v.length > 0 && !isValidAddress(req.family, v);
    msg.replaceChildren(badOther ? h('div', { class: 'note err' }, `Doesn't look like a ${fam.label} address (${fam.addressHint}).`) : '');
    const ok = selected() !== null;
    approve.disabled = !ok;
    return ok;
  }

  async function doApprove() {
    const account = selected();
    if (!account) return;
    await call({ type: 'settleConnect', requestId, settlement: { ok: true, account } });
    closeSelf();
  }

  async function doReject() {
    await call({ type: 'settleConnect', requestId, settlement: { ok: false, reason: 'user-rejected' } });
    closeSelf();
  }

  const otherFields = h('div', { class: 'stack' }, h('label', {}, 'Public address', addr), h('label', {}, 'Label', label));

  mount(
    h('h1', {}, 'Connection request'),
    h('p', {}, h('strong', {}, req.dappTitle || req.dappOrigin), ` wants to connect a ${fam.label} account.`),
    h('dl', { class: 'kv' }, h('dt', {}, 'Origin'), h('dd', { class: 'mono' }, req.dappOrigin), h('dt', {}, 'Interface'), h('dd', {}, req.via)),
    h('p', { class: 'muted' }, 'Connecting shares this address so the site can show what it owns. Some sites will also ask you to sign in, which needs a signature from your signing device.'),
    h('label', {}, 'Network', chainSel),
    saved.length
      ? h('fieldset', { class: 'picker' },
          h('legend', {}, 'Address'),
          saved.map((a, i) =>
            h('label', { class: 'pick' }, savedRadios[i]!,
              h('span', {}, h('span', { class: 'pick-label' }, a.label || 'Unlabelled'), h('span', { class: 'mono muted' }, truncate(a.address, 8))),
            ),
          ),
          h('label', { class: 'pick' }, otherRadio, h('span', {}, h('span', { class: 'pick-label' }, 'Another address'))),
          otherFields,
        )
      : otherFields,
    msg,
    h('p', { class: 'muted' }, 'Only the public address is shared. skeleton-wallet holds no keys and never signs.'),
    h('div', { class: 'row end' }, h('button', { onclick: () => void doReject() }, 'Reject'), approve),
  );
  validate();
  (saved.length ? approve : addr).focus();
}

const closeBtn = () => h('div', { class: 'row end' }, h('button', { onclick: () => closeSelf() }, 'Close'));
