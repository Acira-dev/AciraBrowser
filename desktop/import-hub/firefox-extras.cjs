'use strict'; // SPDX-License-Identifier: AGPL-3.0-only
// Everything the places.sqlite importer (browser-services/import-firefox.cjs) does not cover, for Firefox AND Zen profile folders (Zen keeps Firefox's
// profile format): open tabs / pinned tabs / tab groups, cookies, saved logins, user-added search engines and installed extensions.
// Every reader takes the PROFILE FOLDER, returns plain data plus a `report` of counts, and never throws for expected problems (missing, locked, truncated,
// hostile or simply different files only yield { ok:false, note } or an empty result). SQLite databases are read through private snapshot copies
// (import-snapshot.cjs, the hub's own), other files through a private copy as well, so this works while the browser is running.
//
// Formats, and how each was established (details in .scratch/builders/I5-C.md):
//   * mozlz4 (session files, search.json.mozlz4): public LZ4 block format + Mozilla's header, see mozlz4.cjs.
//   * sessionstore: windows[].tabs[] {entries[], index (1-based), pinned, groupId, hidden, userContextId}, windows[].groups[] {id,name,color,collapsed}:
//     read from Firefox's TabState / TabGroupState sources. Zen: zen-sessions.jsonlz4 holds {spaces, tabs, groups, folders}; Zen's SessionStore patch
//     adds zenEssential / zenWorkspace / zenSyncId / zenIsEmpty to ordinary tab state (read from the zen-browser/desktop sources; the exact shape of Zen
//     folder objects is partly ASSUMED and handled tolerantly).
//   * cookies.sqlite moz_cookies: schema and units read from netwerk/cookie/CookiePersistentStorage.cpp (expiry is MILLISECONDS since schema 16, seconds
//     before; the magnitude decides) and nsICookie.idl (sameSite 0 none, 1 lax, 2 strict, 256 unset).
//   * key4.db + logins.json: NSS PBE as documented by the public firepwd reimplementation (cross-checked with the NSS source it cites): see readFirefoxLogins.
//   * search.json.mozlz4 / extensions.json: Firefox's SearchEngine / XPIDatabase sources.

const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { tryDecompressMozLz4 } = require('./mozlz4.cjs');
const { readDatabase, copyShared, removeCopy } = require('./import-snapshot.cjs');

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024 * 1024;
const MAX_TABS = 50_000;
const MAX_WINDOWS = 2048;
const MAX_GROUPS = 8192;
const MAX_COOKIES = 500_000;
const MAX_LOGINS = 100_000;
const MAX_ENGINES = 2_000;
const MAX_EXTENSIONS = 5_000;
const MAX_URL_LENGTH = 8192;
const MAX_TITLE_LENGTH = 2048;
const MAX_FILES_TRIED = 3;

// ---- small shared helpers ------------------------------------------------------------------------------------------------------------------
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, limit) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, limit);
const toNumber = (value, fallback = 0) => {
  if (typeof value === 'bigint') return Number(value);
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
};

/** http(s) addresses only; embedded user:password@ credentials are stripped (same as the Chromium session reader), never imported. */
function webURL(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.username = '';
    url.password = '';
    return url.href;
  } catch {
    return null;
  }
}

/** Copies `file` to a private temp folder (the browser may hold it open or be rewriting it), reads the copy, removes it. null if unreadable. */
function readFileSnapshot(file, maxBytes = MAX_FILE_BYTES) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let directory = null;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile()) return null;
      if (stat.size > maxBytes) return { tooLarge: true };
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-ffx-'));
      const copy = path.join(directory, 'file');
      copyShared(file, copy);
      const buffer = fs.readFileSync(copy);
      if (buffer.length > maxBytes) return { tooLarge: true };
      return { buffer };
    } catch { /* tried once more: the browser may have been writing */ } finally {
      if (directory) removeCopy(directory);
    }
  }
  return null;
}

function parseJsonBuffer(buffer) {
  try { return JSON.parse(buffer.toString('utf8').replace(/^﻿/, '')); } catch { return undefined; }
}

/** JSON file in the profile -> { json } | { missing:true } | { unreadable:true, tooLarge? }. */
function readJsonFile(file) {
  if (!fs.existsSync(file)) return { missing: true };
  const snapshot = readFileSnapshot(file, MAX_JSON_BYTES);
  if (!snapshot) return { unreadable: true };
  if (snapshot.tooLarge) return { unreadable: true, tooLarge: true };
  const json = parseJsonBuffer(snapshot.buffer);
  return json === undefined ? { unreadable: true } : { json };
}

function readMozLz4Json(file) {
  if (!fs.existsSync(file)) return { missing: true };
  const snapshot = readFileSnapshot(file, MAX_FILE_BYTES);
  if (!snapshot) return { unreadable: true };
  if (snapshot.tooLarge) return { unreadable: true, tooLarge: true };
  const raw = tryDecompressMozLz4(snapshot.buffer);
  if (!raw) return { unreadable: true };
  const json = parseJsonBuffer(raw);
  return json === undefined ? { unreadable: true } : { json };
}

const profileFolder = (location) => (typeof location === 'string' && location ? location : null);

// ==== 1. open tabs, pinned tabs, tab groups ===============================================================================================================

const SESSION_FILES = [
  ['sessionstore-backups', 'recovery.jsonlz4'],
  ['sessionstore.jsonlz4'],
  ['sessionstore-backups', 'previous.jsonlz4'],
  ['sessionstore-backups', 'recovery.baklz4'],
];
const ZEN_SESSION_FILE = 'zen-sessions.jsonlz4';
const normalizeColor = (color) => (typeof color === 'string' && color ? (color.toLowerCase() === 'gray' ? 'grey' : color.toLowerCase().slice(0, 32)) : 'grey');

function emptySessionReport(extra = {}) {
  return { files: [], windows: 0, tabs: 0, pinned: 0, groups: 0, skippedNotWeb: 0, skippedOther: 0, ...extra };
}

