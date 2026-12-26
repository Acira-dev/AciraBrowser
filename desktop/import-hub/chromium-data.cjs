'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Readers for the Chromium-family files the older importer does not touch: saved passwords (Login Data), cookies (Network/Cookies), user-added search engines and
// addresses (Web Data), and the installed-extension list (Preferences + Extensions). Every reader is read-only, works on a private snapshot copy (the browser may be
// running), never throws for an expected problem, and returns plain data plus a `report` of counts so the person is told exactly what was and was not brought over.
// Mechanism ported from the structure BrowserOS documents in chrome_{password,cookie,autofill,extensions}_importer.cc (AGPL-3.0-or-later): the tables, the Chromium
// epoch, the cookie-database version that prepends SHA-256(host) to the value, the "from_webstore / not installed by default" extension filter and the device-bound
// Google session cookies that must not be copied.
// Secrets: password and cookie values only ever exist in memory inside the calls below. Previews classify rows from their first bytes and never decrypt.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readDatabase } = require('./import-snapshot.cjs');
const { decryptValues, classifyAll, classify } = require('./os-crypt.cjs');
const { normalizeOrigin } = require('../passwords/origin-match.cjs');

const CHROME_EPOCH_MS = 11644473600000;
const MAX_ROWS = 100000, MAX_COOKIES = 20000;
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const blob = value => (value && typeof value === 'object' && value.length !== undefined ? Buffer.from(value) : Buffer.alloc(0));
const exists = (...parts) => { try { return fs.statSync(path.join(...parts)).isFile(); } catch { return false; } };
const toNumber = value => (typeof value === 'bigint' ? Number(value) : Number(value) || 0);

/** The browser's user-data folder: the parent of a Default/Profile N folder, or the profile folder itself for Opera-style flat profiles. */
const userDataRootOf = (location, folder) => (folder ? path.dirname(location) : location);

const cookiesLocation = location => (exists(location, 'Network', 'Cookies') ? { dir: path.join(location, 'Network'), name: 'Cookies' } : exists(location, 'Cookies') ? { dir: location, name: 'Cookies' } : null);
const loginFiles = location => ['Login Data', 'Login Data For Account'].filter(name => exists(location, name));

/** Cheap existence checks for one Chromium profile: which kinds of data this source can offer. */
function availability(location) {
  const sessions = (() => {
    try { if (fs.readdirSync(path.join(location, 'Sessions')).some(name => /^Session_/.test(name))) return true; } catch { /* none */ }
    return exists(location, 'Current Session') || exists(location, 'Last Session');
  })();
  return {
    passwords: loginFiles(location).length > 0,
    cookies: Boolean(cookiesLocation(location)),
    tabs: sessions,
    webData: exists(location, 'Web Data'),
    extensions: exists(location, 'Preferences') || exists(location, 'Secure Preferences'),
  };
}

// ---------------------------------------------------------------- passwords

function readLoginRows(location) {
  const rows = [];
  let unreadable = 0;
  for (const name of loginFiles(location)) {
    try {
      readDatabase(location, name, db => {
        const columns = new Set(db.prepare('PRAGMA table_info(logins)').all().map(row => row.name));
        const pick = (column, fallback = "''") => (columns.has(column) ? column : `${fallback} AS ${column}`);
        const query = db.prepare(`SELECT ${pick('origin_url')}, ${pick('username_value')}, ${pick('password_value', 'x\'\'')}, ${pick('signon_realm')}, ${pick('blacklisted_by_user', '0')}, ${pick('scheme', '0')} FROM logins LIMIT ${MAX_ROWS}`);
        for (const row of query.all()) rows.push({ origin: text(row.origin_url, 4096) || text(row.signon_realm, 4096), username: text(row.username_value, 2048), sealed: blob(row.password_value), blocked: Number(row.blacklisted_by_user) === 1, scheme: Number(row.scheme) || 0 });
      });
    } catch { unreadable++; }
  }
  return { rows, unreadable };
}

/**
 * What a passwords import would do, with NO decryption: counts by how each password is sealed.
 * -> {total, readable (v10/v11/old DPAPI, openable for this Windows user), appBound (Chrome 127+ v20: cannot be read by any other app), blocked ("never save" rows), unknown, unreadableFiles}
 */
