'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// profile-host.cjs (stream E): opens tabs in ANOTHER browser profile's partition for an agent run whose home profile is
// different (21 section 2.4), and answers "is anything of profile B still alive?".
//
// Spike S-2c (.scratch/builders/E/E.md, results-s2c.json) says the primary path works: `dispatch({type:'tab.new',
// background:true, browserProfileId:B})` makes main's syncPages/ensurePage build a hidden-but-attached WebContentsView
// on B's partition while A stays active, with isolated cookies, a page-debugger lease, AX, trusted input and capture.
// So mode 'dispatch' (default) is a thin, verified wrapper over that. Mode 'agent-view' is the fallback the plan asked
// for: an agent-owned WebContentsView with B's partition, no Node, sandboxed, never in the tab strip, popups denied,
// with a Reveal action. F's browser-host.cjs can call either through the same openTab().
//
// Constructor (agent-main.cjs loadSideServices calls createProfileHost(ctx) with {electron, host, store, secretBox, paths, log, env}):
//   createProfileHost({ electron, log, host?, adapter?, forceAgentView?, autoAttach? })
//   With ctx.host (browser-host.cjs) every later `host.addWindow(adapter)` is followed automatically (autoAttach, default on).
//   profileHost.attach(adapter) -> detach()    adapter = {pages(), state(), dispatch(action), pageDebugger, restricted(), window?()}
//                                       (the object browser-host.cjs addWindow() receives; `window` is needed for agent-view only)
// Returned object:
//   mode, openTab({profileId,url,background?,mode?}) -> {tabId,profileId,url,mode}
//   createProfile({name,email}) -> {profileId}   (account onboarding; the ProfileAdminPort of agent-core's ProfileService)
//   closeTab(tabId), closeAll(), ownedTabs(profileId?) -> tabId[], infoOf(tabId), webContentsOf(tabId),
//   acquireLease(tabId, owner), revealTab(tabId), liveViewsForPartition(partition) -> number, dispose()
//
// Hard rules kept here: the profile must exist and not be private/Tor/secured; the tab that comes back must really be in
// the requested profile (the reducer silently falls back to the ACTIVE profile for an unknown id, verified in S-2c);
// the first load of a hidden-but-attached view steals keyboard focus from the active page (S-2c finding 1), so the
// previously focused page gets it back.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const OPEN_WAIT_MS = 15000;
const POLL_MS = 25;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hostError = (code, message) => Object.assign(new Error(message), { code });
/** Same rule as browser-host.cjs restrictedProfile. */
const restrictedProfile = profile => !profile || Boolean(profile.private) || Boolean(profile.tor) || String(profile.id).startsWith('private-secured-');

function webUrl(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { throw hostError('invalid_args', 'That address cannot be opened.'); }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) throw hostError('invalid_args', 'Only http and https addresses can be opened.');
  return parsed.toString();
}

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() >= end) return null;
    await sleep(POLL_MS);
  }
}

