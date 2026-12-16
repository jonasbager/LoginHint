// LoginHint adapter: Google (accounts.google.com)
//
// Reads WHICH Google account was used during an OAuth sign-in. It looks at:
//   - the account chooser: the row the user clicks carries data-identifier="<email>"
//   - the "Sign in" identifier field (#identifierId) when the user types an email
//   - pages that show the already-selected account via a data-email attribute
// It never reads password fields. It only sends a message to this extension's
// own background script; the background ignores it unless an OAuth flow to
// Google is in progress in this tab.
(() => {
  const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,253}$/;
  let last = null;

  function report(value) {
    const account = (value || '').trim().toLowerCase();
    if (!EMAIL.test(account) || account === last) return;
    last = account;
    chrome.runtime.sendMessage({ type: 'account', provider: 'google', account }).catch(() => {});
  }

  // 1. Account chooser click (capture phase: runs before Google navigates).
  document.addEventListener('click', (e) => {
    const row = e.target instanceof Element && e.target.closest('[data-identifier]');
    if (row) report(row.getAttribute('data-identifier'));
  }, true);

  // 2. Typed email on the identifier step ("Next" button or Enter).
  const readIdentifier = () => {
    const input = document.querySelector('input#identifierId, input[type="email"][name="identifier"]');
    if (input) report(input.value);
  };
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter') readIdentifier(); }, true);
  document.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('#identifierNext, button')) readIdentifier();
  }, true);

  // 3. Consent / confirm pages that show the chosen account.
  const scanSelected = () => {
    const el = document.querySelector('[data-email]');
    if (el) report(el.getAttribute('data-email'));
  };
  scanSelected();
  // Google renders these pages client-side; watch briefly for the element.
  const mo = new MutationObserver(scanSelected);
  mo.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => mo.disconnect(), 10000);
})();
