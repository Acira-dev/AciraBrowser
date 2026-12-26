'use strict'; // SPDX-License-Identifier: AGPL-3.0-only
// Reads what Safari writes for "File > Export Browsing Data to File..." (Safari 26 / macOS Tahoe; iOS, iPadOS and visionOS write the same ZIP from Settings).
//
// What Safari produces (Apple Developer documentation "Importing data exported from Safari" + Apple's Safari User Guide "Export Safari data to another browser", and
// the importer in Chromium's components/user_data_importer, which parses the same files): ONE .zip, not encrypted, holding
//   Bookmarks.html      Netscape bookmark HTML; the Reading List is a sub-folder whose H3 has the identifier com.apple.ReadingList
//   Passwords.csv       CSV with a title row: Title, URL, Username, Password, Notes, OTPAuth
//   History.json        { metadata:{browser_name, browser_version, data_type:'history', export_time_usec, schema_version},
//                         history:[{ url, title?, time_usec (UNIX microseconds, latest visit), visits_count, destination_url?, source_url?, ... }] }
//                       one file per Safari profile with the profile name as a suffix (History-<Profile>.json); very large histories are split (History-0001.json ...)
//   Extensions.json     { metadata:{data_type:'extensions'}, extensions:[{ composed_identifier, developer_name, display_name, marketplace_lookup:{ store_identifier, ... } }] }
//   PaymentCards.json   { metadata:{data_type:'payment_cards'}, payment_cards:[...] }   <- NEVER read into the result: only counted
// File names are LOCALIZED (the English ones are above), so entries are classified by extension AND content (metadata.data_type, the top-level key, a bookmarks
// signature, the CSV header), never by name alone. Safari does NOT export open tabs or tab groups: `tabGroups` and `openTabs` are always [] (kept in the shape for
// symmetry with the other importers). Aside and Strawberry take the same file ("Safari password import requires a password CSV exported from Safari or Passwords").
//
// readSafariExport never throws and never extracts anything to disk: the archive is read in memory, entry names are never used as paths, the archive size, the total
// uncompressed size (default 200 MB) and the entry count (50 000) are capped before any entry is inflated (adm-zip inflates with the DECLARED size as hard output limit),
// and `__MACOSX/`, `._*` and `.DS_Store` entries are ignored.

const fs = require('node:fs'), path = require('node:path');
const AdmZip = require('adm-zip');
const { parseBookmarkHTML } = require('../browser-services/bookmark-exchange.cjs');

const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 50_000;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_HTML_BYTES = 16 * 1024 * 1024; // parseBookmarkHTML's own limit
const MAX_CSV_BYTES = 64 * 1024 * 1024;
const MAX_HISTORY_ENTRIES = 2_000_000;
const MAX_EXTENSIONS = 5_000;
const MAX_UNKNOWN_LISTED = 50;
const MAX_DIRECTORY_DEPTH = 4;
const MIN_TIME_MS = Date.UTC(1990, 0, 1);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanName = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
const baseName = (name) => String(name).split(/[\\/]/).filter(Boolean).pop() || '';

function webURL(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function emptyReport(extra = {}) {
  return {
    entries: 0, bookmarks: 0, history: 0, extensions: 0, passwordsFile: false, skipped: 0, unknownFiles: [],
    historyFiles: [], historyNotWeb: 0, historyInvalid: 0, paymentCardsFile: false, paymentCards: 0, readingList: false, ...extra,
  };
}

function emptyResult(report, note) {
  return { ok: false, ...(note ? { note } : {}), bookmarks: null, history: [], tabGroups: [], openTabs: [], extensions: [], passwordsCsv: null, report };
}

// ---- where the files come from: a ZIP, an unzipped folder, or one bare file ----------------------------------------------------------------------------
// A source is { name, size, read() -> Buffer }.

function isSafeEntryName(name) {
  if (typeof name !== 'string' || !name || name.includes('\0')) return false;
  if (/^([\\/]|[A-Za-z]:)/.test(name)) return false;
  return !name.split(/[\\/]/).includes('..');
}
const isJunkEntry = (name) => /(^|[\\/])(__MACOSX|\.DS_Store)([\\/]|$)/.test(name) || /(^|[\\/])\._[^\\/]*$/.test(name);

function sourcesFromZip(file, limits, report) {
  const stat = fs.statSync(file);
  if (stat.size > MAX_ARCHIVE_BYTES) return { note: 'The export file is too large to read.' };
  let zip;
  try { zip = new AdmZip(fs.readFileSync(file)); } catch { return { note: 'That file is not a readable ZIP archive.' }; }
  let entries;
  try { entries = zip.getEntries(); } catch { return { note: 'That file is not a readable ZIP archive.' }; }
  report.entries = entries.length;
  if (entries.length > limits.entries) return { note: 'The archive holds too many files to be a Safari export.' };
  let declared = 0;
  for (const entry of entries) if (!entry.isDirectory) declared += Math.max(0, Number(entry.header?.size) || 0);
  if (declared > limits.maxBytes) return { note: 'The archive would expand to more than the allowed size.' };
  const sources = [];
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName;
    if (isJunkEntry(String(name)) || !isSafeEntryName(name)) { report.skipped++; continue; }
    sources.push({ name, size: Math.max(0, Number(entry.header?.size) || 0), read: () => entry.getData() });
  }
  return { sources };
}

