'use strict';
// The folder a person last uploaded from, per website (a member on Windows and the founder, 26 Nov 2026: "every site should remember on which directory I was when I uploaded something last time").
// Easy Files' "Browse all files…" opens the system window itself and used to name no folder, and Electron then starts such a window in Downloads, so Chromium's own memory was never asked.
//
//   site memory   the folder of the files last picked on that website (its origin, the top page's)
//   last          the folder of the last upload on any website: what a website with no memory of its own (or whose folder is gone) opens
//   neither       no folder is named: the system's own default
//
// Kept per browser profile in upload-folders.json beside download-preferences.json. Folder paths only: never a file name, never page content. A private, Tor or secured page's folders are kept in
// memory only and dropped when its session closes. Forgotten with the person's data: clearing history (all of it or a time range), a site's last history entry, a site's cookies or site data,
// Forget site, and a removed profile. A folder that is gone is only passed over (a drive that comes back is offered again).
const fs = require('node:fs');
const path = require('node:path');

const LIMITS = Object.freeze({ sites: 500, profiles: 64, bytes: 1024 * 1024, path: 4096 });

/** The website an upload belongs to: the top page's origin, for web pages; '' for anything else (a file:, data: or blank page has no website of its own). */
function siteOf(url) {
  try { const parsed = new URL(String(url)); return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : ''; } catch { return ''; }
}
const usableFolder = folder => { try { return path.isAbsolute(folder) && fs.statSync(folder).isDirectory(); } catch { return false; } };

function createUploadFolders({ file, now = Date.now }) {
  const stored = new Map();   // profileId → { sites: Map(origin → {folder, at}), last: {folder, at, origin} | null }
  const secret = new Map();   // the same, for private sessions: memory only
  const goodEntry = entry => entry && typeof entry.folder === 'string' && entry.folder.length <= LIMITS.path && path.isAbsolute(entry.folder) && Number.isFinite(entry.at);
  load();

  function load() {
    let saved = null;
    try { saved = require('./atomic-file.cjs').readJsonFile(file, { maxBytes: LIMITS.bytes }); } catch { saved = null; }
    if (!saved || typeof saved !== 'object' || !saved.profiles || typeof saved.profiles !== 'object' || Array.isArray(saved.profiles)) return;
    for (const [profileId, book] of Object.entries(saved.profiles).slice(0, LIMITS.profiles)) {
      if (!book || typeof book !== 'object') continue;
      const sites = new Map();
      if (book.sites && typeof book.sites === 'object' && !Array.isArray(book.sites)) {
        for (const [origin, entry] of Object.entries(book.sites).slice(-LIMITS.sites)) if (siteOf(origin) === origin && goodEntry(entry)) sites.set(origin, { folder: entry.folder, at: entry.at });
      }
      const last = goodEntry(book.last) ? { folder: book.last.folder, at: book.last.at, origin: typeof book.last.origin === 'string' ? book.last.origin : '' } : null;
      if (sites.size || last) stored.set(profileId, { sites, last });
    }
  }
  function save() {
    try {
      const profiles = {};
      for (const [profileId, book] of stored) profiles[profileId] = { sites: Object.fromEntries(book.sites), last: book.last };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify({ version: 1, profiles }), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    } catch { /* a folder that cannot be saved is only forgotten at the next start */ }
  }
  const newestSite = sites => { let best = null; for (const [origin, entry] of sites) if (!best || entry.at >= best.at) best = { ...entry, origin }; return best; };

  /** Where "Browse all files…" starts for this website: its own folder, else the last upload folder, else '' (name none). */
  function folderFor({ profileId, origin = '', secret: hidden = false }) {
    const book = (hidden ? secret : stored).get(String(profileId || ''));
    if (!book) return '';
    for (const entry of [origin ? book.sites.get(origin) : null, book.last]) if (entry && usableFolder(entry.folder)) return entry.folder;
    return '';
  }
  /** The person picked from `folder` on this website. */
  function remember({ profileId, origin = '', secret: hidden = false }, folder) {
    if (typeof folder !== 'string' || folder.length > LIMITS.path || !usableFolder(folder)) return false;
    const map = hidden ? secret : stored, key = String(profileId || '');
    if (!key) return false;
    let book = map.get(key);
    if (!book) { if (!hidden && map.size >= LIMITS.profiles) return false; map.set(key, book = { sites: new Map(), last: null }); }
    const entry = { folder: path.resolve(folder), at: now() };
    if (origin) {
      book.sites.delete(origin); book.sites.set(origin, entry);
      while (book.sites.size > LIMITS.sites) book.sites.delete(book.sites.keys().next().value);
    }
    book.last = { ...entry, origin };
    if (!hidden) save();
    return true;
  }
  /** Take entries out of one book; the last upload folder then is the newest one left (a forgotten folder is never offered to another website). */
  function strip(book, gone) {
    let changed = false;
    for (const [origin, entry] of [...book.sites]) if (gone(origin, entry)) { book.sites.delete(origin); changed = true; }
    if (book.last && gone(book.last.origin, book.last)) { book.last = newestSite(book.sites); changed = true; }
    return changed;
  }
  function forgetIn(profileId, gone) {
    const key = String(profileId || '');
    for (const map of [stored, secret]) {
      const book = map.get(key);
      if (!book || !strip(book, gone)) continue;
      if (!book.sites.size && !book.last) map.delete(key);
      if (map === stored) save();
    }
  }
  /** One website's memory goes (its cookies or site data, Forget site, the last of its history). */
  const forgetOrigin = (profileId, origin) => { if (origin) forgetIn(profileId, site => site === origin); };
  /** A profile's memory goes: all of it, or what was remembered since `since`. */
  function forgetProfile(profileId, { since = 0 } = {}) {
    const key = String(profileId || '');
    if (since > 0) return forgetIn(key, (_site, entry) => entry.at >= since);
    secret.delete(key);
    if (stored.delete(key)) save();
  }
  /** A private session closed. */
  const forgetSecret = profileId => { secret.delete(String(profileId || '')); };

  /** The history changed because the person (or the History page, the address bar) took entries out of it. `before` and `after` are the browser's state around the action. */
  function historyDeleted(before, after, action) {
    if (action?.type === 'history.clear') return forgetProfile(before.activeBrowserProfileId, { since: Number(action.since) || 0 });
    if (action?.type !== 'history.delete' && action?.type !== 'history.remove') return;
    const kept = new Set((after.browsingHistory || []).map(visit => visit.id)), gone = new Map();
    for (const visit of before.browsingHistory || []) {
      if (kept.has(visit.id)) continue;
      const profileId = visit.browserProfileId || before.activeBrowserProfileId, origin = siteOf(visit.url);
      if (origin) gone.set(profileId + '\n' + origin, [profileId, origin]);
    }
    for (const [profileId, origin] of gone.values()) {
      const left = (after.browsingHistory || []).some(visit => (visit.browserProfileId || after.activeBrowserProfileId) === profileId && (visit.url === origin || String(visit.url).startsWith(origin + '/')));
      if (!left) forgetOrigin(profileId, origin);
    }
  }
  return { folderFor, remember, forgetOrigin, forgetProfile, forgetSecret, historyDeleted };
}

module.exports = { createUploadFolders, siteOf, LIMITS };
