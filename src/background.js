// LoginHint service worker.
//
// How a sign-in is detected:
//  1. A main-frame navigation hits a provider's auth URL carrying OAuth
//     parameters (client_id / redirect_uri). We open a "flow" for that tab and
//     work out which site it belongs to (redirect_uri, else the page that
//     opened the popup / the previous page in the tab).
//  2. While the flow is open, the provider adapter (content script) may tell
//     us which account was picked.
//  3. When the tab lands back on the site (or the redirect host), the flow is
//     recorded. Popups that close without landing are recorded only if an
//     account was seen.
//
// Transient state lives in chrome.storage.session (memory only, cleared when
// the browser closes):  tab:<id> -> {site}, opener:<id> -> sourceTabId,
// flow:<id> -> {provider, site, redirectHost, account, hideMyEmail, startedAt}

import { PROVIDERS, AUTH_BROKERS, providerForUrl, describe } from './lib/providers.js';
import { registrableDomain, siteOf } from './lib/psl.js';
import { recordLogin, getSite, getSettings } from './lib/store.js';

const FLOW_TTL_MS = 15 * 60 * 1000;
const session = chrome.storage.session;

// Serialise all state mutations so concurrent events can't interleave.
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn).catch((e) => console.warn('[loginhint]', e)));

const sget = async (key) => (await session.get(key))[key];
const sset = (key, value) => session.set({ [key]: value });
const sdel = (key) => session.remove(key);

// ---------------------------------------------------------------------------
// OAuth request parsing

const NESTED_PARAMS = ['continue', 'return_to', 'next', 'returnUrl', 'followup'];

/** Pull client_id / redirect_uri / origin out of an auth URL, following the
 *  "continue"/"return_to" URLs providers wrap the original request in. */
export function parseAuthRequest(url, depth = 0) {
  let u;
  try { u = new URL(url); } catch { return {}; }
  const p = u.searchParams;
  const out = {
    clientId: p.get('client_id'),
    redirect: p.get('redirect_uri') || p.get('redirect_url'),
    origin: p.get('origin'),
  };
  if (depth < 3 && (!out.clientId || !out.redirect)) {
    for (const k of NESTED_PARAMS) {
      const v = p.get(k);
      if (!v) continue;
      let inner;
      try { inner = parseAuthRequest(new URL(v, u).href, depth + 1); } catch { continue; }
      out.clientId ||= inner.clientId;
      out.redirect ||= inner.redirect;
      out.origin ||= inner.origin;
    }
  }
  return out;
}

