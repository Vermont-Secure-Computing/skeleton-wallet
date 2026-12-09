/** Wallet icon as a data URI (Wallet Standard requires data: URIs). A simple bone-white key-less shield. */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="20" fill="#1f4d3a"/><path d="M48 18c8 6 18 9 28 9v20c0 18-12 28-28 33-16-5-28-15-28-33V27c10 0 20-3 28-9z" fill="none" stroke="#f3efe6" stroke-width="6" stroke-linejoin="round"/><circle cx="48" cy="46" r="7" fill="#f3efe6"/><path d="M48 53v12" stroke="#f3efe6" stroke-width="6" stroke-linecap="round" stroke-dasharray="3 5"/></svg>`;

export const ICON = `data:image/svg+xml;base64,${btoa(SVG)}` as `data:image/svg+xml;base64,${string}`;
