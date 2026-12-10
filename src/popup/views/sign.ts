import { FAMILIES, chainInfo } from '../../core/chains';
import { isMessageMethod, isSendMethod } from '../../core/methods';
import { parsePaste } from '../../core/paste';
import { checkDelivery } from '../../core/checks';
import { signInWarnings, type SignInFields } from '../../core/solana/siws';
import type { DeliveryResult } from '../../core/types';
import type { ExportEnvelope, PendingSign, Settlement } from '../../core/types';
import { truncate } from '../../core/util';
import { call, closeSelf } from '../api';
import { flash, h, mount } from '../dom';

export async function renderSign(envelopeId: string) {
  const pending = await call<PendingSign | null>({ type: 'getPending', id: envelopeId });
  if (!pending || !('envelope' in pending)) {
    mount(h('h1', {}, 'Signing request'), h('p', { class: 'muted' }, 'This request is no longer pending.'), closeRow());
    return;
  }
  const env = pending.envelope;
  const fam = FAMILIES[env.family];
  const send = isSendMethod(env.method);
  const message = isMessageMethod(env.method);

  // --- payload ------------------------------------------------------------
  const copyBtn = h('button', {
    onclick: async () => {
      await navigator.clipboard.writeText(env.payload.data);
      flash(copyBtn, 'Copied');
    },
  }, 'Copy payload');
  const dlBtn = h('button', { onclick: () => downloadEnvelope(env) }, 'Download envelope JSON');

  // --- paste-back -------------------------------------------------------------
  const paste = h('textarea', {
    rows: 4,
    spellcheck: 'false',
    placeholder: send
      ? 'Transaction id after you broadcast it, or the JSON file your script produced'
      : message
        ? 'Signature, or the JSON file your script produced'
        : 'Signed transaction (base64/hex), a raw signature, or the JSON file your script produced',
    oninput: () => void onPaste(),
  });
  const parseMsg = h('div');
  const deliverBtn = h('button', { class: 'primary', disabled: true, onclick: () => void deliver() }, 'Deliver to dApp');
  let ready: DeliveryResult | null = null;
  let seq = 0;

  async function onPaste() {
    const mine = ++seq;
    ready = null;
    deliverBtn.disabled = true;
    deliverBtn.textContent = 'Deliver to dApp';
    if (!paste.value.trim()) return parseMsg.replaceChildren();
    const parsed = parsePaste(paste.value, env);
    if (!parsed.ok) return parseMsg.replaceChildren(h('div', { class: 'note err' }, parsed.error));
    parseMsg.replaceChildren(h('div', { class: 'note ok' }, `Detected: ${parsed.description}`), h('p', { class: 'muted' }, 'Checking…'));
    let check;
    try {
      check = await checkDelivery(env, parsed.result);
    } catch (e) {
      check = { level: 'error' as const, messages: [`Could not check: ${(e as Error).message}`], result: parsed.result };
    }
    if (mine !== seq) return; // a newer paste superseded this one
    const cls = check.level === 'error' ? 'note err' : check.level === 'warn' ? 'note warn' : 'note ok';
    parseMsg.replaceChildren(
      h('div', { class: 'note ok' }, `Detected: ${parsed.description}`),
      ...check.messages.filter(Boolean).map((m) => h('div', { class: cls }, m)),
    );
    if (check.level === 'error' || pending!.orphaned) return;
    ready = check.result;
    deliverBtn.disabled = false;
    if (check.level === 'warn') deliverBtn.textContent = 'Deliver anyway';
  }

  async function settle(s: Settlement) {
    await call({ type: 'settleSign', envelopeId, settlement: s });
    closeSelf();
  }

  async function deliver() {
    if (!ready) return;
    const r = ready;
    // A txid for a sign-only method: the dApp can't use it; tell it the user broadcast externally.
    if (r.kind === 'broadcastReceipt' && !send) {
      await settle({ ok: false, reason: 'broadcast-externally', message: `Broadcast externally as ${r.txid}.` });
      return;
    }
    await settle({ ok: true, result: r });
  }

  // Two-step confirm instead of window.confirm (which blocks and looks out of place).
  let armed = false;
  const broadcastBtn: HTMLButtonElement = h('button', {
    onclick: () => {
      if (!armed) {
        armed = true;
        broadcastBtn.textContent = 'Confirm: dApp will see a failure';
        setTimeout(() => {
          armed = false;
          broadcastBtn.textContent = 'I broadcast it myself';
        }, 4000);
        return;
      }
      void settle({ ok: false, reason: 'broadcast-externally' });
    },
  }, 'I broadcast it myself');
  // For sign-in, declining is a normal choice: most dApps fall back to a read-only view.
  const rejectBtn = h('button', { onclick: () => void settle({ ok: false, reason: 'user-rejected' }) }, env.method === 'solana:signIn' ? 'Skip sign-in (browse read-only)' : 'Reject');

  // --- warnings ---------------------------------------------------------------
  const notes: Node[] = [];
  if (pending.orphaned) {
    notes.push(h('div', { class: 'note err' }, 'The dApp tab was closed or reloaded. You can still copy the payload, but nothing can be delivered back. Broadcast it yourself if you sign it.'));
  }
  if (!env.rebuild.allowed && !message) {
    notes.push(h('div', { class: 'note warn' }, env.rebuild.reason === 'co-signed'
      ? 'Other parties have already signed this transaction. Do not change its blockhash or nonce: that would invalidate their signatures.'
      : 'This transaction must be signed exactly as given.'));
  }
  const signIn = env.method === 'solana:signIn' ? (env.params?.signIn as SignInFields | undefined) : undefined;
  // Sign-in warnings (wrong domain = possible phishing) go right under the fields, not below the fold.
  const signInNotes = signIn
    ? signInWarnings(signIn, env.dappOrigin).map((w) => h('div', { class: w.level === 'error' ? 'note err' : 'note warn' }, w.text))
    : [];
  if (env.otherRequiredSigners?.length) {
    notes.push(h('div', { class: 'note warn' }, `Also requires signatures from: ${env.otherRequiredSigners.map((s) => truncate(s)).join(', ')}`));
  }

  const chain = chainInfo(env.chain);
  mount(
    h('div', { class: 'row spread' }, h('h1', {}, signIn ? 'Sign-in request' : message ? 'Message signing request' : 'Signing request'), h('span', { class: 'badge' }, env.method)),
    h('p', {}, h('strong', {}, env.dappTitle || env.dappOrigin), signIn ? ` asks you to sign in with your ${fam.label} account.` : ` asks you to sign ${message ? 'a message' : 'a transaction'} on ${fam.label}${chain ? ` ${chain.name}` : ''}.`),
    signIn && h('dl', { class: 'kv signin' }, ...signInRows(signIn)),
    ...signInNotes,
    h('dl', { class: 'kv' },
      h('dt', {}, 'Origin'), h('dd', { class: 'mono' }, env.dappOrigin),
      h('dt', {}, 'Account'), h('dd', { class: 'mono' }, env.accountAddress),
      !message && h('dt', {}, 'Freshness'), !message && h('dd', {}, env.expiry.kind === 'solana-durable-nonce' ? `Durable nonce (account ${truncate(env.expiry.nonceAccount)}): does not expire while the nonce is unused.` : fam.expiryNote),
      env.summary && !message && h('dt', {}, 'Summary'), env.summary && !message && h('dd', {}, env.summary),
    ),
    message && env.summary && h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Message text'), h('pre', { class: 'mono msg' }, env.summary)),
    ...notes,
    h('details', { open: true },
      h('summary', {}, `Payload (${env.payload.encoding}, ${env.payload.data.length} chars)`),
      h('textarea', { readonly: true, rows: 5, value: env.payload.data }),
      h('div', { class: 'row' }, copyBtn, dlBtn),
    ),
    h('details', {},
      h('summary', {}, 'How to sign elsewhere'),
      h('p', { class: 'muted' }, `Example script: ${env.signingInstructions.script}. More example signers (Python, Ledger) are in the offline/ folder of the release. Examples only, no warranty.`),
      h('ol', {}, env.signingInstructions.steps.map((s) => h('li', {}, s))),
    ),
    h('hr'),
    h('label', {}, send ? 'Paste the transaction id to let the dApp finish' : 'Paste the result to let the dApp finish', paste),
    parseMsg,
    h('div', { class: 'row spread' },
      h('div', { class: 'row' }, rejectBtn, !message && broadcastBtn),
      deliverBtn,
    ),
    pending.orphaned && h('div', { class: 'row end' }, h('button', { onclick: async () => { await call({ type: 'dismissSign', envelopeId }); closeSelf(); } }, 'Dismiss')),
  );
}

function signInRows(f: SignInFields): Node[] {
  const rows: [string, string | undefined][] = [
    ['Domain', f.domain],
    ['Statement', f.statement],
    ['URI', f.uri],
    ['Chain', f.chainId],
    ['Nonce', f.nonce],
    ['Issued', f.issuedAt],
    ['Expires', f.expirationTime],
    ['Not before', f.notBefore],
    ['Request ID', f.requestId],
    ['Resources', f.resources?.join('\n')],
  ];
  return rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: k === 'Domain' || k === 'URI' || k === 'Nonce' ? 'mono' : '' }, v!)]);
}

function downloadEnvelope(env: ExportEnvelope) {
  const blob = new Blob([JSON.stringify(env, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `skeleton-${env.family}-${env.envelopeId.slice(0, 8)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const closeRow = () => h('div', { class: 'row end' }, h('button', { onclick: () => closeSelf() }, 'Close'));
