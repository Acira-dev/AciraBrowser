'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Native (unencrypted) export files of password managers, on top of the CSV import: 1Password `.1pux` and Bitwarden `.json`. Both come out as
// exactly what csv.cjs parseLogins produces: {entries:[{origin,username,password,note,totp?}], skipped, reasons}, with the same origin handling
// (toOrigin), the same field limits and the same rule that a bad 2FA key never fails the login. Nothing here touches disk: the caller hands over
// the file's bytes; a .1pux is read in memory and only its `export.data` (and `export.attributes`) entries are ever looked at, by exact name, so
// there is no path to traverse and nothing is extracted. Every error is a fixed sentence: no file content, key or password ever appears in one.
//
// Field paths (1Password support.1password.com/1pux-format; Bitwarden bitwarden.com/help/condition-bitwarden-import):
//   .1pux  export.data -> accounts[].vaults[].items[]; item {state, categoryUuid ('001' = Login), overview{title,url,urls[{url}]},
//          details{loginFields[{designation:'username'|'password',value}], sections[].fields[].value{totp}, notesPlain, password}}
//   .json  {encrypted, items[]}; item {type 1 = login, notes, deletedDate, login{username,password,totp,uris[{uri,match}]}}
const AdmZip = require('adm-zip');
const { toOrigin, parseLogins, LIMITS: CSV } = require('./csv-agent.cjs');
const { tr } = require('./text.cjs');
const totp = require('./totp.cjs');

const MB = 1024 * 1024;
/** `fileBytes`: a .1pux as a whole (attachments included). `dataBytes`: export.data once unzipped (the declared size is checked before anything is inflated,
 *  and the unzipper refuses to inflate past it). `textBytes`: a CSV or Bitwarden JSON file. `items`: logins/notes/cards... walked per file. */
const LIMITS = { fileBytes: 64 * MB, dataBytes: 64 * MB, textBytes: CSV.bytes, items: 20000, vaults: 500 };

const fail = (id, english) => { throw new Error(tr(id, english)); };
const MSG = {
  large8: () => fail('pw.err.tooLarge', 'This file is larger than 8 MB.'),
  large64: () => fail('pw.native.tooLarge', 'This file is larger than 64 MB.'),
  zip: () => fail('pw.native.notOnePux', 'This isn’t a 1Password export. In 1Password choose File, Export, then "1Password Unencrypted Export (.1pux)".'),
  zipData: () => fail('pw.native.badOnePux', 'This 1Password export couldn’t be read.'),
  zipHuge: () => fail('pw.native.onePuxHuge', 'This 1Password export is too large to import.'),
  tooMany: () => fail('pw.native.tooMany', 'This export has more than 20000 items.'),
  encrypted: () => fail('pw.native.encrypted', 'This export is encrypted. Export an unencrypted .json file from Bitwarden.'),
  json: () => fail('pw.native.notBitwarden', 'This doesn’t look like a Bitwarden export. Choose an unencrypted Bitwarden .json file, or export a .csv file from your password manager.'),
  empty: () => fail('pw.csv.empty', 'This file has no passwords in it.'),
};
const str = (value) => (typeof value === 'string' ? value : '');
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const newReasons = () => ({ invalid: 0, empty: 0, tooLong: 0, notLogin: 0, badTotp: 0, archived: 0 });
const skippedOf = (r) => r.invalid + r.empty + r.tooLong + r.notLogin + r.archived;
const asBuffer = (input) => (Buffer.isBuffer(input) ? input : input instanceof Uint8Array ? Buffer.from(input.buffer, input.byteOffset, input.byteLength) : null);

/** A candidate 2FA value (otpauth link or bare key): the normalised object, or undefined. Returns null when `raw` is empty. */
function readTotp(raw) {
  const text = str(raw).trim();
  if (!text) return null;
  try { return totp.parseInput(text); } catch { return undefined; }
}

