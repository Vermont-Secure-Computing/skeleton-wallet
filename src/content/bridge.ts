/**
 * ISOLATED-world content script. Relay only: no logic, no state.
 *
 * page --CustomEvent(skeleton-wallet:request)--> bridge --runtime.sendMessage--> background
 * page <--CustomEvent(skeleton-wallet:reply)--- bridge <------- Reply ----------- background
 * page <--CustomEvent(skeleton-wallet:push)---- bridge <--tabs.sendMessage------- background
 *
 * Event details are JSON strings, because object details do not cross the
 * MAIN/ISOLATED boundary reliably in Firefox (Xray wrappers).
 */
import { ext } from '../platform/browser';
import { ERROR, EVENTS } from '../core/constants';
import type { PageToBackground, Reply, WireMessage } from '../core/types';

function emit(name: string, payload: unknown) {
  window.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(payload) }));
}

window.addEventListener(EVENTS.request, (e) => {
  const detail = (e as CustomEvent).detail;
  if (typeof detail !== 'string') return;
  let parsed: { id?: unknown; msg?: { type?: unknown } };
  try {
    parsed = JSON.parse(detail);
  } catch {
    return;
  }
  const { id, msg } = parsed;
  if (typeof id !== 'string' || !msg || typeof msg.type !== 'string') return;

  const wire: WireMessage = { channel: 'page', msg: msg as PageToBackground };
  ext.runtime.sendMessage(wire).then(
    (reply) => emit(EVENTS.reply, { id, reply }),
    () => {
      const reply: Reply<never> = {
        ok: false,
        error: {
          code: ERROR.DISCONNECTED.code,
          message: 'skeleton-wallet is unavailable (was the extension reloaded?). Refresh the page.',
        },
      };
      emit(EVENTS.reply, { id, reply });
    },
  );
});

ext.runtime.onMessage.addListener((raw) => {
  const m = raw as WireMessage | undefined;
  if (m?.channel === 'push') emit(EVENTS.push, m.msg);
});

// New page load in this tab: lets the background orphan requests from the previous page.
void ext.runtime.sendMessage({ channel: 'page', msg: { type: 'hello' } } satisfies WireMessage).catch(() => {});