function previewPasswords(location) {
  const { rows, unreadable } = readLoginRows(location);
  const logins = rows.filter(row => !row.blocked);
  const counts = classifyAll(logins.map(row => row.sealed));
  return { total: logins.length, readable: counts.v10 + counts.v11 + counts.dpapi, appBound: counts.v20, blocked: rows.length - logins.length, unknown: counts.unknown, empty: counts.empty, unreadableFiles: unreadable };
}

/**
 * The saved logins that CAN be read on this machine for the signed-in Windows user, as {origin, username, password, note} (the shape the vault's CSV import saves),
 * plus a report. v20 (app-bound) rows are counted and skipped, never attacked.
 */
async function readPasswords({ location, folder = '', browser = 'Chrome', platform = process.platform, unprotect, helper, grant, keychain } = {}) {
  const { rows, unreadable } = readLoginRows(location);
  const logins = rows.filter(row => !row.blocked);
  const report = { total: logins.length, readable: 0, appBound: 0, failed: 0, invalid: 0, duplicates: 0, blocked: rows.length - logins.length, unreadableFiles: unreadable, keyProblem: null };
  const opened = await decryptValues({ userDataRoot: userDataRootOf(location, folder), values: logins.map(row => row.sealed), browser, platform, unprotect, helper, grant, keychain });
  if (opened.state !== 'ready') report.keyProblem = opened.state;
  const entries = [], seen = new Set();
  logins.forEach((row, index) => {
    const result = opened.results[index];
    if (result.status === 'app-bound') { report.appBound++; return; }
    if (result.status === 'empty') { report.invalid++; return; }
    if (result.status !== 'ok') { report.failed++; return; }
    const origin = normalizeOrigin(row.origin), password = result.value.toString('utf8'); result.value.fill(0);
    if (!origin || !password || row.username.length > 512 || password.length > 1024) { report.invalid++; return; }
    const key = `${origin}\n${row.username.trim()}`;
    if (seen.has(key)) { report.duplicates++; return; }
    seen.add(key);
    report.readable++;
    entries.push({ origin, username: row.username, password, note: '' });
  });
  return { entries, report };
}

// ---------------------------------------------------------------- cookies

const SAME_SITE = { 0: 'no_restriction', 1: 'lax', 2: 'strict' };
const DEVICE_BOUND = [['google.com', '__Secure-1PSIDTS'], ['google.com', '__Secure-3PSIDTS']];
const normalizedHost = host => String(host || '').replace(/^\./, '').toLowerCase();
const isDeviceBound = (host, name) => DEVICE_BOUND.some(([domain, cookie]) => cookie === name && (normalizedHost(host) === domain || normalizedHost(host).endsWith('.' + domain)));

function readCookieRows(location) {
  const where = cookiesLocation(location);
  if (!where) return { rows: [], version: 0, unreadable: false };
  try {
    return readDatabase(where.dir, where.name, db => {
      let version = 0;
      try { version = toNumber(db.prepare("SELECT value FROM meta WHERE key='version'").get()?.value); } catch { /* old schema */ }
      const columns = new Set(db.prepare('PRAGMA table_info(cookies)').all().map(row => row.name));
      const want = ['host_key', 'name', 'value', 'encrypted_value', 'path', 'expires_utc', 'is_secure', 'is_httponly', 'samesite', 'is_persistent', 'has_expires'];
      const select = want.map(column => (columns.has(column) ? column : `NULL AS ${column}`)).join(', ');
      const query = db.prepare(`SELECT ${select} FROM cookies LIMIT ${MAX_ROWS}`);
      query.setReadBigInts(true);
      const rows = query.all().map(row => ({
        host: text(row.host_key, 512), name: text(row.name, 4096), plain: text(row.value, 8192), sealed: blob(row.encrypted_value), path: text(row.path, 2048) || '/',
        expiresUtc: toNumber(row.expires_utc), secure: Number(row.is_secure) === 1, httpOnly: Number(row.is_httponly) === 1, sameSite: SAME_SITE[Number(row.samesite)] || 'unspecified',
        persistent: row.is_persistent === null ? toNumber(row.expires_utc) > 0 : Number(row.is_persistent) === 1,
      }));
      return { rows, version, unreadable: false };
    });
  } catch { return { rows: [], version: 0, unreadable: true }; }
}