function sourcesFromDirectory(directory, limits, report) {
  const sources = [];
  let total = 0, count = 0, overflow = null;
  const walk = (current, depth) => {
    if (overflow) return;
    let names = [];
    try { names = fs.readdirSync(current); } catch { return; }
    for (const name of names.sort()) {
      const full = path.join(current, name);
      let stat;
      try { stat = fs.lstatSync(full); } catch { continue; }
      if (stat.isSymbolicLink()) { report.skipped++; continue; } // a link could point anywhere: never followed
      if (stat.isDirectory()) { if (depth < MAX_DIRECTORY_DEPTH) walk(full, depth + 1); continue; }
      if (!stat.isFile()) continue;
      if (++count > limits.entries) { overflow = 'The folder holds too many files to be a Safari export.'; return; }
      total += stat.size;
      if (total > limits.maxBytes) { overflow = 'The folder is larger than the allowed size.'; return; }
      if (isJunkEntry(name)) { report.skipped++; continue; }
      sources.push({ name: path.relative(directory, full).split(path.sep).join('/'), size: stat.size, read: () => fs.readFileSync(full) });
    }
  };
  walk(directory, 0);
  report.entries = count;
  return overflow ? { note: overflow } : { sources };
}

function sourceFromFile(file, limits, report) {
  const stat = fs.statSync(file);
  report.entries = 1;
  if (stat.size > limits.maxBytes) return { note: 'The file is larger than the allowed size.' };
  return { sources: [{ name: path.basename(file), size: stat.size, read: () => fs.readFileSync(file) }] };
}

// ---- classification ------------------------------------------------------------------------------------------------------------------------------------

const looksLikeBookmarks = (text) => /NETSCAPE-Bookmark-file|<dt\b|<a\s[^>]*href\s*=/i.test(text.slice(0, 1 << 20));
function looksLikePasswordsCsv(text) {
  const header = text.replace(/^﻿/, '').split(/\r?\n/, 1)[0].toLowerCase();
  return header.includes('password') && (header.includes('url') || header.includes('username') || header.includes('title'));
}

/** A parsed Safari JSON document -> { kind: 'history'|'extensions'|'cards', list, metadata } | null. */
function classifyJson(json) {
  const arrayOf = (...keys) => keys.map((key) => (isObject(json) ? json[key] : undefined)).find(Array.isArray);
  const metadata = isObject(json) && isObject(json.metadata) ? json.metadata : null;
  const type = typeof metadata?.data_type === 'string' ? metadata.data_type : '';
  if (type === 'history' || arrayOf('history')) {
    const list = arrayOf('history');
    if (list) return { kind: 'history', list, metadata };
  }
  if (type === 'extensions' || arrayOf('extensions')) {
    const list = arrayOf('extensions');
    if (list) return { kind: 'extensions', list, metadata };
  }
  if (type === 'payment_cards' || arrayOf('payment_cards')) {
    const list = arrayOf('payment_cards');
    if (list) return { kind: 'cards', list, metadata };
  }
  // A bare array of visits (the "stable portability" history shape other browsers use).
  if (Array.isArray(json) && json.length && isObject(json[0]) && typeof json[0].url === 'string' && ('time_usec' in json[0] || 'visit_time_unix_epoch_usec' in json[0])) {
    return { kind: 'history', list: json, metadata: null };
  }
  return null;
}