/** The tab's current history entry (index is 1-based and may point past the end of a truncated entry list). */
function currentEntry(tab) {
  const entries = Array.isArray(tab.entries) ? tab.entries : [];
  if (!entries.length) return null;
  const index = Math.min(Math.max(Math.trunc(toNumber(tab.index, entries.length)) || entries.length, 1), entries.length);
  return isObject(entries[index - 1]) ? entries[index - 1] : null;
}

/** groups: Firefox windows[].groups plus (Zen) the sidebar's groups and folders. -> Map(key -> {key,name,color,collapsed,...}) */
function collectGroups(into, list, kind) {
  if (!Array.isArray(list)) return;
  for (const group of list) {
    if (into.size >= MAX_GROUPS) return;
    if (!isObject(group) || group.id === undefined || group.id === null) continue;
    const key = String(group.id).slice(0, 128);
    const previous = into.get(key);
    const entry = previous || { key, name: '', color: 'grey', collapsed: false };
    const name = clip(group.name ?? group.label ?? '', 256);
    if (name) entry.name = name;
    if (group.color) entry.color = normalizeColor(group.color);
    if (typeof group.collapsed === 'boolean') entry.collapsed = group.collapsed;
    if (kind === 'folder' || group.isZenFolder === true) entry.kind = 'folder';
    const parent = group.parentId ?? group.parentGroupId;
    if (parent !== undefined && parent !== null && parent !== '') entry.parentKey = String(parent).slice(0, 128);
    const space = group.workspaceId ?? group.zenWorkspace;
    if (typeof space === 'string' && space) entry.spaceKey = space.slice(0, 128);
    into.set(key, entry);
  }
}

/** One window's tabs. `selectedIndex` is the 1-based selected tab (Firefox windows[].selected). */
function windowTabs(window, groupMap, spaceNames, counters, seenSyncIds, skipSyncIds) {
  const tabs = [];
  const list = Array.isArray(window.tabs) ? window.tabs : [];
  const selected = Math.trunc(toNumber(window.selected, 0));
  list.forEach((tab, position) => {
    if (counters.tabs >= MAX_TABS || !isObject(tab)) return;
    const syncId = typeof tab.zenSyncId === 'string' && tab.zenSyncId ? tab.zenSyncId : null;
    if (syncId && skipSyncIds?.has(syncId)) return;
    if (tab.zenIsEmpty === true) { counters.skippedOther++; return; }
    const entry = currentEntry(tab);
    const url = webURL(entry?.url) || webURL(tab.userTypedValue) ;
    if (!url) {
      if (entry || tab.userTypedValue) counters.skippedNotWeb++; else counters.skippedOther++;
      return;
    }
    const essential = tab.zenEssential === true;
    const groupId = tab.groupId === undefined || tab.groupId === null ? null : String(tab.groupId).slice(0, 128);
    const record = {
      url,
      title: clip(entry?.title, MAX_TITLE_LENGTH) || url,
      pinned: tab.pinned === true || essential,
      groupKey: groupId !== null && groupMap.has(groupId) ? groupId : null,
      active: selected === position + 1, // Zen's _zenIsActiveTab is "the open tab of each space", not the window's selected tab
      index: position,
    };
    if (essential) { record.essential = true; counters.essentials++; }
    if (typeof tab.zenWorkspace === 'string' && tab.zenWorkspace) {
      record.spaceKey = tab.zenWorkspace.slice(0, 128);
      if (spaceNames.has(record.spaceKey)) record.spaceName = spaceNames.get(record.spaceKey);
    }
    if (toNumber(tab.userContextId, 0) !== 0) counters.containerTabs++;
    if (syncId) seenSyncIds?.add(syncId);
    tabs.push(record);
    counters.tabs++;
    if (record.pinned) counters.pinned++;
  });
  return tabs;
}

function newCounters() { return { tabs: 0, pinned: 0, skippedNotWeb: 0, skippedOther: 0, containerTabs: 0, essentials: 0 }; }

/** A parsed recovery.jsonlz4 / sessionstore.jsonlz4 -> { windows, groups, counters } (private windows are not read). */
function parseFirefoxSessionState(state, zenSidebar) {
  const counters = newCounters();
  const groupMap = new Map();
  const spaceNames = new Map();
  const spaces = [];
  const collectSpaces = (list) => {
    for (const space of Array.isArray(list) ? list : []) {
      if (!isObject(space) || typeof space.uuid !== 'string' || spaceNames.has(space.uuid)) continue;
      const name = clip(space.name, 256) || 'Space';
      spaceNames.set(space.uuid, name);
      spaces.push({ key: space.uuid.slice(0, 128), name, ...(typeof space.icon === 'string' && space.icon ? { icon: clip(space.icon, 64) } : {}) });
    }
  };
  if (zenSidebar) {
    collectSpaces(zenSidebar.spaces);
    collectGroups(groupMap, zenSidebar.groups, 'group');
    collectGroups(groupMap, zenSidebar.folders, 'folder');
  }
  const windows = [];
  const states = Array.isArray(state?.windows) ? state.windows : [];
  for (const window of states.slice(0, MAX_WINDOWS)) {
    if (!isObject(window) || window.isPrivate === true) continue;
    collectGroups(groupMap, window.groups, 'group');
    collectGroups(groupMap, window.folders, 'folder'); // Zen keeps its spaces and folders in the window state too
    collectSpaces(window.spaces);
  }
  const seenSyncIds = new Set();
  for (const window of states.slice(0, MAX_WINDOWS)) {
    if (!isObject(window) || window.isPrivate === true) continue;
    const tabs = windowTabs(window, groupMap, spaceNames, counters, seenSyncIds, null);
    if (tabs.length) windows.push({ id: windows.length + 1, tabs });
  }
  // Zen only: the pinned / essential tabs that live in the sidebar file but not in the window state (matched by zenSyncId, then by address).
  if (zenSidebar && Array.isArray(zenSidebar.tabs)) {
    const knownUrls = new Set(windows.flatMap((w) => w.tabs.map((t) => t.url)));
    const extra = zenSidebar.tabs.filter((tab) => isObject(tab) && (tab.pinned === true || tab.zenEssential === true) && !(typeof tab.zenSyncId === 'string' && seenSyncIds.has(tab.zenSyncId)));
    const filtered = extra.filter((tab) => { const url = webURL(currentEntry(tab)?.url); return !url || !knownUrls.has(url); });
    if (filtered.length) {
      const tabs = windowTabs({ tabs: filtered }, groupMap, spaceNames, counters, seenSyncIds, null);
      if (tabs.length) windows.push({ id: windows.length + 1, tabs });
    }
  }
  const usedKeys = new Set(windows.flatMap((w) => w.tabs.map((t) => t.groupKey).filter(Boolean)));
  // Groups that hold at least one imported tab, plus empty groups and folders that have a name (a named, empty group is still worth keeping).
  const groups = [...groupMap.values()].filter((group) => usedKeys.has(group.key) || group.name);
  return { windows, groups, spaces, counters };
}

