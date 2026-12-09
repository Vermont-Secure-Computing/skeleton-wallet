/**
 * Request windows. A dedicated popup window (not the toolbar popup), because the
 * toolbar popup closes as soon as the user switches to a terminal or another app.
 */
import { ext } from '../platform/browser';
import { POPUP } from '../core/constants';

export type RequestKind = 'connect' | 'sign';

export function requestUrl(kind: RequestKind, id: string): string {
  return ext.runtime.getURL(`${POPUP.path}#/${kind}/${encodeURIComponent(id)}`);
}

export async function openRequestWindow(kind: RequestKind, id: string): Promise<number | undefined> {
  try {
    const w = await ext.windows.create({
      url: requestUrl(kind, id),
      type: 'popup',
      width: POPUP.width,
      height: POPUP.height,
      focused: true,
    });
    return w.id;
  } catch {
    // Safari on iOS has no windows API; the toolbar popup lists pending requests instead.
    return undefined;
  }
}

export async function focusWindow(windowId: number): Promise<boolean> {
  try {
    await ext.windows.update(windowId, { focused: true });
    return true;
  } catch {
    return false;
  }
}

export async function closeWindow(windowId: number | undefined) {
  if (windowId === undefined) return;
  try {
    await ext.windows.remove(windowId);
  } catch {
    /* already closed */
  }
}
