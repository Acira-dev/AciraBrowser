'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C (not-verified list): browser-level prompts that could appear in a tab an agent run is driving. The agent never answers one (CDP input reaches the page, not the browser's own chrome), and these
// defaults make sure the BROWSER never answers one for it either:
//  - a client-certificate request ('select-client-certificate'): Electron's default silently picks the first certificate of the OS store, which signs the person in to a site that asks for one. In a tab
//    an agent run holds (or a pop-up of it) the request is answered with NO certificate, so the site shows its own "no certificate" page and the run reports it; the person's own tabs are untouched
//    (this handler does not call preventDefault there, so the default stays exactly as it was).
//  - the person's own "Passkeys and security keys" choice (content-blocking.cjs asks `agentOwns` at every WebAuthn call): while an agent run holds the tab a passkey request is refused as if
//    cancelled, whatever the setting says: a dialog the agent triggers with a click is never one the person asked for.
// Dismissals are recorded as events (`events()`), never answered, never silent. With the agent off nothing is installed and `agentOwns` is false.

const MAX_EVENTS = 200;

/** True when `wc` is a tab (or a pop-up of a tab) a running agent holds. Reads the shell's live agent lazily; false when the agent is off or not started. */
function agentOwns(wc, peek) {
  try {
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false;
    const agent = (peek || (() => require('./agent-main.cjs').peek()))();
    const host = agent && agent.host;
    return Boolean(host && typeof host.holdsContents === 'function' && host.holdsContents(wc));
  } catch { return false; }
}

/**
 * app: Electron `app`; peek: () => the running agent or null; now: () => ms. Returns { dispose, events() }.
 * The event ring is for diagnostics and tests: {at, kind: 'client_certificate' | 'passkey', url}.
 */
function installBrowserPrompts({ app, ipcMain, peek, now = Date.now, log = () => {} } = {}) {
  const ring = [];
  // W-GAPS-C2: the run's host tells the person once per task (host.notePromptDismissed -> BrowserHost.onPromptDismissed -> run-manager, runtime/prompt-notice.ts); the ring stays for diagnostics
  const note = (kind, url, wc) => {
    ring.push({ at: now(), kind, url: String(url || '').slice(0, 200) }); if (ring.length > MAX_EVENTS) ring.shift();
    try { log('browser prompt dismissed in an agent tab', kind); } catch { /* log only */ }
    try { const agent = (peek || (() => require('./agent-main.cjs').peek()))(); const host = agent && agent.host; if (wc && host && typeof host.notePromptDismissed === 'function') host.notePromptDismissed(wc, kind, url); } catch { /* the notice is best effort: the dismissal itself already happened */ }
  };
  // R101 ENGINE5a (S8): the registrable sites that asked for a client certificate in this session (ANY tab, the person's own included: observe only, nothing is answered here): a page behind one is never public. A boolean per site leaves.
  const certSites = new Set();
  const onCert = (event, webContents, url, _list, callback) => {
    try { const s = require('./site-identity.cjs').registrableDomain(new URL(url).hostname); if (s) { if (certSites.size >= 2000) certSites.delete(certSites.values().next().value); certSites.add(s); } } catch { /* observation only */ }
    if (!agentOwns(webContents, peek)) return; // the person's own tab: Electron's default, untouched
    try { event.preventDefault(); } catch { /* an old stand-in */ }
    note('client_certificate', url, webContents);
    try { callback(); } catch { /* already answered */ } // no certificate: the request is cancelled
  };
  if (app && typeof app.on === 'function') app.on('select-client-certificate', onCert);
  // The passkey guard in every page asks the main process at each WebAuthn call (content-blocking.cjs answers from the person's setting; that handler is the browser's and stays as it is). This second
  // listener runs after it (registered later) and overrides the answer to "no" for a tab an agent run holds: the sender is the page's own contents.
  // OFFICE-A cause 5: a passkey is only a PROMPT (the run hands the tab over) when the page asked for one right after a fresh press in this page. The guard says what is asked: `kind` 'get' / 'create' with
  // `activated` (a press is fresh), or 'probe' (a capability check: isUserVerifyingPlatformAuthenticatorAvailable, getClientCapabilities). A probe, or a get / create with no press behind it, is the page checking
  // by itself: answered "no" as before, told as one quiet Activity line ('passkey_passive'), never a pause. (amazon.com's home page, Canva and others did this on load and ended the task with a false hand-over.)
  // A call that says nothing (an older guard) stays what it always was: a prompt.
  // What is asked comes on its own one-way message right before the question (so the question itself is the browser's, unchanged: preload line `sendSync('acira:passkeys-allowed')`): kept per page until the question arrives.
  const asked = new Map();
  const onPasskeyAsked = (event, kind, activated) => { try { const id = event && event.sender && event.sender.id; if (id === undefined) return; if (asked.size >= 500) asked.delete(asked.keys().next().value); asked.set(id, { kind: typeof kind === 'string' ? kind : undefined, activated: activated === true }); } catch { /* observation only */ } };
  const onPasskey = (event, kindIn, activatedIn) => {
    if (!agentOwns(event && event.sender, peek)) return;
    const said = event && event.sender && asked.get(event.sender.id); if (said) asked.delete(event.sender.id);
    const kind = kindIn !== undefined ? kindIn : said && said.kind, activated = activatedIn !== undefined ? activatedIn : said ? said.activated : undefined;
    event.returnValue = false;
    const passive = kind === 'probe' || ((kind === 'get' || kind === 'create') && activated === false);
    note(passive ? 'passkey_passive' : 'passkey', event.sender && typeof event.sender.getURL === 'function' ? event.sender.getURL() : '', event.sender);
  };
  if (ipcMain && typeof ipcMain.on === 'function') { ipcMain.on('acira:passkey-asked', onPasskeyAsked); ipcMain.on('acira:passkeys-allowed', onPasskey); }
  // R101 SEC-L2a (item 4): the browser's own HTTP sign-in box (website-auth.cjs, a browser-owned dialog the person fills) for a tab an agent run holds. OBSERVE only: no preventDefault, no callback, so the dialog
  // is exactly what it was; the run is told (and paused in "needs you") because the page cannot continue until the person answers. A proxy's challenge counts the same.
  const onLogin = (_event, webContents, details) => {
    if (!agentOwns(webContents, peek)) return;
    note('http_auth', details && details.url, webContents);
  };
  if (app && typeof app.on === 'function') app.on('login', onLogin);
  return {
    onCert, onPasskey, onPasskeyAsked, onLogin, // test seams
    note,
    certSeen: (site) => certSites.has(site),
    events: () => ring.slice(),
    dispose() {
      try { if (app && typeof app.removeListener === 'function') app.removeListener('select-client-certificate', onCert); } catch { /* gone */ }
      try { if (app && typeof app.removeListener === 'function') app.removeListener('login', onLogin); } catch { /* gone */ }
      try { if (ipcMain && typeof ipcMain.removeListener === 'function') { ipcMain.removeListener('acira:passkeys-allowed', onPasskey); ipcMain.removeListener('acira:passkey-asked', onPasskeyAsked); } } catch { /* gone */ }
    },
  };
}

module.exports = { agentOwns, installBrowserPrompts };