/** What a cookie import would do, with no decryption: how many cookies exist and how many are sealed in a way this app can open. */
function previewCookies(location) {
  const { rows, unreadable } = readCookieRows(location);
  const counts = classifyAll(rows.map(row => row.sealed));
  const plain = rows.filter(row => classify(row.sealed) === 'empty' && row.plain).length;
  const sealed = rows.length - counts.empty;
  return { total: rows.length, readable: counts.v10 + counts.v11 + counts.dpapi + plain, appBound: counts.v20, unknown: counts.unknown, sealed, unreadable };
}

/**
 * Cookies readable for this Windows user -> [{host, hostOnly, name, value, path, expiresAt (unix seconds; 0 = session), secure, httpOnly, sameSite}] + report.
 * Chrome 127+ v20 cookies are counted and skipped; expired and device-bound Google session cookies are skipped.
 */
async function readCookies({ location, folder = '', browser = 'Chrome', platform = process.platform, unprotect, helper, grant, keychain, now = Date.now() } = {}) {
  const { rows, unreadable } = readCookieRows(location);
  const report = { total: rows.length, readable: 0, appBound: 0, failed: 0, expired: 0, deviceBound: 0, capped: 0, unreadableFile: unreadable, keyProblem: null };
  const sealedIndexes = rows.map((row, index) => (classify(row.sealed) === 'empty' ? -1 : index)).filter(index => index >= 0);
  const opened = await decryptValues({ userDataRoot: userDataRootOf(location, folder), values: sealedIndexes.map(index => rows[index].sealed), browser, platform, unprotect, helper, grant, keychain });
  if (opened.state !== 'ready') report.keyProblem = opened.state;
  const valueAt = new Map(sealedIndexes.map((rowIndex, order) => [rowIndex, opened.results[order]]));
  const cookies = [], nowSec = Math.floor(now / 1000);
  rows.forEach((row, index) => {
    let value = row.plain;
    if (valueAt.has(index)) {
      const result = valueAt.get(index);
      if (result.status === 'app-bound') { report.appBound++; return; }
      if (result.status !== 'ok') { report.failed++; return; }
      let plain = result.value;
      // Cookie databases from Chrome 130 on (meta version 24+) seal SHA-256(host_key) + value; strip it only when it really matches.
      if (plain.length >= 32 && plain.subarray(0, 32).equals(crypto.createHash('sha256').update(row.host).digest())) plain = plain.subarray(32);
      value = plain.toString('utf8'); result.value.fill(0);
    }
    if (!row.name || !row.host) { report.failed++; return; }
    if (isDeviceBound(row.host, row.name)) { report.deviceBound++; return; }
    const expiresAt = row.persistent && row.expiresUtc > 0 ? Math.floor((row.expiresUtc / 1000 - CHROME_EPOCH_MS) / 1000) : 0;
    if (expiresAt && expiresAt <= nowSec) { report.expired++; return; }
    if (cookies.length >= MAX_COOKIES) { report.capped++; return; }
    report.readable++;
    cookies.push({ host: row.host, hostOnly: !row.host.startsWith('.'), name: row.name, value, path: row.path, expiresAt, wasSession: !expiresAt, secure: row.secure, httpOnly: row.httpOnly, sameSite: row.sameSite });
  });
  return { cookies, report };
}

// ---------------------------------------------------------------- search engines and addresses (Web Data)

