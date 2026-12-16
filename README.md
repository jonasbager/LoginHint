# LoginHint

A Chrome extension (Manifest V3) that remembers **how** you signed in to each
site — "Sign in with Google", "Sign in with GitHub", … — and **which account**
you used, so you stop creating duplicate accounts.

* Toolbar badge shows the provider (`G`, `GH`, `M`, `A`) when you're on a site
  you've signed in to before; hover for the account and when you last used it.
* Popup lists **site → method (account), last used**, with filter, per-site
  "forget", JSON export and wipe-all.

It is deliberately tiny: plain JavaScript, no dependencies, no build step, and
**no network access of any kind**.

## Status

| Feature | State |
|---|---|
| OAuth detection via `webNavigation` (Google, GitHub, Microsoft, Apple), popups via opener tab | ✅ |
| Site attribution via `redirect_uri` / opener / previous page, grouped by registrable domain (Public Suffix List) | ✅ |
| Google adapter (account chooser email) | ✅ |
| GitHub adapter (`<meta name="user-login">`) | ✅ |
| Toolbar badge + tooltip | ✅ |
| Popup, export JSON, wipe all, mask emails, opt-in sync | ✅ |
| Microsoft adapter (account tile) | ⏳ next — flows are detected and recorded, but without the account |
| Apple adapter (Apple ID email + "Hide My Email") | ⏳ next — same as above |
| Opt-in email/password & email-only form detector | ⏳ next |

## Install (unpacked)

1. Get the code: `git clone https://github.com/jonasbager/LoginHint` (or download the ZIP from GitHub and unzip it).
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the folder that contains `manifest.json`.
5. Pin the extension (puzzle icon → pin) so you can see the badge.

After editing code, press the ↻ reload button on the extension's card. To see
logs, click **service worker** on that card (background) or right-click the
popup → Inspect.

### Try it

1. Go to a site with "Sign in with GitHub" (e.g. a Vercel/Netlify/CodeSandbox
   login page) or "Sign in with Google", and sign in.
2. When you land back on the site, the badge shows `GH` / `G`.
3. Open the popup: the site is listed with the account you used.

## What is stored

Per **registrable domain** (`app.example.co.uk` and `www.example.co.uk` are
both `example.co.uk`), up to 10 entries:

```json
{
  "site": "example.co.uk",
  "entries": [{
    "method": "oauth",
    "provider": "google",
    "account": "jonas@example.com",
    "hideMyEmail": null,
    "firstUsed": 1765880000000,
    "lastUsed": 1765890000000,
    "count": 3
  }]
}
```

That's all: site, provider, account identifier (email or username), timestamps,
count. **Never** stored: passwords, tokens, OAuth codes, cookies, full URLs,
page contents, or browsing history.

* **Where:** `chrome.storage.local` (this device). If you tick *Sync*, records
  move to `chrome.storage.sync` (your Google account's Chrome sync, encrypted
  per your Chrome sync settings) and are removed from local; unticking moves
  them back.
* **Mask emails:** stores `j•••@example.com` instead of the full address. Turning
  it on also masks existing records (irreversibly).
* **In memory only** (`chrome.storage.session`, gone when Chrome closes): for
  each tab, the registrable domain of the current page (to drive the badge),
  which tab opened which popup, and any sign-in in progress.
* **Export JSON** downloads exactly what's stored. **Wipe all** deletes records
  from both local and sync storage, plus any sign-in in progress.

## Permissions, and why

| Permission | Why |
|---|---|
| `webNavigation` | See top-frame navigations to provider login URLs and back to the site. Chrome shows this as "Read your browsing history". The extension keeps only the registrable domain of the current tab, in memory. |
| `storage` | Save the records above. |
| `https://accounts.google.com/*` | Google adapter: read which account you pick. |
| `https://github.com/login/oauth/*` | GitHub adapter: read your username on the authorize page. |

No `tabs`, `cookies`, `webRequest`, `scripting`, or `<all_urls>`. Microsoft and
Apple host permissions will be added with their adapters. The form detector will
use *optional* permissions (`scripting` + host access) that you grant
explicitly from the popup; nothing runs on regular sites until you do.

## How detection works

1. A tab navigates to a provider auth URL that carries OAuth parameters
   (`client_id` / `redirect_uri`, including inside Google's `continue=` and
   GitHub's `return_to=` wrappers). Plain logins to Google/GitHub themselves are
   ignored.
2. The site is taken from `redirect_uri` (also `storagerelay://` and Google's
   `origin`). If the redirect goes to a hosted auth service (Auth0, Firebase,
   Cognito, Clerk, …) or is `postmessage`, the site is the page that opened the
   popup (`webNavigation.onCreatedNavigationTarget` → source tab) or the
   previous page in the same tab.
3. The provider's adapter tells the background which account you chose.
4. When the tab lands back on the site (or the `redirect_uri` host) via a
   redirect or link, the sign-in is recorded. Back button / typed URLs / reloads
   and `error=` responses don't count. A popup that closes itself after you
   picked an account counts.

Known gaps: Google One Tap / FedCM prompts are not navigations and aren't seen;
if a provider skips its account screen (single account, already consented) the
sign-in is recorded with the previously known account for that site, or none.

## Verify there are no network calls

**1. The CSP makes it impossible for extension pages and the service worker.**
`manifest.json` sets:

```
default-src 'none'; script-src 'self'; connect-src 'none'; img-src 'self'; ...
```

`connect-src 'none'` blocks `fetch`, XHR, WebSocket, EventSource and
`sendBeacon`; `script-src 'self'` blocks remote code; `img-src 'self'` blocks
image beacons.

**2. Grep the source.** Content scripts (the adapters) aren't covered by the
extension CSP, so check them by reading — they're ~50 lines total. Or:

```bash
grep -rnE "fetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|new Image|<img|<iframe" src manifest.json --exclude=psl-data.js
```

```bash
grep -rnoE "https?://[^\"' )]+" src manifest.json --exclude=psl-data.js
```

The first should print nothing; the second only the host match patterns in
`manifest.json`.

**3. Watch it.** `chrome://extensions` → LoginHint → *service worker* →
Network tab, then sign in somewhere: nothing appears. Same for the popup
(right-click → Inspect → Network).

**4. Check the bundled data.** `src/lib/psl-data.js` is the Public Suffix List
as a single string, regenerated offline:

```bash
curl -fsSLo /tmp/psl.dat https://publicsuffix.org/list/public_suffix_list.dat
```

```bash
node tools/build-psl.mjs /tmp/psl.dat
```

```bash
git diff --stat src/lib/psl-data.js
```

The header records the source file's sha256. `tools/` is never loaded by the
extension.

## Layout

```
manifest.json
src/background.js        service worker: detection, attribution, badge
src/adapters/google.js   content script on accounts.google.com
src/adapters/github.js   content script on github.com/login/oauth/*
src/lib/providers.js     provider hosts, badge letters, auth-broker list
src/lib/psl.js           registrable-domain lookup
src/lib/psl-data.js      generated Public Suffix List data
src/lib/store.js         storage, masking, sync move, export, wipe
src/popup/               popup UI
tools/build-psl.mjs      dev-only PSL generator (offline)
```

## License

MIT — see [LICENSE](LICENSE). The Public Suffix List data in
`src/lib/psl-data.js` is © Mozilla Foundation contributors, MPL-2.0.
