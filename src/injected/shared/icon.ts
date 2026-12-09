/**
 * Wallet icon as a data URI (Wallet Standard requires data: URIs).
 * Same drawing as src/icons/icon.svg: a hollow, x-rayed wallet holding only an address card,
 * with an empty keyhole. Keep the two in sync (scripts/icons.sh regenerates the PNGs).
 */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22302a"/><stop offset="1" stop-color="#141b18"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#bg)"/><g transform="rotate(-9 58 34)"><rect x="30" y="16" width="58" height="36" rx="5" fill="#2a3a33" stroke="#c9a96e" stroke-width="4.5"/><line x1="38" y1="27" x2="62" y2="27" stroke="#c9a96e" stroke-width="4" stroke-linecap="round"/></g><rect x="18" y="38" width="88" height="66" rx="12" fill="#1a2420" stroke="#efe6d2" stroke-width="7"/><g stroke="#efe6d2" stroke-width="5.5" stroke-linecap="round"><line x1="32" y1="57" x2="64" y2="57"/><line x1="32" y1="71" x2="60" y2="71"/><line x1="32" y1="85" x2="56" y2="85"/></g><rect x="76" y="58" width="38" height="26" rx="9" fill="#1a2420" stroke="#efe6d2" stroke-width="6"/><circle cx="94" cy="71" r="5.5" fill="none" stroke="#c9a96e" stroke-width="4"/></svg>`;

export const ICON = `data:image/svg+xml;base64,${btoa(SVG)}` as `data:image/svg+xml;base64,${string}`;