function createProfileHost(ctx = {}) {
  const log = typeof ctx.log === 'function' ? ctx.log : () => {};
  const electron = ctx.electron || require('electron');
  const adapters = new Set();
  const views = new Map(); // tabId -> {view, adapter, profileId, partition}
  const dispatched = new Map(); // tabId -> {adapter, profileId}
  let disposed = false;
  if (ctx.adapter) adapters.add(ctx.adapter);
  const defaultMode = ctx.forceAgentView ? 'agent-view' : 'dispatch';

  const usable = adapter => { try { return !adapter.restricted(); } catch { return false; } };
  const profileIn = (adapter, profileId) => { try { return adapter.state().browserProfiles.find(p => p.id === profileId); } catch { return undefined; } };
  function ownerOf(profileId) {
    for (const adapter of adapters) {
      if (!usable(adapter)) continue;
      const profile = profileIn(adapter, profileId);
      if (profile && !restrictedProfile(profile)) return { adapter, profile };
    }
    return null;
  }
  const focusedContents = () => { try { return electron.webContents.getFocusedWebContents(); } catch { return null; } };

  /** S-2c finding 1: the first http load of a hidden-but-attached view takes keyboard focus; give it back to the page that had it. */
  function restoreFocus(previous, next) {
    if (!previous || previous === next) return;
    const apply = () => {
      try {
        if (previous.isDestroyed()) return;
        const now = focusedContents();
        if (!now || now === next) previous.focus();
      } catch { /* focus is a convenience */ }
    };
    let done = false;
    const once = () => { if (done) return; done = true; apply(); setTimeout(apply, 250).unref?.(); };
    try {
      next.once('did-stop-loading', once);
      next.once('did-fail-load', once);
      setTimeout(once, 6000).unref?.();
    } catch { /* the page is gone */ }
  }

  async function openDispatched(owner, profileId, url) {
    const id = 'tab-' + crypto.randomUUID();
    const previous = focusedContents();
    owner.adapter.dispatch({ type: 'tab.new', id, url, background: true, browserProfileId: profileId });
    const entry = await waitFor(() => owner.adapter.pages().get(id), OPEN_WAIT_MS);
    const tab = owner.adapter.state().tabs.find(t => t.id === id);
    const wrong = !entry || !tab || tab.browserProfileId !== profileId || entry.tabProfileId !== profileId || entry.profileId !== profileId || entry.privateTab;
    if (wrong) {
      try { owner.adapter.dispatch({ type: 'tab.close', id }); } catch { /* already gone */ }
      throw hostError('internal', 'The account tab could not be opened.');
    }
    dispatched.set(id, { adapter: owner.adapter, profileId });
    try { entry.view.webContents.once('destroyed', () => dispatched.delete(id)); } catch { /* ignore */ }
    restoreFocus(previous, entry.view.webContents);
    return { tabId: id, profileId, url: tab.url || url, mode: 'dispatch' };
  }

  function viewPreferences(profile) {
    const preload = path.join(__dirname, '..', 'page-input-preload.cjs');
    return {
      partition: profile.partition, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: true, disableHtmlFullscreenWindowResize: true,
      ...(fs.existsSync(preload) ? { preload } : {}),
    };
  }

  const closingHooked = new WeakSet(); // windows whose 'closed' closes their hidden agent views
  async function openAgentView(owner, profileId, url) {
    const win = typeof owner.adapter.window === 'function' ? owner.adapter.window() : null;
    if (!win || (win.isDestroyed && win.isDestroyed())) throw hostError('internal', 'No browser window is available.');
    const { WebContentsView } = electron;
    const previous = focusedContents();
    const view = new WebContentsView({ webPreferences: viewPreferences(owner.profile) });
    const wc = view.webContents;
    require('../page-drag.cjs').keepWindowFromPage(wc); // 14.9: the site's own drag area never moves the window
    // Nothing a page of the other account does may leave this view: no popups, no non-web navigation, no webviews.
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event, target) => { if (!/^https?:/i.test(target)) event.preventDefault(); });
    wc.on('will-redirect', (event, target) => { if (!/^https?:/i.test(target)) event.preventDefault(); });
    wc.on('will-attach-webview', event => event.preventDefault());
    const id = 'agent-view-' + crypto.randomUUID();
    const bounds = typeof win.getContentBounds === 'function' ? win.getContentBounds() : { width: 1280, height: 800 };
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: Math.max(1, bounds.width), height: Math.max(1, bounds.height) });
    view.setVisible(false);
    views.set(id, { view, adapter: owner.adapter, profileId, partition: owner.profile.partition, win });
    wc.once('destroyed', () => views.delete(id));
    // 14.10 (architecture review): a view lives in its window but is not closed with it (a WebContentsView's page outlives the window until it is closed): the
    // window's hidden agent views close when it does
    if (!closingHooked.has(win) && typeof win.once === 'function') { closingHooked.add(win); win.once('closed', () => { for (const [key, entry] of [...views]) if (entry.win === win) { views.delete(key); try { if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close(); } catch { /* gone */ } } }); }
    restoreFocus(previous, wc);
    try { await wc.loadURL(url); } catch (error) {
      // A page that fails to load is still a tab the run owns (it can navigate on); only a destroyed view is an error.
      if (wc.isDestroyed()) throw hostError('navigation_failed', String(error && error.message || 'The address cannot be opened.'));
    }
    return { tabId: id, profileId, url: wc.isDestroyed() ? url : wc.getURL() || url, mode: 'agent-view' };
  }

  const api = {
    get mode() { return defaultMode; },

    attach(adapter) { adapters.add(adapter); return () => adapters.delete(adapter); },

    /** Opens `url` in `profileId`'s partition without showing it. The caller (browser-host / profile service) has already checked the grant. */
    async openTab({ profileId, url, mode } = {}) {
      if (disposed) throw hostError('internal', 'The profile host is closed.');
      const target = webUrl(url);
      const owner = ownerOf(profileId);
      if (!owner) throw hostError('invalid_args', 'That browser profile is not available to the agent.');
      const chosen = mode || defaultMode;
      return chosen === 'agent-view' ? openAgentView(owner, profileId, target) : openDispatched(owner, profileId, target);
    },

    /**
     * Account onboarding (ProfileAdminPort): an ordinary browser profile for an account the user named, made exactly as the
     * browser's own "add profile" does (browser.profile.create, then browser.profile.update for the email). Never private/Tor.
     * Needs an attached window adapter (browser-host `addWindow` -> `profileHost.attach(adapter)`).
     */
    async createProfile({ name, email } = {}) {
      if (disposed) throw hostError('internal', 'The profile host is closed.');
      const label = String(name || '').trim().slice(0, 80);
      if (!label) throw hostError('invalid_args', 'A profile needs a name.');
      let adapter = null;
      for (const candidate of adapters) { if (usable(candidate)) { adapter = candidate; break; } }
      if (!adapter) throw hostError('internal', 'No browser window is available.');
      const before = new Set(adapter.state().browserProfiles.map(p => p.id));
      adapter.dispatch({ type: 'browser.profile.create', name: label });
      const created = adapter.state().browserProfiles.find(p => !before.has(p.id));
      if (!created || restrictedProfile(created)) throw hostError('internal', 'The profile could not be created.');
      if (typeof email === 'string' && email.trim()) {
        try { adapter.dispatch({ type: 'browser.profile.update', id: created.id, email: email.trim() }); } catch (error) { log('profile email not stored', error && error.message); }
      }
      return { profileId: created.id };
    },

    /**
     * ACCT-ID PHASE 2: after the agent's sign-in, the browser profile it was made in gets the account's picture and display e-mail, but ONLY where the profile has none yet: never a name, never anything the
     * person chose, never a private / Tor / secured profile. Returns what was filled.
     */
    fillProfile(profileId, { picture, email, name } = {}) {
      if (disposed) return { picture: false, email: false, name: false };
      let adapter = null;
      for (const candidate of adapters) { if (usable(candidate)) { adapter = candidate; break; } }
      if (!adapter) return { picture: false, email: false, name: false };
      const target = adapter.state().browserProfiles.find(p => p.id === profileId);
      if (!target || restrictedProfile(target)) return { picture: false, email: false, name: false };
      const action = { type: 'browser.profile.update', id: profileId };
      const filled = { picture: false, email: false, name: false };
      // ACCT-ID7: exactly what was written (not enumerable: the answer's shape is unchanged), so the sign-out can take back only that
      const set = {};
      Object.defineProperty(filled, 'set', { value: set, enumerable: false });
      // the NAME only while it is still the one the browser generated and nobody settled (BrowserProfile.defaultName === name: the browser's own flag; a person's rename or the end of setup clears it). It stays the default.
      const clean = typeof name === 'string' ? [...name.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, ' ').trim().replace(/\s+/g, ' ')].slice(0, 40).join('') : '';
      if (clean && target.defaultName && target.defaultName === target.name && clean !== target.name) {
        try { adapter.dispatch({ type: 'browser.profile.rename', id: profileId, name: clean, defaultName: true }); filled.name = true; set.name = clean; set.prevName = target.name; } catch (error) { log('profile name not stored', error && error.message); }
      }
      if (typeof picture === 'string' && picture && !target.picture) { action.picture = picture; filled.picture = true; set.picture = picture; }
      if (typeof email === 'string' && email.trim() && !target.email) { action.email = email.trim(); filled.email = true; set.email = email.trim(); }
      if (!filled.picture && !filled.email) return filled;
      try { adapter.dispatch(action); } catch (error) { log('profile identity not stored', error && error.message); return { ...filled, picture: false, email: false }; }
      return filled;
    },

    /**
     * ACCT-ID7: the agent signed out: every profile field its sign-in filled goes again, but ONLY while it still equals what was written (a picture, e-mail or name the person changed since stays). The name goes back
     * to the default it replaced, and stays the default. `set` is what fillProfile wrote ({picture, email, name, prevName}). Returns what was cleared.
     */
    clearFilled(profileId, set = {}) {
      const none = { picture: false, email: false, name: false };
      if (disposed || !set || typeof set !== 'object') return none;
      let adapter = null;
      for (const candidate of adapters) { if (usable(candidate)) { adapter = candidate; break; } }
      if (!adapter) return none;
      const target = adapter.state().browserProfiles.find(p => p.id === profileId);
      if (!target || restrictedProfile(target)) return none;
      const cleared = { ...none };
      if (typeof set.name === 'string' && typeof set.prevName === 'string' && set.prevName && target.defaultName === set.name && target.name === set.name) {
        try { adapter.dispatch({ type: 'browser.profile.rename', id: profileId, name: set.prevName, defaultName: true }); cleared.name = true; } catch (error) { log('profile name not restored', error && error.message); }
      }
      const action = { type: 'browser.profile.update', id: profileId };
      if (typeof set.picture === 'string' && set.picture && target.picture === set.picture) { action.picture = null; cleared.picture = true; }
      if (typeof set.email === 'string' && set.email && target.email === set.email) { action.email = null; cleared.email = true; }
      if (!cleared.picture && !cleared.email) return cleared;
      try { adapter.dispatch(action); } catch (error) { log('profile identity not cleared', error && error.message); return { ...cleared, picture: false, email: false }; }
      return cleared;
    },

    async closeTab(tabId) {
      const v = views.get(tabId);
      if (v) {
        views.delete(tabId);
        try { const win = typeof v.adapter.window === 'function' ? v.adapter.window() : null; win?.contentView.removeChildView(v.view); } catch { /* window gone */ }
        try { if (!v.view.webContents.isDestroyed()) v.view.webContents.close({ waitForBeforeUnload: false }); } catch { /* ignore */ }
        return;
      }
      const d = dispatched.get(tabId);
      if (!d) return;
      dispatched.delete(tabId);
      try { d.adapter.dispatch({ type: 'tab.close', id: tabId }); } catch { return; }
      for (let i = 0; i < 40 && d.adapter.pages().has(tabId); i++) await sleep(POLL_MS);
    },

    async closeAll() { await Promise.all([...views.keys(), ...dispatched.keys()].map(id => api.closeTab(id))); },

    /** Tab ids this host opened (optionally for one profile). */
    ownedTabs(profileId) {
      const out = [];
      for (const [id, v] of views) if (!profileId || v.profileId === profileId) out.push(id);
      for (const [id, d] of dispatched) if (!profileId || d.profileId === profileId) out.push(id);
      return out;
    },

    webContentsOf(tabId) {
      const v = views.get(tabId);
      if (v) return v.view.webContents.isDestroyed() ? null : v.view.webContents;
      const d = dispatched.get(tabId);
      const wc = d && d.adapter.pages().get(tabId)?.view?.webContents;
      return wc && !wc.isDestroyed() ? wc : null;
    },

    infoOf(tabId) {
      const wc = api.webContentsOf(tabId);
      if (!wc) return undefined;
      const v = views.get(tabId);
      const d = dispatched.get(tabId);
      return { tabId, profileId: (v || d).profileId, url: wc.getURL(), title: wc.getTitle(), visible: false, mode: v ? 'agent-view' : 'dispatch' };
    },

    /** A page-debugger lease on the tab (never a raw second attach). */
    acquireLease(tabId, owner = 'acira-agent') {
      const v = views.get(tabId) || dispatched.get(tabId);
      const wc = api.webContentsOf(tabId);
      return v && wc ? v.adapter.pageDebugger.acquire(wc, owner) : null;
    },

    /** The "Reveal" action: show this account's tab to the user. A real tab gets selected; an agent view opens a real tab at its address. */
    async revealTab(tabId) {
      const d = dispatched.get(tabId);
      if (d) { d.adapter.dispatch({ type: 'tab.select', id: tabId }); return { tabId, revealed: true }; }
      const v = views.get(tabId);
      if (!v) return { tabId, revealed: false };
      const url = v.view.webContents.getURL();
      if (!/^https?:/i.test(url)) return { tabId, revealed: false };
      v.adapter.dispatch({ type: 'tab.new', url, background: false, browserProfileId: v.profileId });
      return { tabId, revealed: true };
    },

    /** Live webContents on a partition (the user's own tabs included): 0 after a run means no view of that profile is left. */
    liveViewsForPartition(partition) {
      try {
        const ses = electron.session.fromPartition(partition);
        return electron.webContents.getAllWebContents().filter(wc => !wc.isDestroyed() && wc.session === ses).length;
      } catch (error) { log('liveViewsForPartition failed', error && error.message); return -1; }
    },

    async dispose() { disposed = true; await api.closeAll(); adapters.clear(); },
  };
  // agent-main creates the browser host, then loads this side service, and only then registers each window with
  // `host.addWindow(adapter)`: follow those registrations so createProfile / openTab see the window without extra wiring.
  if (ctx.autoAttach !== false && ctx.host && typeof ctx.host.addWindow === 'function') {
    const original = ctx.host.addWindow.bind(ctx.host);
    ctx.host.addWindow = adapter => {
      const off = original(adapter);
      const detach = api.attach(adapter);
      return () => { try { detach(); } finally { if (typeof off === 'function') off(); } };
    };
  }
  return api;
}

module.exports = { createProfileHost, restrictedProfile };
