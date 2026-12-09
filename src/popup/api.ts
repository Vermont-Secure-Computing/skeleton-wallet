import { ext } from '../platform/browser';
import type { PopupToBackground, Reply, WireMessage } from '../core/types';

export async function call<T>(msg: PopupToBackground): Promise<T> {
  const r = (await ext.runtime.sendMessage({ channel: 'popup', msg } satisfies WireMessage)) as Reply<T>;
  if (!r || !r.ok) throw new Error(r ? r.error.message : 'No response from background.');
  return r.value;
}

/** True when this page is a dedicated request window rather than the toolbar popup. */
export const isRequestWindow = () => location.hash.startsWith('#/connect/') || location.hash.startsWith('#/sign/');

export function closeSelf() {
  if (isRequestWindow()) window.close();
  else location.hash = '';
}
