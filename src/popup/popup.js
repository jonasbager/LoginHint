import { getAllSites, getSettings, setSettings, deleteSite, wipeAll, exportAll } from '../lib/store.js';
import { describe } from '../lib/providers.js';

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  Object.assign(n, props);
  for (const c of children) n.append(c);
  return n;
}

function relTime(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return 'just now';
  const m = s / 60, h = m / 60, d = h / 24;
  if (m < 60) return `${Math.round(m)} min ago`;
  if (h < 24) return `${Math.round(h)} h ago`;
  if (d < 30) return `${Math.round(d)} d ago`;
  return new Date(ts).toLocaleDateString();
}

function entryItem(entry) {
  const d = describe(entry) || { name: entry.method, badge: '?', color: '#6b7280' };
  const badge = el('span', { className: 'badge', textContent: d.badge });
  badge.style.background = d.color;
  let text = d.name;
  if (entry.account) text += ` (${entry.account})`;
  if (entry.hideMyEmail) text += ' · Hide My Email';
  const when = el('span', { className: 'when', textContent: relTime(entry.lastUsed) });
  when.title = `Last used ${new Date(entry.lastUsed).toLocaleString()} · ${entry.count}× since ${new Date(entry.firstUsed).toLocaleDateString()}`;
  return el('li', {}, badge, el('span', { className: 'what', textContent: text, title: text }), when);
}

async function currentSite() {
  // Without the "tabs" permission we can't read the tab's URL here, but the
  // background keeps tab -> site in session storage from webNavigation events.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  const key = 'tab:' + tab.id;
  return (await chrome.storage.session.get(key))[key]?.site || null;
}

async function render() {
  const [sites, settings, here] = await Promise.all([getAllSites(), getSettings(), currentSite()]);
  sites.sort((a, b) => (b.entries[0]?.lastUsed || 0) - (a.entries[0]?.lastUsed || 0));

  $('mask').checked = settings.maskEmails;
  $('sync').checked = settings.sync;

  const cur = here && sites.find((s) => s.site === here);
  $('current').hidden = !here;
  if (here) {
    $('current-site').textContent = here;
    const list = $('current-entries');
    list.replaceChildren(...(cur ? cur.entries.map(entryItem) : [el('li', { className: 'muted', textContent: 'No login remembered for this site.' })]));
  }

  const q = $('filter').value.trim().toLowerCase();
  const shown = sites.filter((s) => !q || s.site.includes(q) || s.entries.some((e) => (e.account || '').toLowerCase().includes(q)));
  $('list').replaceChildren(...shown.map((s) => {
    const forget = el('button', { className: 'forget', textContent: 'forget', title: `Forget ${s.site}` });
    forget.addEventListener('click', async () => { await deleteSite(s.site); render(); });
    return el('li', {},
      el('div', { className: 'row' }, el('span', { className: 'site', textContent: s.site }), forget),
      el('ul', { className: 'entries' }, ...s.entries.map(entryItem)));
  }));
  $('empty').hidden = sites.length > 0;
}

function status(msg) { $('status').textContent = msg; }

// confirm() is unreliable inside extension popups, so ask for a second click.
function armed(button, prompt) {
  if (button.dataset.armed) return true;
  const label = button.textContent;
  button.dataset.armed = '1';
  button.textContent = prompt;
  setTimeout(() => { delete button.dataset.armed; button.textContent = label; }, 4000);
  return false;
}

$('filter').addEventListener('input', render);

$('mask').addEventListener('change', async (e) => {
  await setSettings({ maskEmails: e.target.checked });
  status(e.target.checked ? 'Emails are now masked.' : 'New emails will be stored in full.');
  render();
});

$('sync').addEventListener('change', async (e) => {
  try {
    await setSettings({ sync: e.target.checked });
    status(e.target.checked ? 'Records moved to Chrome sync storage.' : 'Records moved back to this device only.');
  } catch (err) {
    e.target.checked = !e.target.checked;
    status('Could not switch storage: ' + err.message);
  }
  render();
});

$('export').addEventListener('click', async () => {
  const data = JSON.stringify(await exportAll(), null, 2);
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const a = el('a', { href: url, download: `loginhint-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$('wipe').addEventListener('click', async (e) => {
  if (!armed(e.currentTarget, 'Click again to wipe')) return;
  await wipeAll();
  status('All records deleted.');
  render();
});

render();
