// Registrable domain ("eTLD+1") lookup using the bundled Public Suffix List.
// Pure function, no I/O.
import { PSL_RULES } from './psl-data.js';

const exact = new Set();
const wildcard = new Set();   // "*.ck"  -> stored as "ck"
const exception = new Set();  // "!www.ck" -> stored as "www.ck"

for (const r of PSL_RULES.split('\n')) {
  if (r.startsWith('!')) exception.add(r.slice(1));
  else if (r.startsWith('*.')) wildcard.add(r.slice(2));
  else exact.add(r);
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Returns the registrable domain for a hostname, e.g.
 *  "app.foo.co.uk" -> "foo.co.uk", "me.github.io" -> "me.github.io".
 *  IPs, single-label hosts and bare public suffixes are returned unchanged. */
export function registrableDomain(hostname) {
  let host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host || host.includes(':') || IPV4.test(host) || !host.includes('.')) return host;

  const labels = host.split('.');
  const n = labels.length;
  let suffixLen = 1; // implicit "*" rule

  // Walk from the longest candidate to the shortest; first match wins.
  for (let i = 0; i < n; i++) {
    const cand = labels.slice(i).join('.');
    if (exception.has(cand)) { suffixLen = n - i - 1; break; }
    if (exact.has(cand)) { suffixLen = n - i; break; }
    if (i + 1 < n && wildcard.has(labels.slice(i + 1).join('.'))) { suffixLen = n - i; break; }
  }
  if (suffixLen >= n) return host;
  return labels.slice(n - suffixLen - 1).join('.');
}

/** Registrable domain for a URL string, or null if it isn't http(s). */
export function siteOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return registrableDomain(u.hostname);
  } catch {
    return null;
  }
}
