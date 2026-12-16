// LoginHint adapter: GitHub (github.com/login*)
//
// Reads WHICH GitHub account is authorising an OAuth app. Every signed-in
// GitHub page carries <meta name="user-login" content="<username>">; we read
// that on the /login/oauth/* pages only (see manifest matches). It never
// touches form fields. It only messages this extension's own background
// script, which ignores it unless an OAuth flow to GitHub is open in this tab.
(() => {
  const LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
  const meta = document.querySelector('meta[name="user-login"]');
  const account = meta && meta.getAttribute('content');
  if (!account || !LOGIN.test(account)) return; // not signed in (yet)
  chrome.runtime.sendMessage({ type: 'account', provider: 'github', account }).catch(() => {});
})();
