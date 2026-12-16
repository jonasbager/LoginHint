// Static description of the identity providers we recognise. No I/O.

export const PROVIDERS = {
  google: {
    name: 'Google',
    badge: 'G',
    color: '#1a73e8',
    hosts: ['accounts.google.com'],
    ownSites: ['google.com', 'youtube.com', 'gmail.com'],
  },
  github: {
    name: 'GitHub',
    badge: 'GH',
    color: '#24292f',
    hosts: ['github.com'],
    // GitHub's own pages are not OAuth sign-ins; only /login* is an auth page.
    authPath: /^\/login(\/|$)/,
    ownSites: ['github.com'],
  },
  microsoft: {
    name: 'Microsoft',
    badge: 'M',
    color: '#00a4ef',
    hosts: ['login.microsoftonline.com', 'login.live.com', 'login.microsoft.com'],
    ownSites: ['microsoft.com', 'live.com', 'microsoftonline.com', 'office.com', 'outlook.com'],
  },
  apple: {
    name: 'Apple',
    badge: 'A',
    color: '#555555',
    hosts: ['appleid.apple.com'],
    ownSites: ['apple.com', 'icloud.com'],
  },
};

// Non-OAuth methods (recorded by the opt-in form detector, not built yet).
export const METHODS = {
  password: { name: 'Email + password', badge: 'PW', color: '#6b7280' },
  emailLink: { name: 'Email link / code', badge: '@', color: '#6b7280' },
};

// Hosted auth services that commonly appear as redirect_uri. When the
// redirect points here, the page that opened the flow is a better guess
// for "the site" than the broker's domain.
export const AUTH_BROKERS = [
  'auth0.com', 'firebaseapp.com', 'web.app', 'supabase.co', 'clerk.accounts.dev',
  'okta.com', 'oktapreview.com', 'amazoncognito.com', 'stytch.com', 'workos.com',
  'b2clogin.com', 'onelogin.com', 'kinde.com', 'descope.com', 'frontegg.com',
];

/** Provider id whose auth host matches this URL, or null. */
export function providerForUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  for (const [id, p] of Object.entries(PROVIDERS)) {
    if (!p.hosts.includes(u.hostname)) continue;
    if (p.authPath && !p.authPath.test(u.pathname)) continue;
    return id;
  }
  return null;
}

export function describe(entry) {
  if (entry.method === 'oauth') return PROVIDERS[entry.provider] || null;
  return METHODS[entry.method] || null;
}
