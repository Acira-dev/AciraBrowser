'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The import hub: "Import from your old browser" for the agent panel (IPC `import.hub`). One place that knows every source and every kind of data:
//   - which browsers and ALL their profiles are installed (Chrome, Edge, Brave, Opera/GX, Vivaldi, Arc, Comet, Dia, Aside, BrowserOS, Helium, Firefox, Zen),
//   - what each can offer (bookmarks, history, search engines, saved passwords, cookies / signed-in sessions, open + pinned tabs and tab groups, extensions, addresses),
//   - a preview with exact counts and honest "can't read this" numbers, one import per source profile into a chosen Acira profile (or one matching profile each),
//   - Safari's "Export Browsing Data" ZIP, and Claude Code / Codex chat history as read-only archived chats,
//   - Undo for every import.
// Rules it keeps: nothing is read until the person presses Import; Chrome 127+ app-bound (v20) passwords and cookies are COUNTED, never attacked (no injection into the browser,
// no elevation-service calls, no debugging of the default profile); decrypted passwords go straight into the Windows-Hello-protected vault and are never logged, returned or sent to a model;
// imported cookies never replace a cookie the person already has; every change joins an import batch that Undo reverses.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const chromium = require('./chromium-data.cjs');
const osCrypt = require('./os-crypt.cjs');
const { readChromiumSessions } = require('./chromium-sessions.cjs');
const firefox = require('./firefox-extras.cjs');
const { readSafariExport } = require('./safari-zip.cjs');
const ai = require('./ai-history-store.cjs');
const { signInSitesOf } = require('./signin-sites.cjs');

const CATEGORIES = ['bookmarks', 'history', 'searchEngines', 'passwords', 'cookies', 'tabs', 'extensions', 'addresses', 'preferences', 'favorites', 'spaces'];
const STATE_CATEGORIES = ['bookmarks', 'history', 'preferences', 'favorites', 'spaces', 'tabs', 'searchEngines'];
const EXPORT_PAGES = { Chrome: 'chrome://password-manager/settings', Edge: 'edge://wallet/passwords', Brave: 'brave://settings/passwords', Opera: 'opera://settings/passwords', 'Opera GX': 'opera://settings/passwords', Vivaldi: 'vivaldi://settings/passwords' };
const GENERIC_PROFILE = /^(?:Default|Person \d+|Profile \d+|Your Chrome|Chrome)$/i;
const MAX_ZIP_BYTES = 200 * 1024 * 1024;

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const hash8 = value => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 8);
const errorText = (error, fallback) => String((error && error.message) || fallback).slice(0, 240);

/** Why some passwords or cookies cannot be brought over, in the plain words the person will read. */
function appBoundText(browser, count, what) {
  const page = EXPORT_PAGES[browser];
  const fix = what === 'passwords'
    ? ` Export them from ${browser} instead: ${page ? `open ${page}, choose Export passwords` : 'open its password settings and choose Export passwords'}, then pick "Import a passwords file" here.`
    : ` You will sign in to those sites once in Acira.`;
  return `${plural(count, what === 'passwords' ? 'password' : 'cookie')} use ${browser}'s newer app-bound encryption. Windows only lets ${browser} itself open them, so no other app can read them (that is the point of it).${fix}`;
}

/** Acira's own Windows helper is what opens another browser's sealed passwords and cookies; without it (an older build, or blocked) they are not read and the export route is named. */
function helperMissingText(browser, what) {
  const page = EXPORT_PAGES[browser];
  const fix = what === 'passwords'
    ? ` Export them from ${browser} instead: ${page ? `open ${page}, choose Export passwords` : 'open its password settings and choose Export passwords'}, then pick "Import a passwords file" here.`
    : ' You will sign in to those sites once in Acira.';
  return `This build of Acira cannot open ${browser}'s protected ${what === 'passwords' ? 'passwords' : 'cookies'} yet, so none were read.${fix}`;
}