/** Chromium's {searchTerms} URL -> Acira's %s template; null when it cannot be used (not https, extra placeholders other than the standard optional ones, no query placeholder). */
function templateFrom(url) {
  if (typeof url !== 'string' || !url.includes('{searchTerms}') || url.length > 2000) return null;
  let value = url.replace(/\{searchTerms\}/g, '%s').replace(/\{(?:google:[A-Za-z]+|[A-Za-z]+:[A-Za-z]+|inputEncoding|outputEncoding|startIndex|startPage|count|language)\??\}/g, '');
  if (value.split('%s').length !== 2 || /[{}\s]/.test(value) || !/^https:\/\//i.test(value)) return null;
  value = value.replace(/[?&]$/, '');
  return value;
}

/** Search engines the person ADDED (not the built-in or automatically discovered ones): [{name, keyword, template, usage}] + report. */
function readSearchEngines(location) {
  const report = { total: 0, imported: 0, skippedAuto: 0, skippedUnusable: 0, unreadable: false };
  if (!exists(location, 'Web Data')) return { engines: [], report };
  try {
    const engines = readDatabase(location, 'Web Data', db => {
      const columns = new Set(db.prepare('PRAGMA table_info(keywords)').all().map(row => row.name));
      if (!columns.has('url')) return [];
      const pick = (column, fallback) => (columns.has(column) ? column : `${fallback} AS ${column}`);
      return db.prepare(`SELECT ${pick('short_name', "''")}, ${pick('keyword', "''")}, url, ${pick('prepopulate_id', '0')}, ${pick('safe_for_autoreplace', '0')}, ${pick('usage_count', '0')} FROM keywords LIMIT 2000`).all();
    });
    const out = [];
    for (const row of engines) {
      report.total++;
      // Chrome marks built-in and automatically discovered engines (prepopulate_id != 0 or safe_for_autoreplace = 1): only what the person added by hand counts.
      if (Number(row.prepopulate_id) !== 0 || Number(row.safe_for_autoreplace) === 1) { report.skippedAuto++; continue; }
      const template = templateFrom(row.url), name = text(row.short_name, 80).trim();
      if (!template || !name) { report.skippedUnusable++; continue; }
      const keyword = String(row.keyword || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
      out.push({ name, keyword, template, usage: toNumber(row.usage_count) });
    }
    out.sort((a, b) => b.usage - a.usage);
    report.imported = out.length;
    return { engines: out, report };
  } catch { report.unreadable = true; return { engines: [], report }; }
}

/** Saved addresses (autofill_profiles + names/emails/phones) -> [{name, company, street, city, state, zip, country, email, phone}] + report. Only the older table layout is read. */
function readAddresses(location) {
  const report = { total: 0, imported: 0, unreadable: false, unsupportedLayout: false };
  if (!exists(location, 'Web Data')) return { addresses: [], report };
  try {
    return readDatabase(location, 'Web Data', db => {
      const has = table => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
      if (!has('autofill_profiles')) { report.unsupportedLayout = true; return { addresses: [], report }; }
      const names = new Map(), emails = new Map(), phones = new Map();
      if (has('autofill_profile_names')) for (const row of db.prepare('SELECT guid, first_name, middle_name, last_name, full_name FROM autofill_profile_names').all()) if (!names.has(row.guid)) names.set(row.guid, text(row.full_name, 200) || [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' '));
      if (has('autofill_profile_emails')) for (const row of db.prepare('SELECT guid, email FROM autofill_profile_emails').all()) if (!emails.has(row.guid)) emails.set(row.guid, text(row.email, 200));
      if (has('autofill_profile_phones')) for (const row of db.prepare('SELECT guid, number FROM autofill_profile_phones').all()) if (!phones.has(row.guid)) phones.set(row.guid, text(row.number, 60));
      const columns = new Set(db.prepare('PRAGMA table_info(autofill_profiles)').all().map(row => row.name));
      const pick = column => (columns.has(column) ? column : `'' AS ${column}`);
      const rows = db.prepare(`SELECT guid, ${pick('company_name')}, ${pick('street_address')}, ${pick('city')}, ${pick('state')}, ${pick('zipcode')}, ${pick('country_code')} FROM autofill_profiles LIMIT 500`).all();
      const addresses = [];
      for (const row of rows) {
        report.total++;
        const item = { name: names.get(row.guid) || '', company: text(row.company_name, 200), street: text(row.street_address, 400).replace(/\s*\n\s*/g, ', '), city: text(row.city, 120), state: text(row.state, 120), zip: text(row.zipcode, 40), country: text(row.country_code, 80), email: emails.get(row.guid) || '', phone: phones.get(row.guid) || '' };
        if (!item.street && !item.city && !item.zip) continue;
        addresses.push(item);
      }
      report.imported = addresses.length;
      return { addresses, report };
    });
  } catch { report.unreadable = true; return { addresses: [], report }; }
}

// ---------------------------------------------------------------- extensions

const CWS_UPDATE = /^https:\/\/(?:clients2\.google\.com\/service\/update2\/crx|chrome\.google\.com\/webstore\/)/i;
const EDGE_UPDATE = /edge\.microsoft\.com/i;

function localizedName(folder, manifest) {
  const raw = String(manifest.name || '');
  const match = /^__MSG_(.+)__$/.exec(raw);
  if (!match) return raw;
  const locales = [manifest.default_locale, 'en', 'en_US'].filter(Boolean);
  for (const locale of locales) {
    try {
      const messages = JSON.parse(fs.readFileSync(path.join(folder, '_locales', locale, 'messages.json'), 'utf8').replace(/^﻿/, ''));
      const key = Object.keys(messages).find(name => name.toLowerCase() === match[1].toLowerCase());
      if (key && messages[key]?.message) return String(messages[key].message);
    } catch { /* next locale */ }
  }
  return match[1];
}

/** Extensions the person installed (not the browser's own) with their Chrome Web Store ids: [{id, name, version, source, storeUrl, installable}] + report. Nothing is copied or run. */
function readExtensions(location, { browser = 'Chrome' } = {}) {
  const report = { total: 0, installable: 0, listedOnly: 0, builtIn: 0 };
  const ids = new Map();
  for (const file of ['Secure Preferences', 'Preferences']) {
    try {
      const settings = JSON.parse(fs.readFileSync(path.join(location, file), 'utf8').replace(/^﻿/, '')).extensions?.settings;
      if (!settings || typeof settings !== 'object') continue;
      for (const [id, entry] of Object.entries(settings)) {
        if (!/^[a-p]{32}$/.test(id) || !entry || typeof entry !== 'object' || ids.has(id)) continue;
        ids.set(id, entry);
      }
    } catch { /* absent or unreadable */ }
  }
  const out = [];
  for (const [id, entry] of ids) {
    // The browser's own and policy-installed extensions are not the person's choice; Chromium marks them (BrowserOS applies the same two tests).
    if (entry.was_installed_by_default === true || (entry.location !== undefined && entry.location !== 1 && entry.location !== 4)) { report.builtIn++; continue; }
    let manifest = entry.manifest && typeof entry.manifest === 'object' ? entry.manifest : null, folder = '';
    try {
      const versions = fs.readdirSync(path.join(location, 'Extensions', id)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions) { try { manifest = JSON.parse(fs.readFileSync(path.join(location, 'Extensions', id, version, 'manifest.json'), 'utf8').replace(/^﻿/, '')); folder = path.join(location, 'Extensions', id, version); break; } catch { /* next */ } }
    } catch { /* not unpacked on disk */ }
    if (!manifest && entry.from_webstore !== true) { report.builtIn++; continue; }
    const update = String(manifest?.update_url || '');
    const fromEdge = EDGE_UPDATE.test(update);
    const fromChromeStore = !fromEdge && (entry.from_webstore === true && (!update || CWS_UPDATE.test(update)));
    if (!fromChromeStore && !fromEdge && entry.from_webstore !== true && !manifest) continue;
    report.total++;
    const name = (manifest ? localizedName(folder, manifest) : '') || id;
    const item = { id, name: name.slice(0, 120), version: text(String(manifest?.version || ''), 40), source: fromChromeStore ? 'chrome-web-store' : fromEdge ? 'edge-addons' : 'other', storeUrl: fromChromeStore ? `https://chromewebstore.google.com/detail/${id}` : fromEdge ? `https://microsoftedge.microsoft.com/addons/detail/${id}` : '', installable: fromChromeStore, enabled: entry.state === undefined ? true : Number(entry.state) === 1 };
    if (item.installable) report.installable++; else report.listedOnly++;
    out.push(item);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return { extensions: out, report };
}

module.exports = {
  availability, userDataRootOf, previewPasswords, readPasswords, previewCookies, readCookies, readSearchEngines, readAddresses, readExtensions, templateFrom,
  CHROME_EPOCH_MS,
};
