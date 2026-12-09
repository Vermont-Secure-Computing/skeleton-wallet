/**
 * Minimal cross-browser WebExtension surface.
 *
 * Chrome, Edge, Brave, Opera expose `chrome.*`; Firefox and Safari expose `browser.*`
 * (and `chrome.*` as an alias). In MV3 all of them return promises from these calls,
 * so no polyfill is needed. Only the APIs the extension actually uses are typed here,
 * which also documents the full extension-API surface in one place.
 */

export interface MessageSender {
  id?: string;
  url?: string;
  origin?: string;
  frameId?: number;
  tab?: { id?: number; title?: string; url?: string };
}

interface ExtEvent<F> {
  addListener(cb: F): void;
  removeListener(cb: F): void;
}

export interface StorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface WebExt {
  runtime: {
    id: string;
    getURL(path: string): string;
    sendMessage(msg: unknown): Promise<unknown>;
    onMessage: ExtEvent<
      (msg: unknown, sender: MessageSender, sendResponse: (r: unknown) => void) => boolean | void
    >;
    onStartup: ExtEvent<() => void>;
    onInstalled: ExtEvent<() => void>;
  };
  storage: {
    local: StorageArea;
    /** Missing on some older Safari builds; see state.ts fallback. */
    session?: StorageArea;
  };
  tabs: {
    sendMessage(tabId: number, msg: unknown, options?: { frameId?: number }): Promise<unknown>;
    onRemoved: ExtEvent<(tabId: number) => void>;
  };
  windows: {
    create(opts: {
      url: string;
      type?: 'popup' | 'normal';
      width?: number;
      height?: number;
      focused?: boolean;
    }): Promise<{ id?: number }>;
    update(windowId: number, info: { focused?: boolean }): Promise<unknown>;
    remove(windowId: number): Promise<void>;
    onRemoved: ExtEvent<(windowId: number) => void>;
  };
  action?: {
    setBadgeText(details: { text: string }): Promise<void>;
    setBadgeBackgroundColor(details: { color: string }): Promise<void>;
  };
}

const g = globalThis as unknown as { browser?: WebExt; chrome?: WebExt };

/** The extension API for whichever browser we are running in. Undefined in the MAIN world. */
export const ext: WebExt = (g.browser ?? g.chrome) as WebExt;