function toMilliseconds(usec) {
  const value = typeof usec === 'string' && /^\d+$/.test(usec.trim()) ? Number(usec) : usec;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const ms = Math.floor(value / 1000);
  return ms >= MIN_TIME_MS && ms <= Date.now() + 2 * 86_400_000 ? ms : null;
}

function addHistory(list, seen, out, report) {
  let added = 0;
  for (const item of list) {
    if (out.length >= MAX_HISTORY_ENTRIES) break;
    if (!isObject(item)) { report.historyInvalid++; continue; }
    const url = webURL(item.url);
    if (!url) { report.historyNotWeb++; continue; }
    const time = toMilliseconds(item.time_usec ?? item.visit_time_unix_epoch_usec);
    if (time === null) { report.historyInvalid++; continue; }
    const key = `${url}\n${time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const visits = Math.trunc(Number(item.visits_count ?? item.visit_count));
    out.push({ url, title: typeof item.title === 'string' ? item.title.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 2048) : '', time, ...(visits > 1 ? { visits } : {}) });
    added++;
  }
  return added;
}

function countBookmarks(tree) {
  let count = 0;
  const stack = [];
  for (const root of Object.values(tree?.roots || {})) stack.push(...(root.children || []));
  for (let guard = 0; stack.length && guard < 1_000_000; guard++) {
    const node = stack.pop();
    if (node.type === 'url') count++;
    else if (Array.isArray(node.children)) stack.push(...node.children);
  }
  return count;
}

/**
 * readSafariExport(pathToZipFolderOrFile, { maxBytes?, maxEntries? }) -> {   (maxBytes: total uncompressed cap, default 200 MB; maxEntries only lowers the 50 000 cap)
 *   ok, note?,
 *   bookmarks: { roots:{ html:{ name:'Imported bookmarks', children:[...] } }, skipped } | null,   // parseBookmarkHTML's Chromium-roots-shaped tree (type 'folder' | 'url'), the Reading List stays a folder
 *   history:   [{ url, title, time (ms since epoch), visits? }],                                    // http(s) only, all profiles and all History*.json parts merged and de-duplicated
 *   tabGroups: [], openTabs: [],                                                                    // Safari does not export them
 *   extensions:[{ name, id, developer, storeIdentifier, storeUrl, kind:'safari' }],                 // Safari extensions: informational, they cannot run in Acira
 *   passwordsCsv: { name, text } | null,                                                            // the raw CSV, to be fed to the existing passwords CSV parser (never parsed here)
 *   report: { entries, bookmarks, history, extensions, passwordsFile, skipped (macOS metadata, unsafe names, unreadable or oversized entries), unknownFiles:[names], historyFiles:[{name,count}], historyNotWeb, historyInvalid,
 *             paymentCardsFile, paymentCards (a count: card data is never returned), readingList, archiveKind:'zip'|'folder'|'file', safariVersion? }
 * }
 * Accepts the .zip Safari writes, the folder it unzips to, or one bare file (Bookmarks.html, History.json, Passwords.csv, Extensions.json).
 */
function readSafariExport(input, options = {}) {
  const report = emptyReport();
  try {
    if (typeof input !== 'string' || !input) return emptyResult(report, 'No file was given.');
    const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : DEFAULT_MAX_BYTES;
    const limits = { maxBytes, entries: Number.isFinite(options.maxEntries) && options.maxEntries > 0 ? Math.min(options.maxEntries, MAX_ENTRIES) : MAX_ENTRIES };
    let stat;
    try { stat = fs.statSync(input); } catch { return emptyResult(report, 'That file could not be found.'); }
    let found;
    if (stat.isDirectory()) { report.archiveKind = 'folder'; found = sourcesFromDirectory(input, limits, report); }
    else if (stat.isFile() && /\.zip$/i.test(input)) { report.archiveKind = 'zip'; found = sourcesFromZip(input, limits, report); }
    else if (stat.isFile()) {
      report.archiveKind = 'file';
      // A .zip that was renamed, or no extension: look at the signature.
      let head = Buffer.alloc(0);
      try { const fd = fs.openSync(input, 'r'); try { head = Buffer.alloc(4); fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); } } catch { /* handled below */ }
      if (head[0] === 0x50 && head[1] === 0x4b) { report.archiveKind = 'zip'; found = sourcesFromZip(input, limits, report); }
      else found = sourceFromFile(input, limits, report);
    } else return emptyResult(report, 'That is not a file Safari exported.');
    if (found.note) return emptyResult(report, found.note);

    let bookmarks = null, passwordsCsv = null;
    const history = [], extensions = [], historySeen = new Set(), extensionIds = new Set();
    const unknown = [];
    const unknownFile = (name) => { const clean = cleanName(baseName(name)); if (clean && unknown.length < MAX_UNKNOWN_LISTED) unknown.push(clean); report.unknownFiles = unknown; };

    for (const source of found.sources) {
      const base = baseName(source.name);
      const lower = base.toLowerCase();
      const extension = path.extname(lower);
      let buffer;
      try { buffer = source.read(); } catch { report.skipped++; continue; }
      if (!Buffer.isBuffer(buffer) || buffer.length > maxBytes) { report.skipped++; continue; }
      const firstByte = buffer.subarray(0, 64).toString('utf8').replace(/^﻿/, '').trimStart()[0];
      const asHtml = extension === '.html' || extension === '.htm' || (!extension && firstByte === '<');
      const asCsv = extension === '.csv' || extension === '.tsv';
      const asJson = extension === '.json' || (!extension && (firstByte === '{' || firstByte === '['));

      if (asHtml) {
        if (buffer.length > MAX_HTML_BYTES) { report.skipped++; unknownFile(base); continue; }
        const text = buffer.toString('utf8');
        if (bookmarks || !looksLikeBookmarks(text)) { unknownFile(base); continue; }
        try {
          bookmarks = parseBookmarkHTML(text);
          report.bookmarks = countBookmarks(bookmarks);
          report.readingList = /com\.apple\.ReadingList/.test(text);
        } catch {
          report.skipped++;
          unknownFile(base);
        }
      } else if (asCsv) {
        if (buffer.length > MAX_CSV_BYTES) { report.skipped++; unknownFile(base); continue; }
        const text = buffer.toString('utf8');
        if (passwordsCsv || !looksLikePasswordsCsv(text)) { unknownFile(base); continue; }
        passwordsCsv = { name: cleanName(base), text };
        report.passwordsFile = true;
      } else if (asJson) {
        let json;
        try { json = JSON.parse(buffer.toString('utf8').replace(/^﻿/, '')); } catch { report.skipped++; unknownFile(base); continue; }
        const classified = classifyJson(json);
        if (!classified) { unknownFile(base); continue; }
        if (typeof classified.metadata?.browser_version === 'string' && !report.safariVersion) report.safariVersion = cleanName(classified.metadata.browser_version).slice(0, 32);
        if (classified.kind === 'history') {
          const count = addHistory(classified.list, historySeen, history, report);
          report.historyFiles.push({ name: cleanName(base), count });
        } else if (classified.kind === 'extensions') {
          for (const item of classified.list.slice(0, MAX_EXTENSIONS)) {
            if (!isObject(item) || extensions.length >= MAX_EXTENSIONS) continue;
            const id = cleanName(item.composed_identifier);
            const name = cleanName(item.display_name) || id;
            if (!name || extensionIds.has(id || name)) continue;
            extensionIds.add(id || name);
            const store = cleanName(isObject(item.marketplace_lookup) ? item.marketplace_lookup.store_identifier : '');
            extensions.push({ name, id, developer: cleanName(item.developer_name), storeIdentifier: store, storeUrl: /^\d{5,15}$/.test(store) ? `https://apps.apple.com/app/id${store}` : null, kind: 'safari' });
          }
        } else {
          report.paymentCardsFile = true; // counted only: card numbers never leave this function
          report.paymentCards += classified.list.length;
        }
      } else {
        unknownFile(base);
      }
    }
    report.history = history.length;
    report.extensions = extensions.length;
    report.unknownFiles = unknown;
    const any = bookmarks || history.length || extensions.length || passwordsCsv || report.paymentCardsFile || report.historyFiles.length;
    const result = { ok: Boolean(any), bookmarks, history, tabGroups: [], openTabs: [], extensions, passwordsCsv, report };
    if (!any) result.note = 'No Safari export data (bookmarks, history, extensions or passwords) was found in that file.';
    return result;
  } catch {
    return emptyResult(report, 'The Safari export could not be read.');
  }
}

module.exports = { readSafariExport };