/** The same checks parseLogins runs on a row, on already-extracted values. Returns the entry, or the reason it was not usable. */
function makeEntry({ rawUrls, username, password, note, rawTotps }, reasons) {
  let origin = null;
  for (const raw of rawUrls) { origin = toOrigin(raw); if (origin) break; }
  if (!origin) { reasons.invalid++; return null; }
  if (!password) { reasons.empty++; return null; }
  if (origin.length > CSV.origin || username.length > CSV.username || password.length > CSV.password || note.length > CSV.note) { reasons.tooLong++; return null; }
  const entry = { origin, username, password, note };
  let tried = false;
  for (const raw of rawTotps) {
    const parsed = readTotp(raw);
    if (parsed === null) continue;
    tried = true;
    if (parsed) { entry.totp = parsed; break; }
  }
  if (tried && !entry.totp) reasons.badTotp++;
  return entry;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 1Password .1pux
// ---------------------------------------------------------------------------------------------------------------------------------
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_EMPTY_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const isZip = (buffer) => buffer.length >= 4 && (buffer.subarray(0, 4).equals(ZIP_MAGIC) || buffer.subarray(0, 4).equals(ZIP_EMPTY_MAGIC));

/** 1Password's login designations: details.loginFields[].designation. Password items keep theirs in details.password. */
function onePuxCredentials(details) {
  const fields = Array.isArray(details?.loginFields) ? details.loginFields : [];
  const pick = (designation) => fields.find((f) => isObject(f) && f.designation === designation && typeof f.value === 'string');
  const username = str(pick('username')?.value);
  let password = str(pick('password')?.value);
  if (!password) password = str(details?.password);
  return { username, password };
}
/** Every section field whose value object carries a `totp` key: an otpauth link or a bare key. */
function onePuxTotps(details) {
  const out = [];
  for (const section of Array.isArray(details?.sections) ? details.sections : []) {
    for (const field of Array.isArray(section?.fields) ? section.fields : []) {
      const value = field && field.value;
      if (isObject(value) && typeof value.totp === 'string') out.push(value.totp);
    }
  }
  return out;
}
const onePuxUrls = (overview) => [...(Array.isArray(overview?.urls) ? overview.urls.map((u) => str(isObject(u) ? u.url : u)) : []), str(overview?.url)].filter(Boolean);
const isArchived = (item) => ['archived', 'trashed', 'deleted'].includes(str(item.state).toLowerCase()) || item.trashed === true || item.archived === true;

/**
 * parseOnePux(buffer): the logins of a 1Password Unencrypted Export. Archived and trashed items and everything that is not a Login (secure
 * notes, cards, identities, documents, standalone password items) are counted and left out.
 * @returns {{entries: object[], skipped: number, reasons: object, format: '1password'}}
 */
function parseOnePux(input) {
  const buffer = asBuffer(input);
  if (!buffer) MSG.zip();
  if (buffer.length > LIMITS.fileBytes) MSG.large64();
  if (!isZip(buffer)) MSG.zip();
  let zip, dataEntry;
  try { zip = new AdmZip(buffer); dataEntry = zip.getEntry('export.data'); } catch { MSG.zipData(); }
  if (!dataEntry || dataEntry.isDirectory) MSG.zip();
  // The declared size is what the unzipper allows the data to inflate to; refuse a bigger one before anything is inflated.
  if (!(dataEntry.header.size >= 0) || dataEntry.header.size > LIMITS.dataBytes) MSG.zipHuge();
  let raw;
  try { raw = dataEntry.getData(); } catch { MSG.zipData(); }
  if (!raw || raw.length > LIMITS.dataBytes) MSG.zipHuge();
  let data;
  try { data = JSON.parse(raw.toString('utf8').replace(/^﻿/, '')); } catch { MSG.zipData(); }
  if (!isObject(data) || !Array.isArray(data.accounts)) MSG.zipData();
  const entries = [], reasons = newReasons();
  let seen = 0, vaults = 0;
  for (const account of data.accounts) {
    for (const vault of Array.isArray(account?.vaults) ? account.vaults : []) {
      if (++vaults > LIMITS.vaults) MSG.tooMany();
      for (const item of Array.isArray(vault?.items) ? vault.items : []) {
        if (++seen > LIMITS.items) MSG.tooMany();
        if (!isObject(item)) { reasons.invalid++; continue; }
        if (isArchived(item)) { reasons.archived++; continue; }
        if (str(item.categoryUuid) !== '001') { reasons.notLogin++; continue; }
        const details = isObject(item.details) ? item.details : {};
        const { username, password } = onePuxCredentials(details);
        const entry = makeEntry({ rawUrls: onePuxUrls(isObject(item.overview) ? item.overview : {}), username, password, note: str(details.notesPlain), rawTotps: onePuxTotps(details) }, reasons);
        if (entry) entries.push(entry);
      }
    }
  }
  if (!seen) MSG.empty();
  return { entries, skipped: skippedOf(reasons), reasons, format: '1password' };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Bitwarden JSON (unencrypted)
// ---------------------------------------------------------------------------------------------------------------------------------
/** Bitwarden URI match type 5 is "Never": the address is not one to fill on. */
const NEVER = 5;
const looksEncrypted = (data) => data.encrypted === true || typeof data.encKeyValidation_DO_NOT_EDIT === 'string';

/**
 * parseBitwardenJson(text): the logins (type 1) of an unencrypted Bitwarden export. An encrypted export is refused with a fixed message.
 * Notes (2), cards (3), identities (4) and anything else are counted and left out; so are items in the trash.
 */
function parseBitwardenJson(text) {
  if (typeof text !== 'string') MSG.json();
  if (Buffer.byteLength(text, 'utf8') > LIMITS.textBytes) MSG.large8();
  let data;
  try { data = JSON.parse(text.replace(/^﻿/, '')); } catch { MSG.json(); }
  if (!isObject(data)) MSG.json();
  if (looksEncrypted(data)) MSG.encrypted();
  if (!Array.isArray(data.items)) MSG.json();
  if (data.items.length > LIMITS.items) MSG.tooMany();
  const entries = [], reasons = newReasons();
  for (const item of data.items) {
    if (!isObject(item)) { reasons.invalid++; continue; }
    if (item.deletedDate) { reasons.archived++; continue; }
    if (item.type !== 1) { reasons.notLogin++; continue; }
    const login = isObject(item.login) ? item.login : {};
    const rawUrls = (Array.isArray(login.uris) ? login.uris : []).filter((u) => isObject(u) && u.match !== NEVER).map((u) => str(u.uri)).filter(Boolean);
    const entry = makeEntry({ rawUrls, username: str(login.username), password: str(login.password), note: str(item.notes), rawTotps: [login.totp] }, reasons);
    if (entry) entries.push(entry);
  }
  if (!data.items.length) MSG.empty();
  return { entries, skipped: skippedOf(reasons), reasons, format: 'bitwarden' };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Sniffing
// ---------------------------------------------------------------------------------------------------------------------------------
const extensionOf = (name) => { const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };

/**
 * parseExport(buffer, name): any file the Import dialog accepts. The content decides (a ZIP by its magic bytes, JSON by its first character),
 * the extension only settles what an unreadable file was meant to be (so a broken ".1pux" says it is not a 1Password export instead of
 * being read as a CSV). Everything else is the CSV path, unchanged.
 * @returns {{entries, skipped, reasons, format?: string}}
 */
function parseExport(input, name = '') {
  const buffer = typeof input === 'string' ? Buffer.from(input, 'utf8') : asBuffer(input);
  if (!buffer) fail('pw.csv.notText', 'Not a text file.');
  const ext = extensionOf(name);
  if (isZip(buffer) || ext === '1pux') return parseOnePux(buffer);
  if (buffer.length > LIMITS.textBytes) MSG.large8();
  const text = buffer.toString('utf8');
  const first = text.replace(/^﻿/, '').trimStart()[0];
  if (first === '{' || first === '[' || ext === 'json') return parseBitwardenJson(text);
  return parseLogins(text);
}

module.exports = { parseExport, parseOnePux, parseBitwardenJson, isZip, LIMITS };
