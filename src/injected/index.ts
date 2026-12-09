/**
 * MAIN-world entry. Runs at document_start in every https page.
 * Chain adapters (Wallet Standard, EIP-1193, ...) register here from Phase 2 on.
 */
import { LOG_PREFIX } from '../core/constants';
import { SkeletonClient, WalletError } from './shared/client';

declare global {
  interface Window {
    skeletonWallet?: Readonly<{ version: string; client: SkeletonClient; WalletError: typeof WalletError }>;
  }
}

(() => {
  if (window.skeletonWallet) return; // already injected (e.g. duplicate script)
  const client = new SkeletonClient();

  // Direct handle for testing and for dApps that want to integrate explicitly.
  // Normal dApps never see this; they find the wallet through the standard interfaces.
  Object.defineProperty(window, 'skeletonWallet', {
    value: Object.freeze({ version: '0.1.0', client, WalletError }),
    writable: false,
    configurable: false,
  });

  // Phase 2+: registerSolanaWallet(client); registerEip1193(client, settings); ...

  console.debug(`${LOG_PREFIX} injected on ${location.origin}`);
})();