/** Hostname a redirect_uri points at, or null (postmessage, app schemes...). */
export function redirectHostOf(redirect) {
  if (!redirect) return null;
  // Legacy Google popup flow: storagerelay://https/www.example.com?id=...
  const relay = /^storagerelay:\/\/https?\/([^/?#]+)/i.exec(redirect);
  if (relay) return relay[1].toLowerCase();
  try {
    const u = new URL(redirect);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname : null;
  } catch {
    return null;
  }
}

const isBroker = (site) => AUTH_BROKERS.includes(site);
const isOwnSite = (provider, site) => PROVIDERS[provider].ownSites.includes(site);

/** Site of the page this tab came from: its opener (popups) or itself. */
async function referrerSite(tabId) {
  const opener = await sget('opener:' + tabId);
  if (opener != null) {
    const t = await sget('tab:' + opener);
    if (t?.site) return t.site;
  }
  return (await sget('tab:' + tabId))?.site || null;
}

// ---------------------------------------------------------------------------
// Flow lifecycle

async function onProviderPage(tabId, url, provider) {
  const req = parseAuthRequest(url);
  let flow = await sget('flow:' + tabId);
  if (flow && (flow.provider !== provider || Date.now() - flow.startedAt > FLOW_TTL_MS)) flow = null;

  // Not an OAuth request and no flow open: user is just signing into the
  // provider itself (e.g. GitHub's own /login). Ignore.
  if (!flow && !req.clientId && !req.redirect) return;

  const redirectHost = redirectHostOf(req.redirect);
  if (flow && (flow.redirectHost || !redirectHost)) return; // nothing new to learn

  let site = redirectHost ? registrableDomain(redirectHost) : null;
  if (!site || isBroker(site) || isOwnSite(provider, site)) {
    site = (await referrerSite(tabId)) || siteOf(req.origin || '') || site;
  }
  if (!site || isOwnSite(provider, site)) return;

  await sset('flow:' + tabId, {
    provider,
    site,
    redirectHost: redirectHost || flow?.redirectHost || null,
    account: flow?.account || null,
    hideMyEmail: flow?.hideMyEmail ?? null,
    startedAt: flow?.startedAt || Date.now(),
  });
}

async function finishFlow(tabId, flow) {
  await sdel('flow:' + tabId);
  await recordLogin(flow.site, {
    method: 'oauth',
    provider: flow.provider,
    account: flow.account,
    hideMyEmail: flow.hideMyEmail,
  });
  // Storage change listener refreshes badges.
}

async function onSitePage(tabId, url, canComplete) {
  const site = siteOf(url);
  const flow = await sget('flow:' + tabId);
  if (flow && site && canComplete) {
    let host = null;
    try { host = new URL(url).hostname; } catch {}
    const expired = Date.now() - flow.startedAt > FLOW_TTL_MS;
    const landed = host === flow.redirectHost || site === flow.site;
    const denied = /[?&#]error=/.test(url);
    if (expired) await sdel('flow:' + tabId);
    else if (landed && denied) await sdel('flow:' + tabId);
    else if (landed) await finishFlow(tabId, flow);
    // Otherwise (e.g. an SSO detour via the company IdP) keep waiting.
  }
  if (site) await sset('tab:' + tabId, { site });
  else await sdel('tab:' + tabId);
  await updateBadge(tabId, site);
}

// Navigations the user made themselves (back button, typed URL, reload) mean
// they left the provider page, not that the provider sent them back.
const USER_TRANSITIONS = ['typed', 'auto_bookmark', 'reload', 'generated', 'keyword'];

function onMainFrame(details) {
  if (details.frameId !== 0 || details.tabId < 0) return;
  const canComplete =
    !USER_TRANSITIONS.includes(details.transitionType) &&
    !(details.transitionQualifiers || []).includes('forward_back');
  serial(async () => {
    const provider = providerForUrl(details.url);
    if (provider) await onProviderPage(details.tabId, details.url, provider);
    else await onSitePage(details.tabId, details.url, canComplete);
  });
}

// onBeforeNavigate sees the URL a site sends us to before provider-side
// redirects rewrite it; onCommitted sees where we actually ended up.
chrome.webNavigation.onBeforeNavigate.addListener((d) => {
  if (d.frameId !== 0 || d.tabId < 0) return;
  const provider = providerForUrl(d.url);
  if (provider) serial(() => onProviderPage(d.tabId, d.url, provider));
});
chrome.webNavigation.onCommitted.addListener(onMainFrame);
chrome.webNavigation.onHistoryStateUpdated.addListener(onMainFrame);

// Popups / new tabs: remember who opened them (the "openerTabId").
chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
  serial(() => sset('opener:' + d.tabId, d.sourceTabId));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  serial(async () => {
    const flow = await sget('flow:' + tabId);
    // A popup that closed itself (postMessage-style flows) after we saw the
    // account picker almost certainly completed the sign-in.
    if (flow && flow.account && Date.now() - flow.startedAt < FLOW_TTL_MS) {
      await finishFlow(tabId, flow);
    }
    await session.remove(['flow:' + tabId, 'tab:' + tabId, 'opener:' + tabId]);
  });
});

// ---------------------------------------------------------------------------
// Messages from provider adapters

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || msg?.type !== 'account') return;
  const provider = msg.provider;
  if (!PROVIDERS[provider]) return;
  // Only accept a provider's account report from that provider's own pages.
  let host = null;
  try { host = new URL(sender.url).hostname; } catch {}
  if (!PROVIDERS[provider].hosts.includes(host)) return;
  if (typeof msg.account !== 'string' || !msg.account.trim() || msg.account.length > 254) return;

  const tabId = sender.tab.id;
  serial(async () => {
    const flow = await sget('flow:' + tabId);
    if (!flow || flow.provider !== provider) return;
    flow.account = msg.account.trim();
    if (typeof msg.hideMyEmail === 'boolean') flow.hideMyEmail = msg.hideMyEmail;
    await sset('flow:' + tabId, flow);
  });
});

// ---------------------------------------------------------------------------
// Toolbar badge

function relTime(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return 'just now';
  const units = [[60, 'minute'], [60, 'hour'], [24, 'day'], [30, 'month'], [12, 'year']];
  let v = s, name = 'second';
  for (const [n, u] of units) { if (v < n) break; v /= n; name = u; }
  v = Math.floor(v);
  return `${v} ${name}${v === 1 ? '' : 's'} ago`;
}

async function updateBadge(tabId, site) {
  try {
    const rec = site ? await getSite(site) : null;
    const entry = rec?.entries?.[0];
    const d = entry && describe(entry);
    if (!d) {
      await chrome.action.setBadgeText({ tabId, text: '' });
      await chrome.action.setTitle({ tabId, title: 'LoginHint' });
      return;
    }
    await chrome.action.setBadgeBackgroundColor({ tabId, color: d.color });
    if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    await chrome.action.setBadgeText({ tabId, text: d.badge });
    const acct = entry.account ? ` (${entry.account})` : '';
    await chrome.action.setTitle({ tabId, title: `${site}: ${d.name}${acct}, ${relTime(entry.lastUsed)}` });
  } catch {
    // Tab went away between the event and now.
  }
}

async function refreshAllBadges() {
  const all = await session.get(null);
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('tab:')) await updateBadge(Number(k.slice(4)), v.site);
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session') return;
  if (Object.keys(changes).some((k) => k.startsWith('site:') || k === 'settings')) {
    serial(refreshAllBadges);
  }
});

// Make sure settings exist so the popup has something to render.
chrome.runtime.onInstalled.addListener(() => serial(getSettings));
