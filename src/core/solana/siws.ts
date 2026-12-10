/**
 * Sign-In With Solana (SIWS): the message format behind the Wallet Standard `solana:signIn`
 * feature. Follows the reference implementation (@solana/wallet-standard-util,
 * createSignInMessageText) byte for byte, because dApps verify the signed text by
 * re-parsing it and comparing fields with what they asked for.
 */

/** What a dApp may pass to signIn. Every field is optional. */
export interface SignInInput {
  domain?: string;
  address?: string;
  statement?: string;
  uri?: string;
  version?: string;
  chainId?: string;
  nonce?: string;
  issuedAt?: string;
  expirationTime?: string;
  notBefore?: string;
  requestId?: string;
  resources?: string[];
}

/** The fields that end up in the message (domain and address always present). */
export type SignInFields = SignInInput & { domain: string; address: string };

const STRING_FIELDS = [
  'domain', 'address', 'statement', 'uri', 'version', 'chainId',
  'nonce', 'issuedAt', 'expirationTime', 'notBefore', 'requestId',
] as const;

/** Keep only well-typed fields; drop anything else the page sent. */
export function sanitizeSignInInput(raw: unknown): SignInInput {
  const out: SignInInput = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  for (const k of STRING_FIELDS) if (typeof r[k] === 'string') out[k] = r[k] as string;
  if (Array.isArray(r.resources) && r.resources.every((x) => typeof x === 'string')) out.resources = [...(r.resources as string[])];
  return out;
}

/**
 * Fill what the wallet is responsible for: the domain defaults to the requesting site's host,
 * the address to the connected account. Nothing else is added, so dApp verification
 * (which compares the fields it sent) still matches.
 */
export function completeSignInFields(input: SignInInput, siteHost: string, address: string): SignInFields {
  return { ...input, domain: input.domain ?? siteHost, address: input.address ?? address };
}

export function createSignInMessage(f: SignInFields): string {
  let message = `${f.domain} wants you to sign in with your Solana account:\n`;
  message += `${f.address}`;
  if (f.statement) message += `\n\n${f.statement}`;
  const fields: string[] = [];
  if (f.uri) fields.push(`URI: ${f.uri}`);
  if (f.version) fields.push(`Version: ${f.version}`);
  if (f.chainId) fields.push(`Chain ID: ${f.chainId}`);
  if (f.nonce) fields.push(`Nonce: ${f.nonce}`);
  if (f.issuedAt) fields.push(`Issued At: ${f.issuedAt}`);
  if (f.expirationTime) fields.push(`Expiration Time: ${f.expirationTime}`);
  if (f.notBefore) fields.push(`Not Before: ${f.notBefore}`);
  if (f.requestId) fields.push(`Request ID: ${f.requestId}`);
  if (f.resources) {
    fields.push('Resources:');
    for (const resource of f.resources) fields.push(`- ${resource}`);
  }
  if (fields.length) message += `\n\n${fields.join('\n')}`;
  return message;
}

export interface SignInWarning {
  level: 'error' | 'warn';
  text: string;
}

/** Problems worth showing before the user signs. `now` is injectable for tests. */
export function signInWarnings(f: SignInFields, siteOrigin: string, now = Date.now()): SignInWarning[] {
  const w: SignInWarning[] = [];
  let siteHost = '';
  try {
    siteHost = new URL(siteOrigin).host;
  } catch {
    /* leave empty */
  }
  if (f.domain !== siteHost) {
    w.push({
      level: 'error',
      text: `This sign-in is for "${f.domain}", but the request comes from "${siteHost}". Signing it could log someone else into ${f.domain} as you. Do not sign unless you know why they differ.`,
    });
  }
  if (f.uri) {
    try {
      if (new URL(f.uri).host !== f.domain) {
        w.push({ level: 'warn', text: `The URI (${f.uri}) is on a different host than the domain (${f.domain}).` });
      }
    } catch {
      w.push({ level: 'warn', text: `The URI field is not a valid URL: ${f.uri}` });
    }
  }
  const time = (s?: string) => (s ? Date.parse(s) : NaN);
  const exp = time(f.expirationTime);
  const nbf = time(f.notBefore);
  if (!Number.isNaN(exp) && exp < now) w.push({ level: 'warn', text: `This sign-in already expired (${f.expirationTime}); the site will probably reject it.` });
  if (!Number.isNaN(nbf) && nbf > now) w.push({ level: 'warn', text: `This sign-in is not valid until ${f.notBefore}.` });
  if (!f.nonce) w.push({ level: 'warn', text: 'No nonce: a signed sign-in without a nonce can be replayed. Fine for testing, unusual in production.' });
  return w;
}
