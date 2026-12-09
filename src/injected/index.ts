/**
 * MAIN-world entry. Runs at document_start in every https page, before page scripts.
 */
import { LOG_PREFIX } from '../core/constants';
import { SkeletonClient, WalletError } from './shared/client';
import { registerWallet, SkeletonSolanaWallet } from './solana/wallet-standard';
import { applyPhantomImpersonation, installLegacySolana } from './solana/legacy';

declare global {
  interface Window {
    skeletonWallet?: Readonly<{ version: string; client: SkeletonClient; WalletError: typeof WalletError }>;
  }
}

(() => {
  if (window.skeletonWallet) return; // already injected
  const client = new SkeletonClient();

  // Direct handle for testing and explicit integrations. Normal dApps use the standard interfaces.
  Object.defineProperty(window, 'skeletonWallet', {
    value: Object.freeze({ version: '0.1.0', client, WalletError }),
    writable: false,
    configurable: false,
  });

  // Solana: Wallet Standard (primary) + window.solana shim (legacy dApps).
  const solana = new SkeletonSolanaWallet(client);
  registerWallet(solana);
  const legacy = installLegacySolana(solana);

  // Settings arrive asynchronously; impersonation flags are read by dApps after load.
  void client.getSettings().then((s) => {
    if (s?.impersonate.phantom && legacy) applyPhantomImpersonation(legacy);
  });

  console.debug(`${LOG_PREFIX} injected on ${location.origin}`);
})();