/**
 * readFirefoxSessions(profileFolder) -> { ok, note?, windows:[{ id, tabs:[{ url, title, pinned, groupKey|null, active, index }] }],
 *   groups:[{ key, name, color, collapsed }], spaces:[{ key, name, icon? }], report:{ files, windows, tabs, pinned, groups, skippedNotWeb, skippedOther, source, ... } }
 * Same shape as chromium-sessions.cjs (`color` uses Chromium's names: Firefox's "gray" is reported as "grey"). Only http/https tabs are kept. Extras that exist only
 * for Zen: tab.essential / tab.spaceKey / tab.spaceName, group.kind ('folder') / group.parentKey / group.spaceKey, and `spaces`. The newest of recovery.jsonlz4,
 * sessionstore.jsonlz4, previous.jsonlz4 and recovery.baklz4 that holds at least one open web tab wins.
 */
function readFirefoxSessions(location) {
  const fail = (note, extra = {}) => ({ ok: false, note, windows: [], groups: [], spaces: [], report: emptySessionReport(extra) });
  try {
    const folder = profileFolder(location);
    if (!folder) return fail('No profile folder was given.');
    const candidates = [];
    for (const parts of SESSION_FILES) {
      const file = path.join(folder, ...parts);
      try { const stat = fs.statSync(file); if (stat.isFile()) candidates.push({ file, name: parts.join('/'), mtime: stat.mtimeMs }); } catch { /* absent */ }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    let zenSidebar = null;
    const zen = readMozLz4Json(path.join(folder, ZEN_SESSION_FILE));
    if (zen.json && isObject(zen.json)) zenSidebar = zen.json;
    if (!candidates.length && !zenSidebar) {
      return fail(zen.unreadable ? 'The Zen session file could not be read.' : 'No session files were found in this profile.', zen.unreadable ? { unreadable: true } : {});
    }
    const readNames = [];
    let firstParsed = null, unreadable = false;
    for (const candidate of candidates.slice(0, MAX_FILES_TRIED)) {
      const result = readMozLz4Json(candidate.file);
      if (!result.json) { unreadable = true; continue; }
      readNames.push(candidate.name);
      const parsed = parseFirefoxSessionState(result.json, zenSidebar);
      if (!firstParsed) firstParsed = { parsed, name: candidate.name };
      if (parsed.counters.tabs > 0) return finishSession(parsed, readNames, candidate.name, zenSidebar ? ZEN_SESSION_FILE : null, candidate.name === firstParsed.name ? '' : `Used ${candidate.name}: the newer session file had no open web tabs.`);
    }
    if (!firstParsed && zenSidebar) {
      const parsed = parseFirefoxSessionState({ windows: [{ tabs: Array.isArray(zenSidebar.tabs) ? zenSidebar.tabs : [] }] }, zenSidebar);
      readNames.push(ZEN_SESSION_FILE);
      return finishSession(parsed, readNames, ZEN_SESSION_FILE, null, parsed.counters.tabs ? '' : 'The Zen session has no open web tabs.');
    }
    if (firstParsed) return finishSession(firstParsed.parsed, readNames, firstParsed.name, zenSidebar ? ZEN_SESSION_FILE : null, 'The session has no open web tabs.');
    return fail(unreadable ? 'The session file could not be read.' : 'No session file could be read.', { files: readNames, ...(unreadable ? { unreadable: true } : {}) });
  } catch {
    return fail('The session files could not be read.', { unreadable: true });
  }
}

function finishSession(parsed, files, source, zenFile, note) {
  const { windows, groups, spaces, counters } = parsed;
  const report = {
    files: zenFile ? [...files, zenFile] : files,
    windows: windows.length, tabs: counters.tabs, pinned: counters.pinned, groups: groups.length,
    skippedNotWeb: counters.skippedNotWeb, skippedOther: counters.skippedOther, source,
    ...(counters.containerTabs ? { containerTabs: counters.containerTabs } : {}),
    ...(counters.essentials ? { essentials: counters.essentials } : {}),
    ...(spaces.length ? { spaces: spaces.length } : {}),
  };
  const result = { ok: true, windows, groups, spaces, report };
  if (note) result.note = note;
  return result;
}

// ==== 2. cookies ==========================================================================================================================================

const SAME_SITE = new Map([[0, 'no_restriction'], [1, 'lax'], [2, 'strict']]); // nsICookie: NONE 0, LAX 1, STRICT 2, UNSET 256 (anything else = unspecified)

/** originAttributes is a "^key=value&key=value" string: container tabs carry userContextId, private windows privateBrowsingId, partitioned (dFPI) cookies partitionKey. */
function parseOriginAttributes(value) {
  const attributes = {};
  const text = String(value ?? '').replace(/^\^/, '');
  if (!text) return attributes;
  for (const pair of text.split('&')) {
    const at = pair.indexOf('=');
    if (at > 0) attributes[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return attributes;
}

/** expiry: milliseconds since Firefox's schema 16, seconds before. Anything beyond year ~5138 as seconds can only be milliseconds. Returns unix seconds, 0 = session. */
function expiryToSeconds(raw) {
  const number = toNumber(raw, 0);
  if (!(number > 0)) return 0;
  return Math.floor(number > 1e11 ? number / 1000 : number);
}

/**
 * readFirefoxCookies(profileFolder) -> { ok, note?, cookies:[{ host, name, value, path, expiresAt (unix seconds, 0 = session), secure, httpOnly,
 *   sameSite:'unspecified'|'no_restriction'|'lax'|'strict' }], report:{ total, readable, skippedContainers, skippedPartitioned, expired, invalid } }
 * Firefox keeps cookies in plain text. Container (userContextId != 0) and private-browsing cookies are skipped and counted in skippedContainers, partitioned
 * (third-party state-partitioned) ones in skippedPartitioned: importing them as ordinary cookies would put them in the wrong place. Expired cookies are dropped.
 */
function readFirefoxCookies(location, options = {}) {
  const report = { total: 0, readable: 0, skippedContainers: 0, skippedPartitioned: 0, expired: 0, invalid: 0 };
  const fail = (note) => ({ ok: false, note, cookies: [], report });
  try {
    const folder = profileFolder(location);
    if (!folder) return fail('No profile folder was given.');
    if (!fs.existsSync(path.join(folder, 'cookies.sqlite'))) return fail('No cookie database was found in this profile.');
    const now = Math.floor((typeof options.now === 'number' ? options.now : Date.now()) / 1000);
    const cookies = readDatabase(folder, 'cookies.sqlite', (database) => {
      const have = new Set(database.prepare('PRAGMA table_info(moz_cookies)').all().map((column) => String(column.name)));
      for (const needed of ['name', 'value', 'host', 'path', 'expiry']) if (!have.has(needed)) throw new Error('unexpected cookie schema');
      const column = (name, fallback) => (have.has(name) ? name : fallback + ' AS ' + name);
      const select = database.prepare(`SELECT ${column('originAttributes', "''")}, name, value, host, path, expiry, ${column('isSecure', '0')}, ${column('isHttpOnly', '0')}, ${column('sameSite', '256')} FROM moz_cookies LIMIT ${MAX_COOKIES}`);
      select.setReadBigInts(true);
      const out = [];
      for (const row of select.all()) {
        report.total++;
        const attributes = parseOriginAttributes(row.originAttributes);
        if ((attributes.userContextId && toNumber(attributes.userContextId) !== 0) || (attributes.privateBrowsingId && toNumber(attributes.privateBrowsingId) !== 0)) { report.skippedContainers++; continue; }
        if (attributes.partitionKey) { report.skippedPartitioned++; continue; }
        const name = typeof row.name === 'string' ? row.name : '';
        const host = typeof row.host === 'string' ? row.host.trim() : '';
        if (!name || !host || name.length > 4096 || host.length > 512 || /[\u0000-\u001f\u007f]/.test(name) || /[\u0000-\u001f\u007f\s]/.test(host)) { report.invalid++; continue; }
        const expiresAt = expiryToSeconds(row.expiry);
        if (expiresAt !== 0 && expiresAt <= now) { report.expired++; continue; }
        const value = typeof row.value === 'string' ? row.value : '';
        if (value.length > 8192) { report.invalid++; continue; }
        out.push({
          host, name, value, path: typeof row.path === 'string' && row.path ? row.path.slice(0, 2048) : '/', expiresAt,
          secure: toNumber(row.isSecure) !== 0, httpOnly: toNumber(row.isHttpOnly) !== 0,
          sameSite: SAME_SITE.get(toNumber(row.sameSite, 256)) || 'unspecified',
        });
      }
      return out;
    });
    report.readable = cookies.length;
    return { ok: true, cookies, report };
  } catch {
    return fail('The cookie database could not be read.');
  }
}

// ==== 3. saved logins (key4.db + logins.json) ==============================================================================================================
//
// logins.json: { logins:[{ hostname, httpRealm|null, formSubmitURL, encryptedUsername, encryptedPassword (base64 DER), timeCreated, timeLastUsed, ... }] }.
// key4.db (an NSS SQLite key database):
//   metaData WHERE id='password': item1 = global salt, item2 = DER of the encrypted "password-check" value;
//   nssPrivate: a11 = DER of the encrypted private key (the key that encrypts logins.json), a102 = its key id (usually f8000000000000000000000000000001).
// Both a PBE structure: SEQUENCE{ SEQUENCE{ OID, params }, OCTET STRING ciphertext } with one of two algorithms:
//   1.2.840.113549.1.12.5.1.3 pbeWithSha1AndTripleDES-CBC (NSS "legacy"; Firefox before ~60): params SEQUENCE{ OCTET entrySalt, INTEGER iterations }:
//     hp = H(globalSalt || password) [H = SHA-1; SHA-384 when the global salt is 48 bytes, see passwordKey]; pes = entrySalt zero-padded to 20; chp = SHA1(hp || entrySalt); k1 = HMAC-SHA1(chp, pes || entrySalt);
//     tk = HMAC-SHA1(chp, pes); k2 = HMAC-SHA1(chp, tk || entrySalt); key = (k1||k2)[0..24), iv = (k1||k2)[-8..]; 3DES-CBC.
//   1.2.840.113549.1.5.13 PBES2: params SEQUENCE{ SEQUENCE{ OID pbkdf2, SEQUENCE{ OCTET salt, INTEGER iterations, INTEGER keyLength, SEQUENCE{ OID hmacWithSHA256 } } },
//     SEQUENCE{ OID aes256-CBC, OCTET iv } }: key = PBKDF2-HMAC-SHA256(H(globalSalt || password), salt, iterations, 32); NSS stores the 16 byte IV as
//     a 14 byte OCTET STRING whose two missing leading bytes are 0x04 0x0e (a quirk of how NSS wrote the parameter), so iv = 04 0e || stored.
// The password check decrypts to "password-check" (PKCS#7 padded); that is how a Primary Password is detected. A login value is SEQUENCE{ OCTET keyId,
// SEQUENCE{ OID des-ede3-cbc | aes256-CBC, OCTET iv }, OCTET ciphertext }, decrypted with the key from a11 (24 bytes 3DES / 32 bytes AES-256) and unpadded.

const OID = Object.freeze({
  PBE_SHA1_3DES: '1.2.840.113549.1.12.5.1.3', PBES2: '1.2.840.113549.1.5.13', PBKDF2: '1.2.840.113549.1.5.12',
  HMAC_SHA1: '1.2.840.113549.2.7', HMAC_SHA256: '1.2.840.113549.2.9', HMAC_SHA384: '1.2.840.113549.2.10', HMAC_SHA512: '1.2.840.113549.2.11',
  DES_EDE3_CBC: '1.2.840.113549.3.7', AES128_CBC: '2.16.840.1.101.3.4.1.2', AES256_CBC: '2.16.840.1.101.3.4.1.42',
});
const PRF = new Map([[OID.HMAC_SHA1, 'sha1'], [OID.HMAC_SHA256, 'sha256'], [OID.HMAC_SHA384, 'sha384'], [OID.HMAC_SHA512, 'sha512']]);
const LOGIN_CIPHERS = new Map([[OID.DES_EDE3_CBC, ['des-ede3-cbc', 24, 8]], [OID.AES256_CBC, ['aes-256-cbc', 32, 16]], [OID.AES128_CBC, ['aes-128-cbc', 16, 16]]]);
const MAX_PBKDF2_ITERATIONS = 5_000_000;
const MAX_DER_DEPTH = 8;

class DerError extends Error {}
const derBad = () => { throw new DerError('bad DER'); };

/** Minimal DER reader (single-byte tags, definite lengths): constructed values are parsed into `children`. Every read is bounds-checked. */
function parseDer(buffer, depth = 0) {
  const nodes = [];
  let position = 0;
  while (position < buffer.length) {
    if (position + 2 > buffer.length) derBad();
    const tag = buffer[position];
    if ((tag & 0x1f) === 0x1f) derBad();
    let length = buffer[position + 1];
    let start = position + 2;
    if (length & 0x80) {
      const count = length & 0x7f;
      if (count === 0 || count > 4 || start + count > buffer.length) derBad();
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + buffer[start++];
    }
    if (start + length > buffer.length) derBad();
    const value = buffer.subarray(start, start + length);
    const node = { tag, value };
    if (tag & 0x20) {
      if (depth >= MAX_DER_DEPTH) derBad();
      node.children = parseDer(value, depth + 1);
    }
    nodes.push(node);
    position = start + length;
  }
  return nodes;
}

function derOid(node) {
  if (!node || node.tag !== 0x06 || !node.value.length) derBad();
  const bytes = node.value;
  const parts = [Math.floor(bytes[0] / 40), bytes[0] % 40];
  let acc = 0;
  for (let i = 1; i < bytes.length; i++) {
    acc = acc * 128 + (bytes[i] & 0x7f);
    if (!(bytes[i] & 0x80)) { parts.push(acc); acc = 0; }
  }
  return parts.join('.');
}
const derInt = (node) => {
  if (!node || node.tag !== 0x02 || !node.value.length || node.value.length > 6) derBad();
  let value = 0;
  for (const byte of node.value) value = value * 256 + byte;
  return value;
};
const derOctets = (node) => { if (!node || node.tag !== 0x04) derBad(); return node.value; };
const derSeq = (node) => { if (!node || node.tag !== 0x30 || !node.children) derBad(); return node.children; };
const sha1 = (...parts) => crypto.createHash('sha1').update(Buffer.concat(parts)).digest();
/** NSS sftkdb_passwordToKey: H(globalSalt || password), where H is SHA-384 when the global salt is 48 bytes (recent NSS, set whenever a Primary Password is
 *  non-empty) and SHA-1 for the 20 byte salt (older NSS, and always for the empty password). Found by reading lib/softoken/sftkpwd.c and confirmed on a
 *  profile written by Zen 1.24 with a Primary Password set. */
const passwordKey = (globalSalt, password) => crypto.createHash(globalSalt.length === 48 ? 'sha384' : 'sha1').update(Buffer.concat([globalSalt, password])).digest();
const hmacSha1 = (key, ...parts) => crypto.createHmac('sha1', key).update(Buffer.concat(parts)).digest();

function decryptCbc(algorithm, key, iv, data) {
  const decipher = crypto.createDecipheriv(algorithm, key, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** Decrypts an NSS PBE structure (item2 / a11). `password` is a Buffer. Returns the (unpadded) plaintext, or throws (wrong password => bad padding / bad structure). */
function decryptPbe(der, password, globalSalt) {
  const top = derSeq(parseDer(der)[0]);
  const algorithm = derSeq(top[0]);
  const ciphertext = derOctets(top[1]);
  const oid = derOid(algorithm[0]);
  const params = derSeq(algorithm[1]);
  if (oid === OID.PBE_SHA1_3DES) {
    const entrySalt = derOctets(params[0]);
    if (entrySalt.length < 1 || entrySalt.length > 20) derBad();
    const hp = passwordKey(globalSalt, password);
    const pes = Buffer.concat([entrySalt, Buffer.alloc(20 - entrySalt.length)]);
    const chp = sha1(hp, entrySalt);
    const k1 = hmacSha1(chp, pes, entrySalt);
    const tk = hmacSha1(chp, pes);
    const k2 = hmacSha1(chp, tk, entrySalt);
    const k = Buffer.concat([k1, k2]);
    return decryptCbc('des-ede3-cbc', k.subarray(0, 24), k.subarray(k.length - 8), ciphertext);
  }
  if (oid === OID.PBES2) {
    const kdf = derSeq(params[0]);
    if (derOid(kdf[0]) !== OID.PBKDF2) derBad();
    const kdfParams = derSeq(kdf[1]);
    const salt = derOctets(kdfParams[0]);
    const iterations = derInt(kdfParams[1]);
    if (iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) derBad();
    let next = 2, keyLength = 0, prf = 'sha1';
    if (kdfParams[next]?.tag === 0x02) keyLength = derInt(kdfParams[next++]);
    if (kdfParams[next]?.tag === 0x30) {
      const prfName = PRF.get(derOid(derSeq(kdfParams[next])[0]));
      if (!prfName) derBad();
      prf = prfName;
    }
    const cipher = derSeq(params[1]);
    const cipherOid = derOid(cipher[0]);
    const spec = LOGIN_CIPHERS.get(cipherOid);
    if (!spec || cipherOid === OID.DES_EDE3_CBC) derBad();
    const [algorithmName, keyBytes] = spec;
    if (keyLength && keyLength !== keyBytes) derBad();
    const stored = derOctets(cipher[1]);
    const iv = stored.length === 16 ? stored : stored.length === 14 ? Buffer.concat([Buffer.from([0x04, 0x0e]), stored]) : derBad();
    const key = crypto.pbkdf2Sync(passwordKey(globalSalt, password), salt, iterations, keyBytes, prf);
    return decryptCbc(algorithmName, key, iv, ciphertext);
  }
  return derBad();
}

/** Reads key4.db -> { globalSalt, check (DER), keys:[{ id (hex), der }] } or a reason. */
function readKeyDatabase(folder) {
  const key4 = path.join(folder, 'key4.db');
  if (!fs.existsSync(key4)) return { reason: fs.existsSync(path.join(folder, 'key3.db')) ? 'unsupported-key-format' : 'no-key-database' };
  try {
    return readDatabase(folder, 'key4.db', (database) => {
      const meta = database.prepare("SELECT item1, item2 FROM metaData WHERE id = 'password'").get();
      if (!meta || !meta.item1 || !meta.item2) return { reason: 'corrupt-key-database' };
      const keys = [];
      for (const row of database.prepare('SELECT a11, a102 FROM nssPrivate').all()) {
        if (row.a11) keys.push({ id: row.a102 ? Buffer.from(row.a102).toString('hex') : '', der: Buffer.from(row.a11) });
      }
      return { globalSalt: Buffer.from(meta.item1), check: Buffer.from(meta.item2), keys };
    });
  } catch {
    return { reason: 'corrupt-key-database' };
  }
}

function passwordCheckPasses(key, password) {
  try { return decryptPbe(key.check, password, key.globalSalt).toString('latin1') === 'password-check'; } catch { return false; }
}

/** SEQUENCE{ OCTET keyId, SEQUENCE{ OID, OCTET iv }, OCTET ciphertext } (base64) -> { keyId (hex), cipher, iv, ciphertext }. */
function decodeLoginValue(base64) {
  if (typeof base64 !== 'string' || !base64 || base64.length > 65536) derBad();
  const top = derSeq(parseDer(Buffer.from(base64, 'base64'))[0]);
  const algorithm = derSeq(top[1]);
  const spec = LOGIN_CIPHERS.get(derOid(algorithm[0]));
  if (!spec) derBad();
  return { keyId: derOctets(top[0]).toString('hex'), spec, iv: derOctets(algorithm[1]), ciphertext: derOctets(top[2]) };
}

function decryptLoginValue(base64, keys) {
  const value = decodeLoginValue(base64);
  const [algorithm, keyBytes, ivBytes] = value.spec;
  const key = keys.get(value.keyId) || (keys.size === 1 ? [...keys.values()][0] : null);
  if (!key || key.length < keyBytes || value.iv.length !== ivBytes) derBad();
  return decryptCbc(algorithm, key.subarray(0, keyBytes), value.iv, value.ciphertext).toString('utf8');
}

/** Number of live logins in the newer Rust logins.db (0 when absent, empty or unreadable). */
function countRustLogins(folder) {
  if (!fs.existsSync(path.join(folder, 'logins.db'))) return 0;
  try {
    return readDatabase(folder, 'logins.db', (database) => {
      const count = (sql) => { try { return toNumber(database.prepare(sql).get()?.count, 0); } catch { return 0; } };
      return count('SELECT count(*) AS count FROM loginsL WHERE is_deleted = 0') + count('SELECT count(*) AS count FROM loginsM WHERE is_overridden = 0');
    });
  } catch { return 0; }
}

function loginOrigin(hostname) {
  if (typeof hostname !== 'string' || hostname.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(hostname);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch { return null; }
}

/**
 * readFirefoxLogins(profileFolder, { primaryPassword? }) -> { ok:true, entries:[{ origin, username, password, note?, httpAuth?, createdAt?, lastUsedAt? }],
 *   report:{ total, readable, failed, skippedNotWeb, primaryPasswordSet:false } }
 *  or { ok:false, reason, note, entries:[], report:{ total, readable:0, failed:0, skippedNotWeb:0, primaryPasswordSet:boolean|null } }.
 * reasons: 'primary-password' (a Primary Password is set and none was given), 'wrong-primary-password', 'no-key-database', 'unsupported-key-format' (Firefox < 58 key3.db),
 * 'corrupt-key-database', 'unreadable-logins', 'unsupported-logins-database' (logins only in the newer Rust logins.db, whose secFields format is not read). Without a password the secrets are NOT touched: only the counts of logins.json are reported.
 * origin = scheme://host[:port] of the login's `hostname`. HTTP-authentication logins (httpRealm set) are kept, marked httpAuth:true with a note naming the realm, because they
 * are ordinary username/password pairs for that origin; logins for non-web addresses (chrome://FirefoxAccounts, moz-proxy:// ...) are skipped and counted. Secrets are returned in memory
 * only: callers must not log or persist the result outside the vault.
 */
function readFirefoxLogins(location, options = {}) {
  const report = { total: 0, readable: 0, failed: 0, skippedNotWeb: 0, primaryPasswordSet: null };
  const fail = (reason, note, extra = {}) => ({ ok: false, reason, note, entries: [], report: { ...report, ...extra } });
  try {
    const folder = profileFolder(location);
    if (!folder) return fail('unreadable-logins', 'No profile folder was given.');
    const loginsFile = readJsonFile(path.join(folder, 'logins.json'));
    const valid = loginsFile.json && isObject(loginsFile.json) && Array.isArray(loginsFile.json.logins);
    if (!loginsFile.missing && !valid) return fail('unreadable-logins', 'The saved logins file could not be read.');
    const logins = valid ? loginsFile.json.logins.slice(0, MAX_LOGINS) : [];
    report.total = valid ? loginsFile.json.logins.length : 0;
    if (!logins.length) {
      // Zen 1.24 / current Firefox still write logins.json (logins.db exists but is empty); once a profile keeps its logins only in the newer Rust
      // database (logins.db: tables loginsL / loginsM with an encrypted secFields column) they are reported, not silently dropped.
      const rustLogins = countRustLogins(folder);
      if (rustLogins > 0) return fail('unsupported-logins-database', 'This profile keeps its saved logins in the newer logins.db format, which cannot be read yet.', { total: rustLogins });
      return { ok: true, ...(loginsFile.missing ? { note: 'This profile has no saved logins file.' } : {}), entries: [], report: { ...report, primaryPasswordSet: false } };
    }

    const key = readKeyDatabase(folder);
    if (key.reason) {
      const notes = { 'no-key-database': 'Firefox\'s key database (key4.db) is missing, so the saved logins cannot be decrypted.', 'unsupported-key-format': 'This profile uses the old key3.db format (Firefox before 58), which is not supported.', 'corrupt-key-database': 'The key database could not be read.' };
      return fail(key.reason, notes[key.reason]);
    }
    const supplied = typeof options.primaryPassword === 'string' && options.primaryPassword.length > 0;
    // Firefox protects the key with the EMPTY password when no Primary Password is set, so the empty password is always tried (also after a supplied one that
    // did not match, in case the person typed one that is not needed).
    const attempts = supplied ? [Buffer.from(options.primaryPassword, 'utf8'), Buffer.alloc(0)] : [Buffer.alloc(0)];
    const password = attempts.find((candidate) => passwordCheckPasses(key, candidate));
    if (!password) {
      // The structure parsed but the check failed with every password: a Primary Password is set (or the database is damaged).
      const parses = (() => { try { decryptPbe(key.check, Buffer.alloc(0), key.globalSalt); return true; } catch (error) { return !(error instanceof DerError); } })();
      if (!parses) return fail('corrupt-key-database', 'The key database could not be read.');
      return supplied
        ? fail('wrong-primary-password', 'The Primary Password is not correct.', { primaryPasswordSet: true })
        : fail('primary-password', 'This profile is protected by a Primary Password; saved logins cannot be read without it.', { primaryPasswordSet: true });
    }
    report.primaryPasswordSet = password.length > 0;
    const keys = new Map();
    for (const entry of key.keys) {
      try {
        const plain = decryptPbe(entry.der, password, key.globalSalt);
        if (plain.length >= 16) keys.set(entry.id, plain);
      } catch { /* a key that cannot be opened is simply not used */ }
    }
    if (!keys.size) return fail('corrupt-key-database', 'The key database holds no usable key.', { primaryPasswordSet: report.primaryPasswordSet });
    const entries = [];
    for (const login of logins) {
      if (!isObject(login)) { report.failed++; continue; }
      const origin = loginOrigin(login.hostname);
      if (!origin) { report.skippedNotWeb++; continue; }
      try {
        const username = decryptLoginValue(login.encryptedUsername, keys);
        const secret = decryptLoginValue(login.encryptedPassword, keys);
        if (!secret || secret.length > 4096 || username.length > 1024) { report.failed++; continue; }
        const entry = { origin, username, password: secret };
        if (typeof login.httpRealm === 'string' && login.httpRealm) { entry.httpAuth = true; entry.note = `HTTP authentication, realm "${clip(login.httpRealm, 200)}"`; }
        const created = toNumber(login.timeCreated, 0), used = toNumber(login.timeLastUsed, 0);
        if (created > 0) entry.createdAt = Math.floor(created);
        if (used > 0) entry.lastUsedAt = Math.floor(used);
        entries.push(entry);
      } catch { report.failed++; }
    }
    report.readable = entries.length;
    return { ok: true, entries, report };
  } catch {
    return fail('unreadable-logins', 'The saved logins could not be read.');
  }
}

// ==== 4. user-added search engines ========================================================================================================================

const NOT_USER_LOAD_PATHS = /^\[(app|policy|addon|distribution|builtin)\]/;
const USER_LOAD_PATHS = /^\[(user|http|https|file|profile)\]/;

/** Firefox engine URL {template, params:[{name,value}], method} -> a "%s" template (GET only), or null. */
function engineTemplate(url) {
  if (!isObject(url) || typeof url.template !== 'string' || (url.method && String(url.method).toUpperCase() !== 'GET')) return null;
  const fill = (text) => text
    .replace(/\{searchTerms\??\}/g, '%s').replace(/\{(?:input|output)Encoding\??\}/g, 'UTF-8')
    .replace(/\{[^{}]*\?\}/g, '');
  const unresolved = (text) => /\{[^{}]*\}/.test(text);
  let template = fill(url.template);
  if (unresolved(template)) return null;
  const query = [];
  for (const param of Array.isArray(url.params) ? url.params : []) {
    if (!isObject(param) || typeof param.name !== 'string' || !param.name) continue;
    const value = fill(String(param.value ?? ''));
    if (unresolved(value)) continue; // {moz:locale} and friends: left out rather than guessed
    query.push(`${encodeURIComponent(param.name)}=${value.split('%s').map(encodeURIComponent).join('%s')}`);
  }
  if (query.length) template += (template.includes('?') ? '&' : '?') + query.join('&');
  if (template.split('%s').length !== 2) return null; // exactly one query placeholder
  try {
    const probe = new URL(template.replace('%s', 'acira'));
    if (!['http:', 'https:'].includes(probe.protocol)) return null;
  } catch { return null; }
  return template.length <= MAX_URL_LENGTH ? template : null;
}

/**
 * readFirefoxSearchEngines(profileFolder) -> { ok, note?, engines:[{ name, keyword, template (uses %s for the query) }], report:{ total, userAdded, skippedBuiltIn, skippedPost, skippedInvalid } }
 * Only engines the person added themselves are returned (app-provided engines, policy and add-on engines are not: they exist in every install). POST-only and
 * unusable ones are counted, not guessed. keyword is the person's alias (metaData.alias, else the first defined alias), '' when there is none.
 */
function readFirefoxSearchEngines(location) {
  const report = { total: 0, userAdded: 0, skippedBuiltIn: 0, skippedPost: 0, skippedInvalid: 0 };
  const fail = (note) => ({ ok: false, note, engines: [], report });
  try {
    const folder = profileFolder(location);
    if (!folder) return fail('No profile folder was given.');
    const file = path.join(folder, 'search.json.mozlz4');
    const result = readMozLz4Json(file);
    if (result.missing) return fail('No search settings file was found in this profile.');
    if (!result.json || !Array.isArray(result.json.engines)) return fail('The search settings could not be read.');
    const engines = [];
    const seen = new Set();
    for (const engine of result.json.engines.slice(0, MAX_ENGINES)) {
      report.total++;
      if (!isObject(engine)) { report.skippedInvalid++; continue; }
      const loadPath = typeof engine._loadPath === 'string' ? engine._loadPath : '';
      // Settings v14 (Firefox/Zen 15x) writes the built-in engines as { id, _name, _isConfigEngine: true, _metaData } without any URL: those are not the person's own.
      if (engine._isAppProvided === true || engine._isConfigEngine === true || NOT_USER_LOAD_PATHS.test(loadPath) || engine._extensionID) { report.skippedBuiltIn++; continue; }
      if (loadPath && !USER_LOAD_PATHS.test(loadPath)) { report.skippedBuiltIn++; continue; }
      report.userAdded++;
      const urls = Array.isArray(engine._urls) ? engine._urls.filter(isObject) : [];
      const search = urls.filter((url) => !url.type || url.type === 'text/html');
      const get = search.find((url) => !url.method || String(url.method).toUpperCase() === 'GET');
      if (!get) { if (search.length) report.skippedPost++; else report.skippedInvalid++; continue; }
      const template = engineTemplate(get);
      const name = clip(engine._name, 128).trim();
      if (!template || !name) { report.skippedInvalid++; continue; }
      const alias = clip(engine._metaData?.alias || (Array.isArray(engine._definedAliases) ? engine._definedAliases[0] : '') || engine._definedAlias || '', 64).trim();
      const identity = name.toLowerCase();
      if (seen.has(identity)) { report.skippedInvalid++; continue; }
      seen.add(identity);
      engines.push({ name, keyword: alias, template });
    }
    return { ok: true, engines, report };
  } catch {
    return fail('The search settings could not be read.');
  }
}

// ==== 5. installed extensions =============================================================================================================================

/**
 * readFirefoxExtensions(profileFolder) -> { ok, note?, extensions:[{ id, name, version, source:'amo'|'other', storeUrl|null, active }], report:{ total, userInstalled, skippedSystem, skippedOther } }
 * Firefox add-ons cannot be installed into Acira (a Chromium browser): they are listed so they can be shown with their Firefox Add-ons page. Only user-installed extensions
 * (location 'app-profile') are returned; system, built-in, temporary add-ons, themes, dictionaries and language packs are counted and skipped. storeUrl is the AMO page for the add-on's
 * id (addons.mozilla.org resolves a GUID to the listing); add-ons installed from somewhere else report source 'other' and storeUrl null.
 */
function readFirefoxExtensions(location) {
  const report = { total: 0, userInstalled: 0, skippedSystem: 0, skippedOther: 0 };
  const fail = (note) => ({ ok: false, note, extensions: [], report });
  try {
    const folder = profileFolder(location);
    if (!folder) return fail('No profile folder was given.');
    const result = readJsonFile(path.join(folder, 'extensions.json'));
    if (result.missing) return fail('No extension list was found in this profile.');
    if (!result.json || !Array.isArray(result.json.addons)) return fail('The extension list could not be read.');
    const extensions = [];
    for (const addon of result.json.addons.slice(0, MAX_EXTENSIONS)) {
      report.total++;
      if (!isObject(addon) || typeof addon.id !== 'string' || !addon.id) { report.skippedOther++; continue; }
      if (addon.type !== 'extension') { report.skippedOther++; continue; }
      if (addon.location !== 'app-profile' || addon.visible === false || addon.hidden === true) { report.skippedSystem++; continue; }
      const id = clip(addon.id, 256);
      const rawName = clip(addon.defaultLocale?.name, 256).trim();
      const name = rawName && !/^__MSG_/.test(rawName) ? rawName : id;
      let source = 'amo';
      const sourceURI = typeof addon.sourceURI === 'string' ? addon.sourceURI : '';
      if (sourceURI) { try { if (new URL(sourceURI).hostname !== 'addons.mozilla.org') source = 'other'; } catch { source = 'other'; } }
      report.userInstalled++;
      extensions.push({
        id, name, version: clip(addon.version, 64), source,
        storeUrl: source === 'amo' ? `https://addons.mozilla.org/firefox/addon/${encodeURIComponent(id)}/` : null,
        active: addon.active === true && addon.userDisabled !== true,
      });
    }
    return { ok: true, extensions, report };
  } catch {
    return fail('The extension list could not be read.');
  }
}

module.exports = {
  readFirefoxSessions, readFirefoxCookies, readFirefoxLogins, readFirefoxSearchEngines, readFirefoxExtensions,
  parseFirefoxSessionState, expiryToSeconds,
};
