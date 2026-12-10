import type { SendMethod, SignMethod } from './types';

const SEND: ReadonlySet<SignMethod> = new Set<SendMethod>([
  'solana:signAndSendTransaction',
  'evm:eth_sendTransaction',
  'bitcoin:sendBitcoin',
  'sui:signAndExecuteTransaction',
  'ton:sendTransaction',
]);

const MESSAGE: ReadonlySet<SignMethod> = new Set<SignMethod>([
  'solana:signMessage',
  'solana:signIn',
  'evm:personal_sign',
  'evm:eth_signTypedData_v4',
  'bitcoin:signMessage',
  'sui:signPersonalMessage',
  'aptos:signMessage',
  'cosmos:signArbitrary',
  'ton:signData',
]);

/** dApp expects a transaction id back (the wallet is supposed to broadcast). */
export const isSendMethod = (m: SignMethod): m is SendMethod => SEND.has(m);

/** dApp expects a message signature back (no transaction involved). */
export const isMessageMethod = (m: SignMethod) => MESSAGE.has(m);