function createImportHub({ host, vault = null, store = null, getImporter = null, platform = process.platform, home = os.homedir(), now = Date.now, log = () => {}, unprotect, helper, keychain, readers = {} } = {}) {
  if (!host || typeof host.activeAdapter !== 'function') throw new Error('createImportHub needs the browser host.');
  const readerOf = name => readers[name] || { chromium, firefox, readChromiumSessions, readSafariExport, ai }[name];
  let running = null;           // one import at a time
  let safariPending = null;     // {token, file, parsed, timer}
  const hooked = new WeakSet();
  const selfUndo = new Set();
  const aiRuns = new Map();

  const adapter = () => { const found = host.activeAdapter(); if (!found) throw new Error('Open an Acira window first.'); return found; };
  const importerOf = () => {
    const found = getImporter ? getImporter() : (() => { const a = adapter(); return typeof a.importer === 'function' ? a.importer() : null; })();
    if (!found) throw new Error('Importing browser data is not available in this window.');
    // The browser's own Settings > Import Undo reaches the hub through this hook; the hub's own undo() runs the effects itself first.
    if (!hooked.has(found) && typeof found.onUndo === 'function') { hooked.add(found); found.onUndo(batch => (selfUndo.has(batch.id) ? undefined : undoEffects(batch).catch(() => {}))); }
    return found;
  };
  const stateOf = () => adapter().state();
  const profileInfo = id => stateOf().browserProfiles.find(p => p.id === id);
  const sessionOf = profileId => {
    const profile = profileInfo(profileId), a = adapter();
    if (!profile || profile.private || !a.electron || !a.electron.session) throw new Error('That profile cannot hold imported cookies.');
    return a.electron.session.fromPartition(profile.partition);
  };

  // ------------------------------------------------------------------------------------------------ scan

  function offersFor(found, source) {
    const base = source.available || {};
    if (found.kind === 'firefox') {
      const has = name => { try { return fs.existsSync(path.join(found.location, name)); } catch { return false; } };
      return { bookmarks: Boolean(base.bookmarks), history: Boolean(base.history), searchEngines: has('search.json.mozlz4'), passwords: has('logins.json') && has('key4.db'), cookies: has('cookies.sqlite'), tabs: has('sessionstore-backups') || has('sessionstore.jsonlz4'), extensions: has('extensions.json'), addresses: false, preferences: false, favorites: false, spaces: false };
    }
    const extra = readerOf('chromium').availability(found.location);
    return { bookmarks: Boolean(base.bookmarks), history: Boolean(base.history), searchEngines: extra.webData || Boolean(base.preferences), passwords: extra.passwords, cookies: extra.cookies, tabs: extra.tabs, extensions: extra.extensions || Boolean(base.extensions), addresses: extra.webData, preferences: Boolean(base.preferences), favorites: Boolean(base.favorites), spaces: Boolean(base.spaces) };
  }

  async function scan() {
    const importer = importerOf(), list = await importer.discoverAsync(), state = stateOf();
    const browsers = new Map();
    for (const source of list) {
      const found = importer.locate(source.id);
      if (!found) continue;
      const offers = offersFor(found, source);
      if (!browsers.has(source.browser)) browsers.set(source.browser, { browser: source.browser, family: found.kind === 'firefox' ? 'firefox' : 'chromium', sources: [] });
      browsers.get(source.browser).sources.push({ id: source.id, name: source.name, ...(source.email ? { email: source.email } : {}), ...(source.picture ? { picture: source.picture } : {}), ...(source.color ? { color: source.color } : {}), offers });
    }
    const aiFound = (() => { try { return { claudeCode: fs.existsSync(path.join(home, '.claude', 'projects')), codex: fs.existsSync(path.join(home, '.codex', 'sessions')) }; } catch { return { claudeCode: false, codex: false }; } })();
    const strawberry = (() => { try { const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming'); return fs.existsSync(path.join(roaming, 'strawberry')) || fs.existsSync(path.join(home, 'Library', 'Application Support', 'strawberry')); } catch { return false; } })();
    return {
      platform,
      browsers: [...browsers.values()],
      profiles: state.browserProfiles.filter(p => !p.private).map(p => ({ id: p.id, name: p.name })),
      activeProfileId: state.activeBrowserProfileId,
      safari: { zip: true },
      ai: aiFound,
      notes: strawberry ? ['Strawberry is installed. It keeps its data in its own format: export bookmarks (HTML) and passwords (CSV) from its settings, then use "Import a file".'] : [],
    };
  }

  // ------------------------------------------------------------------------------------------------ preview

  async function previewSource(sourceId) {
    const importer = importerOf(), found = importer.locate(sourceId);
    if (!found) throw new Error('Choose a browser profile that was found on this PC.');
    const base = importer.preview(sourceId);
    const out = { source: { id: found.id, browser: found.browser, name: found.name }, categories: {} };
    out.categories.bookmarks = { count: base.bookmarks, folders: base.folders, skipped: (base.skipped?.bookmarks?.duplicates || 0) + (base.skipped?.bookmarks?.notWeb || 0) };
    out.categories.history = { count: base.history ?? 0, skipped: (base.skipped?.history?.duplicates || 0) + (base.skipped?.history?.notWeb || 0) };
    if (base.warnings?.length) out.warnings = base.warnings.slice(0, 5);
    if (found.kind === 'firefox') {
      const fx = readerOf('firefox');
      try {
        const logins = JSON.parse(fs.readFileSync(path.join(found.location, 'logins.json'), 'utf8')).logins;
        const count = Array.isArray(logins) ? logins.length : 0;
        out.categories.passwords = { total: count, readable: count, appBound: 0, note: count ? 'Firefox passwords come over when no Primary Password is set. If one is set, Firefox will have to be told it first.' : '' };
      } catch { out.categories.passwords = { total: 0, readable: 0, appBound: 0 }; }
      const cookies = fx.readFirefoxCookies(found.location); out.categories.cookies = { total: cookies.report?.total ?? 0, readable: cookies.report?.readable ?? 0, appBound: 0, skipped: (cookies.report?.skippedContainers || 0) + (cookies.report?.skippedPartitioned || 0) + (cookies.report?.expired || 0) };
      const tabs = fx.readFirefoxSessions(found.location); out.categories.tabs = { count: tabs.report?.tabs ?? 0, pinned: tabs.report?.pinned ?? 0, groups: tabs.report?.groups ?? 0, ...(tabs.ok === false && tabs.note ? { note: tabs.note } : {}) };
      const engines = fx.readFirefoxSearchEngines(found.location); out.categories.searchEngines = { count: engines.report?.userAdded ?? engines.engines?.length ?? 0 };
      const ext = fx.readFirefoxExtensions(found.location); out.categories.extensions = { count: ext.extensions?.length ?? 0, installable: 0, listed: ext.extensions?.length ?? 0, items: (ext.extensions || []).slice(0, 40).map(e => ({ id: e.id, name: e.name, storeUrl: e.storeUrl, installable: false })) };
      return out;
    }
    const cx = readerOf('chromium'), extra = cx.availability(found.location);
    const canOpen = osCrypt.canUnwrap({ platform, unprotect, helper });
    if (extra.passwords) { const p = cx.previewPasswords(found.location); if (!canOpen) p.readable = 0; out.categories.passwords = { total: p.total, readable: p.readable, appBound: p.appBound, unknown: p.unknown, blocked: p.blocked, ...(!canOpen && p.total ? { unavailable: true, note: helperMissingText(found.browser, 'passwords') } : p.appBound ? { note: appBoundText(found.browser, p.appBound, 'passwords') } : {}) }; }
    if (extra.cookies) { const c = cx.previewCookies(found.location); if (!canOpen) c.readable = 0; out.categories.cookies = { total: c.total, readable: c.readable, appBound: c.appBound, ...(!canOpen && c.total ? { unavailable: true, note: helperMissingText(found.browser, 'cookies') } : c.appBound ? { note: appBoundText(found.browser, c.appBound, 'cookies') } : {}) }; }
    if (extra.tabs) { const t = readerOf('readChromiumSessions')(found.location); out.categories.tabs = { count: t.report?.tabs ?? 0, pinned: t.report?.pinned ?? 0, groups: t.report?.groups ?? 0, ...(t.ok === false && t.note ? { note: t.note } : {}) }; }
    if (extra.webData) {
      out.categories.searchEngines = { count: cx.readSearchEngines(found.location).report.imported };
      const addresses = cx.readAddresses(found.location); out.categories.addresses = { count: addresses.report.imported, ...(addresses.report.unsupportedLayout ? { note: 'This browser stores addresses in a newer layout that is not read yet.' } : {}) };
    }
    if (extra.extensions) { const e = cx.readExtensions(found.location, { browser: found.browser }); out.categories.extensions = { count: e.extensions.length, installable: e.report.installable, listed: e.report.listedOnly, items: e.extensions.slice(0, 60).map(x => ({ id: x.id, name: x.name, storeUrl: x.storeUrl, installable: x.installable, source: x.source })) }; }
    if (base.favorites || base.spaces) out.categories.arc = { favorites: base.favorites ?? 0, spaces: base.spaces ?? 0, pinned: base.pinned ?? 0 };
    return out;
  }

  // ------------------------------------------------------------------------------------------------ target profile

  function resolveTarget(target, found, activeProfileId) {
    const state = stateOf();
    const mode = target && target.mode || 'active';
    if (mode === 'profile') {
      const profile = state.browserProfiles.find(p => p.id === target.profileId && !p.private);
      if (!profile) throw new Error('Choose one of your Acira profiles to import into.');
      return profile.id;
    }
    if (mode === 'matching') {
      const label = GENERIC_PROFILE.test(found.name) ? `${found.browser} - ${found.name}` : found.name;
      const wanted = label.trim().slice(0, 80).toLowerCase();
      const same = state.browserProfiles.find(p => !p.private && String(p.name || '').trim().toLowerCase() === wanted);
      if (same) return same.id;
      adapter().dispatch({ type: 'browser.profile.create', name: label.trim().slice(0, 80) });
      const created = stateOf().browserProfiles.find(p => !p.private && String(p.name || '').trim().toLowerCase() === wanted);
      if (!created) throw new Error('A matching Acira profile could not be created.');
      return created.id;
    }
    return activeProfileId;
  }

  // ------------------------------------------------------------------------------------------------ cookies

  const cookieUrl = cookie => `${cookie.secure ? 'https' : 'http'}://${cookie.host.replace(/^\./, '')}${cookie.path || '/'}`;
  async function setCookies(session, cookies) {
    const existing = new Set();
    try { for (const c of await session.cookies.get({})) existing.add(`${(c.domain || '').replace(/^\./, '')}|${c.path}|${c.name}`); } catch { /* treated as none */ }
    const done = [], report = { imported: 0, kept: 0, rejected: 0 };
    for (const cookie of cookies) {
      const key = `${cookie.host.replace(/^\./, '')}|${cookie.path || '/'}|${cookie.name}`;
      if (existing.has(key)) { report.kept++; continue; }
      const prefixed = cookie.name.startsWith('__Host-') || cookie.name.startsWith('__Secure-');
      const details = { url: cookieUrl({ ...cookie, secure: cookie.secure || prefixed }), name: cookie.name, value: cookie.value, path: cookie.path || '/', secure: cookie.secure || prefixed, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite || 'unspecified' };
      // The cookie's own expiry, never a longer one: a persistent cookie keeps the date it had, a session cookie stays a session cookie (it ends when Acira closes, as it would have in the other browser).
      if (cookie.expiresAt > 0) details.expirationDate = cookie.expiresAt;
      if (!cookie.hostOnly && !cookie.name.startsWith('__Host-')) details.domain = cookie.host.startsWith('.') ? cookie.host : '.' + cookie.host;
      if (details.sameSite === 'no_restriction' && !details.secure) details.sameSite = 'unspecified';
      try { await session.cookies.set(details); report.imported++; existing.add(key); done.push([cookie.host, details.path, cookie.name, hash8(cookie.value)]); } catch { report.rejected++; }
    }
    return { report, done };
  }

  async function removeCookies(session, done) {
    let removed = 0;
    for (const [host, cookiePath, name, hash] of done) {
      try {
        const found = (await session.cookies.get({ name })).find(c => (c.domain || '').replace(/^\./, '') === host.replace(/^\./, '') && c.path === cookiePath && hash8(c.value) === hash);
        if (!found) continue;
        await session.cookies.remove(`${found.secure ? 'https' : 'http'}://${found.domain.replace(/^\./, '')}${found.path}`, found.name);
        removed++;
      } catch { /* leave it */ }
    }
    return removed;
  }

  // ------------------------------------------------------------------------------------------------ run

  function passwordMessage(browser, report, saved) {
    if (report.keyProblem === 'helper-unavailable') return helperMissingText(browser, 'passwords');
    const parts = [];
    parts.push(saved.imported ? `${plural(saved.imported, 'password')} saved to your Acira vault.` : 'No new passwords were saved.');
    if (saved.skipped) parts.push(`${saved.skipped} already in your vault or unusable.`);
    if (report.appBound) parts.push(appBoundText(browser, report.appBound, 'passwords'));
    if (report.failed) parts.push(`${plural(report.failed, 'password')} could not be opened with this Windows account.`);
    if (report.keyProblem === 'dpapi-failed' || report.keyProblem === 'no-key') parts.push(`Windows would not give up ${browser}'s key for this account, so none of its passwords could be read.`);
    if (report.keyProblem === 'keychain-denied') parts.push('macOS did not allow access to the browser\'s Safe Storage key, so passwords were not read.');
    return parts.join(' ');
  }

  async function gather(found, cats, ctx) {
    const out = { notes: {} };
    const isFox = found.kind === 'firefox', fx = readerOf('firefox'), cx = readerOf('chromium');
    if (cats.has('passwords')) {
      if (isFox) {
        const res = fx.readFirefoxLogins(found.location, { primaryPassword: ctx.primaryPassword });
        out.passwords = res.ok === false ? { entries: [], report: { total: res.report?.total ?? 0, readable: 0, appBound: 0, failed: 0 }, problem: res.reason, note: res.note } : { entries: res.entries, report: { total: res.report.total, readable: res.report.readable, appBound: 0, failed: res.report.failed, keyProblem: null } };
      } else out.passwords = await cx.readPasswords({ location: found.location, folder: found.folder, browser: found.browser, platform, unprotect, helper, grant: ctx.grant, keychain });
    }
    if (cats.has('cookies')) {
      if (isFox) { const res = fx.readFirefoxCookies(found.location, { now: now() }); out.cookies = { cookies: (res.cookies || []).map(c => ({ ...c, hostOnly: !String(c.host).startsWith('.'), expiresAt: c.expiresAt || 0, wasSession: !c.expiresAt })), report: { total: res.report?.total ?? 0, readable: res.report?.readable ?? 0, appBound: 0, failed: 0, expired: res.report?.expired ?? 0 } }; }
      else out.cookies = await cx.readCookies({ location: found.location, folder: found.folder, browser: found.browser, platform, unprotect, helper, grant: ctx.grant, keychain, now: now() });
    }
    if (cats.has('tabs')) out.tabs = isFox ? fx.readFirefoxSessions(found.location) : readerOf('readChromiumSessions')(found.location);
    if (cats.has('searchEngines')) out.searchEngines = isFox ? fx.readFirefoxSearchEngines(found.location) : cx.readSearchEngines(found.location);
    if (cats.has('extensions')) out.extensions = isFox ? fx.readFirefoxExtensions(found.location) : cx.readExtensions(found.location, { browser: found.browser });
    if (cats.has('addresses') && !isFox) out.addresses = cx.readAddresses(found.location);
    return out;
  }

  async function runSource(sourceId, categories, target, ctx) {
    const importer = importerOf(), found = importer.locate(sourceId);
    if (!found) throw new Error('Choose a browser profile that was found on this PC.');
    const cats = new Set(categories.filter(c => CATEGORIES.includes(c)));
    if (!cats.size) throw new Error('Choose what to import.');
    const state = stateOf(), profileId = resolveTarget(target, found, state.activeBrowserProfileId);
    const data = await gather(found, cats, ctx);
    // "Search engines" brings the other browser's default engine (when Acira offers it: Google, DuckDuckGo, Bing) along with the ones the person added.
    const stateCats = STATE_CATEGORIES.filter(c => cats.has(c) || (c === 'preferences' && cats.has('searchEngines') && found.kind !== 'firefox'));
    const batch = importer.run(sourceId, stateCats, { profileId, extras: { tabs: data.tabs, searchEngines: data.searchEngines && data.searchEngines.engines } });
    const results = batch.results.filter(r => r.status !== 'unavailable' || cats.has(r.category) || (r.category === 'preferences' && cats.has('searchEngines'))).map(r => ({ ...r }));
    const prefs = results.find(r => r.category === 'preferences');
    if (prefs && prefs.status === 'imported') {
      const engine = batch.importedSettings && batch.importedSettings.searchEngine;
      const name = { google: 'Google', duckduckgo: 'DuckDuckGo', bing: 'Bing' }[engine];
      prefs.message = [
        name ? `Default search engine set to ${name}, like ${found.browser}.` : '',
        prefs.unsupportedSearchEngine ? `${found.browser}'s default, ${prefs.unsupportedSearchEngine}, is not one of Acira's search engines, so your default was left alone.` : '',
        batch.importedSettings && Object.hasOwn(batch.importedSettings, 'bookmarksBar') ? 'Bookmarks bar setting copied.' : '',
      ].filter(Boolean).join(' ') || 'Nothing to copy: the other browser records no default search engine.';
    }
    const hubRecord = {};
    // IMP-1: addresses only (never a user name, password or cookie value), kept before the decrypted rows are dropped below
    const passwordOrigins = cats.has('passwords') && data.passwords && Array.isArray(data.passwords.entries) ? data.passwords.entries.map(e => String(e && e.origin || '')).filter(Boolean) : [];
    const cookieHosts = cats.has('cookies') && data.cookies && Array.isArray(data.cookies.cookies) ? data.cookies.cookies.map(c => String(c && c.host || '')).filter(Boolean) : [];
    // saved passwords -> the vault (Windows Hello)
    if (cats.has('passwords') && data.passwords) {
      const p = data.passwords;
      if (p.problem) results.push({ category: 'passwords', status: 'skipped', count: 0, message: p.note || 'These passwords could not be read.', reason: p.problem });
      else if (!p.entries.length) results.push({ category: 'passwords', status: p.report.appBound || p.report.failed || p.report.keyProblem ? 'skipped' : 'imported', count: 0, appBound: p.report.appBound || 0, failed: p.report.failed || 0, message: passwordMessage(found.browser, p.report, { imported: 0, skipped: 0 }) });
      else {
        try {
          if (!vault || typeof vault.savePasswords !== 'function') throw new Error('The password vault is not available.');
          const saved = await vault.savePasswords(profileId, p.entries);
          hubRecord.passwordIds = saved.ids || [];
          results.push({ category: 'passwords', status: 'imported', count: saved.imported, skipped: saved.skipped, appBound: p.report.appBound || 0, failed: p.report.failed || 0, message: passwordMessage(found.browser, p.report, saved) });
        } catch (error) { results.push({ category: 'passwords', status: 'failed', count: 0, appBound: p.report.appBound || 0, error: errorText(error, 'The passwords could not be saved.'), message: errorText(error, 'The passwords could not be saved.') }); }
      }
      p.entries.length = 0;
    }
    // cookies -> this profile's session, never over an existing cookie
    if (cats.has('cookies') && data.cookies) {
      const c = data.cookies;
      try {
        const set = c.cookies.length ? await setCookies(sessionOf(profileId), c.cookies) : { report: { imported: 0, kept: 0, rejected: 0 }, done: [] };
        hubRecord.cookies = set.done;
        const parts = [set.report.imported ? `${plural(set.report.imported, 'cookie')} brought over, so many sites will still know you.` : 'No cookies were brought over.'];
        if (set.report.kept) parts.push(`${set.report.kept} you already had in Acira were kept.`);
        if (c.report.appBound) parts.push(appBoundText(found.browser, c.report.appBound, 'cookies'));
        if (c.report.keyProblem === 'helper-unavailable') parts.push(helperMissingText(found.browser, 'cookies'));
        else if (c.report.keyProblem) parts.push(`Windows would not give up ${found.browser}'s key for this account.`);
        if ((c.cookies || []).some(x => x.wasSession)) parts.push('Session cookies end when you close Acira, as they would have in the other browser.');
        results.push({ category: 'cookies', status: c.report.keyProblem && !set.report.imported ? 'skipped' : 'imported', count: set.report.imported, skipped: set.report.kept + (c.report.expired || 0) + set.report.rejected, appBound: c.report.appBound || 0, message: parts.join(' ') });
      } catch (error) { results.push({ category: 'cookies', status: 'failed', count: 0, error: errorText(error, 'Cookies could not be added.') }); }
      c.cookies.length = 0;
    }
    if (cats.has('extensions') && data.extensions) {
      const items = data.extensions.extensions || [];
      results.push({ category: 'extensions', status: 'listed', count: items.length, installable: items.filter(e => e.installable).length, items: items.slice(0, 60).map(e => ({ id: e.id, name: e.name, storeUrl: e.storeUrl, installable: Boolean(e.installable) })), message: items.length ? `${plural(items.length, 'extension')} found. Install the ones you want from the list.` : 'No extensions of your own were found.' });
    }
    if (cats.has('addresses') && data.addresses) results.push({ category: 'addresses', status: 'listed', count: data.addresses.addresses?.length || 0, message: data.addresses.report.unsupportedLayout ? 'This browser stores addresses in a newer layout that is not read yet.' : `${plural(data.addresses.addresses.length, 'address', 'addresses')} found. Acira does not store addresses yet.` });
    if (cats.has('tabs') && data.tabs && data.tabs.ok === false) { const r = results.find(x => x.category === 'tabs'); const note = data.tabs.note || 'Open tabs could not be read.'; if (r) { r.note = note; r.message = note; } else results.push({ category: 'tabs', status: 'skipped', count: 0, message: note }); }
    if (Object.keys(hubRecord).length) { try { importer.attach(batch.id, { hub: hubRecord }); } catch (error) { log('import attach failed', errorText(error, '')); } }
    // IMP-1 "Sign me in": the sites used most that still need a sign-in (their cookies did not come over). Addresses and counts only.
    let signInSites = [];
    if (cats.has('history') || cats.has('passwords')) {
      try {
        const visits = Array.isArray(stateOf().browsingHistory) ? stateOf().browsingHistory.filter(v => v && v.importBatchId === batch.id) : [];
        signInSites = signInSitesOf({ history: visits, passwordOrigins, cookieHosts });
      } catch (error) { log('sign-in sites failed', errorText(error, '')); }
    }
    return { batchId: batch.id, sourceId, browser: found.browser, name: found.name, profileId, profileName: profileInfo(profileId)?.name || '', results, signInSites };
  }

  async function run(request, ctx = {}) {
    if (running) throw new Error('An import is already running.');
    const ids = Array.isArray(request.sourceIds) ? request.sourceIds.filter(id => typeof id === 'string' && id.length <= 64).slice(0, 40) : [];
    if (!ids.length) throw new Error('Choose a browser profile to import from.');
    const categories = Array.isArray(request.categories) ? request.categories.filter(c => typeof c === 'string') : [];
    running = true;
    // The Windows helper opens another browser's protected values only for the import the person just started: a grant is asked for now (before anything is read), lives at most
    // 20 minutes and is revoked when this import ends, whatever happens.
    const needsOpening = platform === 'win32' && typeof unprotect !== 'function' && ['passwords', 'cookies'].some(c => categories.includes(c));
    const grant = needsOpening ? osCrypt.authorize({ helper }) : null;
    try {
      const batches = [];
      for (const id of ids) {
        try { batches.push(await runSource(id, categories, request.target, { grant, primaryPassword: typeof request.primaryPassword === 'string' ? request.primaryPassword : undefined })); }
        catch (error) { batches.push({ sourceId: id, error: errorText(error, 'That import did not work.'), results: [] }); }
      }
      return { batches };
    } finally { osCrypt.revoke(grant); running = null; }
  }

  // ------------------------------------------------------------------------------------------------ undo

  async function undoEffects(batch) {
    const record = batch && batch.hub;
    if (!record) return {};
    const out = { cookiesRemoved: 0, passwordsRemoved: 0 };
    if (Array.isArray(record.cookies) && record.cookies.length) { try { out.cookiesRemoved = await removeCookies(sessionOf(batch.profileId), record.cookies); } catch { /* the profile is gone */ } }
    if (Array.isArray(record.passwordIds) && record.passwordIds.length && vault && typeof vault.removePasswords === 'function') { try { out.passwordsRemoved = (await vault.removePasswords(batch.profileId, record.passwordIds)).removed; } catch { /* locked or cancelled */ } }
    return out;
  }

  async function undo(request) {
    if (typeof request.batchId !== 'string' || request.batchId.length > 80) throw new Error('Choose an import to undo.');
    const importer = importerOf(), batch = importer.findBatch(request.batchId);
    if (!batch) throw new Error('That import is not part of this window.');
    selfUndo.add(batch.id);
    try {
      const effects = batch.hub && !batch.undoneAt ? await undoEffects(batch) : {};
      const result = importer.undo(request.batchId);
      return { undone: Boolean(result && result.undone), ...effects };
    } finally { selfUndo.delete(batch.id); }
  }

  function listBatches() {
    const importer = importerOf(), state = stateOf();
    const out = [];
    for (const profile of state.browserProfiles) {
      if (profile.private) continue;
      for (const batch of importer.batchesOf ? importer.batchesOf(profile.id) : []) out.push(batch);
    }
    return out;
  }

  function summaryOfBatch(batch) {
    return { id: batch.id, browser: batch.browser, name: batch.name, profileId: batch.profileId, createdAt: batch.createdAt, undone: Boolean(batch.undoneAt), results: (batch.results || []).map(r => ({ category: r.category, status: r.status, count: r.count, skipped: r.skipped })), hasHub: Boolean(batch.hub) };
  }

  // ------------------------------------------------------------------------------------------------ extensions

  async function installExtensions(request, ctx) {
    const ids = (Array.isArray(request.ids) ? request.ids : []).filter(id => typeof id === 'string' && /^[a-p]{32}$/.test(id)).slice(0, 40);
    if (!ids.length) throw new Error('Choose extensions to install.');
    const a = adapter();
    if (typeof a.extensionCommand !== 'function') throw new Error('Installing extensions is not available in this window.');
    const profileId = request.profileId || ctx.profileId || stateOf().activeBrowserProfileId;
    const results = [];
    for (const id of ids) {
      try {
        const listed = await a.extensionCommand({ type: 'install', profileId, extensionId: id });
        if (listed && listed.cancelled) results.push({ id, status: 'cancelled' });
        else results.push({ id, status: 'installed' });
      } catch (error) { results.push({ id, status: 'failed', error: errorText(error, 'Not installed.') }); }
    }
    return { results };
  }

  // ------------------------------------------------------------------------------------------------ Safari export (ZIP) and other files

  async function pickSafari() {
    const a = adapter();
    const dialog = a.electron && a.electron.dialog;
    if (!dialog) throw new Error('Choosing a file is not available here.');
    const picked = await dialog.showOpenDialog(typeof a.window === 'function' ? a.window() : undefined, { title: 'Choose your Safari export (.zip)', properties: ['openFile'], filters: [{ name: 'Safari export', extensions: ['zip', 'html', 'htm'] }] });
    if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { cancelled: true };
    const file = picked.filePaths[0];
    let size = 0;
    try { size = fs.statSync(file).size; } catch { throw new Error('That file could not be read.'); }
    if (size > MAX_ZIP_BYTES) throw new Error('That file is larger than 200 MB.');
    const parsed = readerOf('readSafariExport')(file, { maxBytes: MAX_ZIP_BYTES });
    if (!parsed.ok) return { unreadable: parsed.note || 'This does not look like a Safari export.' };
    if (safariPending) clearTimeout(safariPending.timer);
    const token = crypto.randomBytes(16).toString('hex');
    const timer = setTimeout(() => { if (safariPending && safariPending.token === token) safariPending = null; }, 10 * 60 * 1000);
    timer.unref && timer.unref();
    safariPending = { token, file, parsed, timer };
    const r = parsed.report || {};
    return { token, name: path.basename(file), categories: { bookmarks: { count: r.bookmarks ?? 0 }, history: { count: parsed.history.length }, passwords: { file: Boolean(parsed.passwordsCsv) }, extensions: { count: parsed.extensions.length, items: parsed.extensions.slice(0, 40).map(e => ({ name: e.name, storeUrl: e.storeUrl || '', installable: false })) } }, note: 'Safari does not export open tabs or cookies.' };
  }

  async function runSafari(request) {
    if (!safariPending || safariPending.token !== request.token) throw new Error('Choose the Safari export again.');
    const pending = safariPending, a = adapter(), importer = importerOf(), state = stateOf();
    const profileId = resolveTarget(request.target, { browser: 'Safari', name: 'Safari' }, state.activeBrowserProfileId);
    const cats = new Set((Array.isArray(request.categories) ? request.categories : []).filter(c => ['bookmarks', 'history', 'passwords'].includes(c)));
    if (!cats.size) throw new Error('Choose what to import.');
    const results = [];
    let batchId = null;
    const wantsState = (cats.has('bookmarks') && pending.parsed.bookmarks) || (cats.has('history') && pending.parsed.history.length);
    if (wantsState && typeof importer.importData === 'function') {
      const batch = importer.importData({ key: 'safari-' + hash8(pending.file + ':' + (fs.statSync(pending.file).mtimeMs)), browser: 'Safari', name: path.basename(pending.file), tree: cats.has('bookmarks') ? pending.parsed.bookmarks : null, visits: cats.has('history') ? pending.parsed.history : [], profileId });
      batchId = batch.id;
      results.push(...batch.results);
    }
    if (cats.has('passwords') && pending.parsed.passwordsCsv) {
      try {
        const { parseLogins } = require('../passwords/csv.cjs');
        const parsed = parseLogins(pending.parsed.passwordsCsv.text);
        const saved = await vault.savePasswords(profileId, parsed.entries);
        results.push({ category: 'passwords', status: 'imported', count: saved.imported, skipped: saved.skipped + parsed.skipped, message: `${plural(saved.imported, 'password')} saved to your Acira vault. The export file holds your passwords in plain text: delete it when you are done.` });
        if (batchId) importer.attach(batchId, { hub: { passwordIds: saved.ids || [] } });
      } catch (error) { results.push({ category: 'passwords', status: 'failed', count: 0, error: errorText(error, 'The passwords could not be saved.') }); }
    }
    return { batches: [{ batchId, sourceId: 'safari', browser: 'Safari', name: path.basename(pending.file), profileId, profileName: profileInfo(profileId)?.name || '', results }], file: path.basename(pending.file), canTrash: Boolean(pending.parsed.passwordsCsv) && Boolean(a.electron && a.electron.shell) };
  }

  async function trashSafari(request) {
    if (!safariPending || safariPending.token !== request.token) throw new Error('Choose the Safari export again.');
    const a = adapter(), bin = platform === 'win32' ? 'Recycle Bin' : 'Trash';
    const choice = await a.electron.dialog.showMessageBox(typeof a.window === 'function' ? a.window() : undefined, { type: 'question', title: `Move the export to the ${bin}`, message: `Move the Safari export file to the ${bin}?`, detail: `${path.basename(safariPending.file)} contains your saved passwords in plain text.`, buttons: ['Cancel', `Move to ${bin}`], defaultId: 0, cancelId: 0, noLink: true });
    if (choice.response !== 1) return { fileTrashed: false };
    await a.electron.shell.trashItem(safariPending.file);
    clearTimeout(safariPending.timer);
    safariPending = null;
    return { fileTrashed: true };
  }

  // ------------------------------------------------------------------------------------------------ AI chat history

  function requireStore() { if (!store) throw new Error('Chat history is not available in this build.'); return store; }

  async function handle(request, ctx = {}) {
    const input = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
    switch (input.action) {
      case 'scan': return scan();
      case 'preview': return previewSource(String(input.sourceId || ''));
      case 'run': return run(input, ctx);
      case 'undo': return undo(input);
      case 'batches': return { batches: listBatches().map(summaryOfBatch) };
      case 'extensions.install': return installExtensions(input, ctx);
      case 'safari.pick': return pickSafari();
      case 'safari.run': return runSafari(input);
      case 'safari.trash': return trashSafari(input);
      case 'ai.preview': return readerOf('ai').previewAiHistory({ home, sources: Array.isArray(input.sources) ? input.sources : undefined });
      case 'ai.run': {
        const controller = new AbortController(), key = crypto.randomBytes(8).toString('hex');
        aiRuns.set(key, controller);
        try { return await readerOf('ai').importAiHistory(requireStore(), { home, sources: Array.isArray(input.sources) ? input.sources : undefined, refs: Array.isArray(input.refs) ? input.refs : undefined, signal: controller.signal }); } finally { aiRuns.delete(key); }
      }
      case 'ai.undo': return readerOf('ai').removeImportedChats(requireStore(), String(input.batchId || ''));
      case 'ai.batches': return { batches: readerOf('ai').listImportBatches(requireStore()) };
      case 'ai.cancel': for (const controller of aiRuns.values()) controller.abort(); return { cancelled: true };
      default: throw new Error('Unknown import request.');
    }
  }

  function dispose() { if (safariPending) clearTimeout(safariPending.timer); safariPending = null; for (const controller of aiRuns.values()) controller.abort(); aiRuns.clear(); }

  /** Hooks the browser's own Undo (Settings > Import) now, not at the first scan: after a restart the person may Undo an earlier hub import first, and its cookies and saved logins must go too. False while no window is open yet. */
  function attachUndo() { try { importerOf(); return true; } catch { return false; } }

  return { handle, scan, previewSource, run, undo, installExtensions, dispose, undoEffects, attachUndo };
}

module.exports = { createImportHub, appBoundText, CATEGORIES, STATE_CATEGORIES };
