// All persistence lives here. Records go to chrome.storage.local, or to
// chrome.storage.sync if the user opts in. Settings always stay local.
//
// Layout (one key per site keeps each item well under sync's 8 KB limit):
//   settings            -> { sync: bool, maskEmails: bool }
//   "site:<domain>"     -> { site, entries: [Entry] }
//   Entry               -> { method, provider, account, hideMyEmail,
//                            firstUsed, lastUsed, count }

const SITE_PREFIX = 'site:';
const DEFAULT_SETTINGS = { sync: false, maskEmails: false };
const MAX_ENTRIES_PER_SITE = 10;

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function recordsArea() {
  return (await getSettings()).sync ? chrome.storage.sync : chrome.storage.local;
}

export async function getSite(site) {
  const area = await recordsArea();
  const key = SITE_PREFIX + site;
  return (await area.get(key))[key] || null;
}

export async function getAllSites() {
  const all = await (await recordsArea()).get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith(SITE_PREFIX))
    .map(([, v]) => v);
}

/** "jonas@example.com" -> "j•••@example.com". Non-emails: "o•••t". */
export function maskAccount(account) {
  if (!account) return account;
  const at = account.lastIndexOf('@');
  if (at > 0) return account[0] + '•••' + account.slice(at);
  if (account.length <= 2) return account[0] + '•';
  return account[0] + '•••' + account[account.length - 1];
}

const isMasked = (a) => typeof a === 'string' && a.includes('•••');

function sameAccount(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  // A masked stored value matches the clear value it was derived from.
  return isMasked(a) && maskAccount(b) === a;
}

/** Record one sign-in. `entry` = { method, provider?, account?, hideMyEmail? } */
export async function recordLogin(site, entry, when = Date.now()) {
  const settings = await getSettings();
  const area = settings.sync ? chrome.storage.sync : chrome.storage.local;
  const key = SITE_PREFIX + site;
  const rec = (await area.get(key))[key] || { site, entries: [] };

  let account = entry.account ? String(entry.account).slice(0, 254) : null;
  const sameMethod = (e) => e.method === entry.method && (e.provider || null) === (entry.provider || null);

  let existing = rec.entries.find((e) => sameMethod(e) && sameAccount(e.account, account));
  // Account unknown this time (e.g. silent re-auth): reuse the most recent
  // entry for the same method rather than adding an anonymous one.
  if (!existing && !account) {
    existing = rec.entries.filter(sameMethod).sort((a, b) => b.lastUsed - a.lastUsed)[0];
  }
  if (settings.maskEmails) account = maskAccount(account);

  if (existing) {
    existing.lastUsed = when;
    existing.count = (existing.count || 0) + 1;
    if (account && !existing.account) existing.account = account;
    if (settings.maskEmails && existing.account && !isMasked(existing.account)) {
      existing.account = maskAccount(existing.account);
    }
    if (entry.hideMyEmail != null) existing.hideMyEmail = entry.hideMyEmail;
  } else {
    rec.entries.push({
      method: entry.method,
      provider: entry.provider || null,
      account,
      hideMyEmail: entry.hideMyEmail ?? null,
      firstUsed: when,
      lastUsed: when,
      count: 1,
    });
  }
  rec.entries.sort((a, b) => b.lastUsed - a.lastUsed);
  rec.entries = rec.entries.slice(0, MAX_ENTRIES_PER_SITE);
  await area.set({ [key]: rec });
  return rec;
}

export async function deleteSite(site) {
  await (await recordsArea()).remove(SITE_PREFIX + site);
}

/** Removes every record in BOTH areas, plus pending flows (settings are kept). */
export async function wipeAll() {
  for (const area of [chrome.storage.local, chrome.storage.sync]) {
    const keys = Object.keys(await area.get(null)).filter((k) => k.startsWith(SITE_PREFIX));
    if (keys.length) await area.remove(keys);
  }
  // Pending sign-ins may hold an email in memory; drop those too.
  const flows = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('flow:'));
  if (flows.length) await chrome.storage.session.remove(flows);
}

export async function setSettings(patch) {
  const before = await getSettings();
  const after = { ...before, ...patch };

  // Moving between local and sync: copy records over, then delete the source,
  // so data never lives in both places.
  if (before.sync !== after.sync) {
    const from = before.sync ? chrome.storage.sync : chrome.storage.local;
    const to = after.sync ? chrome.storage.sync : chrome.storage.local;
    const all = await from.get(null);
    const records = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith(SITE_PREFIX)));
    if (Object.keys(records).length) {
      await to.set(records); // throws on sync quota overflow; source left intact
      await from.remove(Object.keys(records));
    }
  }
  await chrome.storage.local.set({ settings: after });

  // Turning masking on masks what is already stored.
  if (after.maskEmails && !before.maskEmails) {
    const area = after.sync ? chrome.storage.sync : chrome.storage.local;
    const all = await area.get(null);
    const changed = {};
    for (const [k, rec] of Object.entries(all)) {
      if (!k.startsWith(SITE_PREFIX)) continue;
      let dirty = false;
      for (const e of rec.entries) {
        if (e.account && !isMasked(e.account)) { e.account = maskAccount(e.account); dirty = true; }
      }
      if (dirty) changed[k] = rec;
    }
    if (Object.keys(changed).length) await area.set(changed);
  }
  return after;
}

export async function exportAll() {
  return {
    format: 'loginhint/1',
    exportedAt: new Date().toISOString(),
    sites: (await getAllSites()).sort((a, b) => a.site.localeCompare(b.site)),
  };
}
