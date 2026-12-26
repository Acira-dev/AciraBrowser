'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// TEST ONLY. ACIRA_PASSWORDS_TEST_SEED=<json file> puts fixture logins and cards into the vault of an isolated test run, so a QA run (Q's
// vault.login-fill, the CP2 gate) has something to fill without a person typing a password into a dialog first.
//
// It works ONLY when all of these hold, and otherwise refuses and says why on the console (never a value):
//   - the run is unpackaged (`packaged === false`, main passes `app.isPackaged`)
//   - ACIRA_PASSWORDS_TEST_GATE=allow (the Windows Hello stand-in is on, so the run is already a test run)
//   - ACIRA_BROWSER_TEST_DATA points INSIDE a `.scratch` folder (an isolated test profile, never the person's own data)
// A packaged build on the person's own profile drops the variable before anything reads it (desktop/test-hooks.cjs HOOK_ENV), and this module
// checks the same conditions again, so a later change that forgets one still fails closed.
//
// File format (fixture secrets only; the file is read once, never logged):
//   { "profiles": { "*": { "logins": [{ "origin": "http://login-fx.test:4777", "username": "demo@login.test", "password": "..." }],
//                          "cards":  [{ "number": "4242424242424242", "cardholder": "Fixture Holder", "expiryMonth": 12, "expiryYear": 2099, "nickname": "Fixture Visa" }] },
//                   "<profileId>": { ... } } }
//   or, shorthand for the "*" profile:  { "logins": [...], "cards": [...] }
// "*" = every profile the vault is asked about (profile ids are generated per test profile, so a rig cannot know them in advance); a profile id
// listed by name is seeded in addition. A profile is seeded the first time the UNLOCKED vault is read for it (status / list / all / cards /
// match / get / item metadata), and an item that already exists is left alone, so a second run does not duplicate anything.
const fs = require('node:fs');
const path = require('node:path');
const {normalizeOrigin} = require('./origin-match.cjs');
const {testSwitchesAllowed} = require('./gate.cjs');

const MAX_BYTES = 256 * 1024;
const MAX_ITEMS = 200;
// Vault methods whose first argument is a profile id and which are called with the vault unlocked: the first call per profile seeds it.
const READERS = ['status', 'list', 'all', 'cards', 'never', 'match', 'get', 'itemMetadata', 'cardMetadata', 'captureItemStamp'];

const inside = (dir, marker) => path.resolve(String(dir)).split(/[\\/]+/).some(part => (process.platform === 'win32' ? part.toLowerCase() === marker : part === marker));

/** {ok:true} or {ok:false, reason} (plain words, no values). */
function seedAllowed({env = process.env, packaged} = {}) {
  // The same switch every other password test variable sits behind: unpackaged AND an isolated test profile (ACIRA_BROWSER_TEST_DATA).
  if (packaged !== false || !testSwitchesAllowed({env, packaged})) return {ok: false, reason: packaged !== false ? 'this is a packaged build (or the caller did not say it is unpackaged)' : 'ACIRA_BROWSER_TEST_DATA is not set'};
  if (env.ACIRA_PASSWORDS_TEST_GATE !== 'allow') return {ok: false, reason: 'ACIRA_PASSWORDS_TEST_GATE is not "allow"'};
  const data = env.ACIRA_BROWSER_TEST_DATA;
  if (!data || !String(data).trim()) return {ok: false, reason: 'ACIRA_BROWSER_TEST_DATA is not set'};
  if (!path.isAbsolute(String(data)) || !inside(data, '.scratch')) return {ok: false, reason: 'ACIRA_BROWSER_TEST_DATA is not an absolute path inside a .scratch folder'};
  return {ok: true};
}

const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

function cleanLogin(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const origin = normalizeOrigin(raw.origin);
  if (!origin || !isText(raw.password, 1024)) return null;
  const username = typeof raw.username === 'string' && raw.username.length <= 512 ? raw.username : '';
  const note = typeof raw.note === 'string' && raw.note.length <= 4096 ? raw.note : undefined;
  // SEC-REAL-1 r2: a fixture 2FA setup key (base32 or otpauth://), set with the vault's own setTotp after the login is saved (campaign VLT-4)
  const totp = typeof raw.totp === 'string' && raw.totp.length > 0 && raw.totp.length <= 512 ? raw.totp : undefined;
  return {origin, username, password: raw.password, ...(note === undefined ? {} : {note}), ...(totp === undefined ? {} : {totp})};
}

function cleanCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const number = String(raw.number || '').replace(/[\s-]/g, '');
  const month = Number(raw.expiryMonth), year = Number(raw.expiryYear);
  if (!/^\d{12,19}$/.test(number) || !Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2000 || year > 2200) return null;
  return {
    number,
    cardholder: typeof raw.cardholder === 'string' ? raw.cardholder.slice(0, 120) : '',
    expiryMonth: month, expiryYear: year,
    nickname: typeof raw.nickname === 'string' ? raw.nickname.slice(0, 80) : '',
  };
}

/** Reads and validates the seed file -> Map(profileId | '*' -> {logins, cards}); throws a short message (never file content). */
function readPlan(file, fsApi = fs) {
  let size;
  try { size = fsApi.statSync(file).size; } catch { throw new Error('the seed file cannot be read'); }
  if (size > MAX_BYTES) throw new Error('the seed file is larger than 256 KB');
  let json;
  try { json = JSON.parse(fsApi.readFileSync(file, 'utf8')); } catch { throw new Error('the seed file is not valid JSON'); }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('the seed file must be a JSON object');
  const profiles = json.profiles && typeof json.profiles === 'object' && !Array.isArray(json.profiles) ? json.profiles : {'*': json};
  const plan = new Map();
  let count = 0;
  for (const [profileId, body] of Object.entries(profiles)) {
    if (profileId !== '*' && !/^[A-Za-z0-9_.:-]{1,120}$/.test(profileId)) continue;
    if (!body || typeof body !== 'object') continue;
    const logins = (Array.isArray(body.logins) ? body.logins : []).slice(0, MAX_ITEMS).map(cleanLogin).filter(Boolean);
    const cards = (Array.isArray(body.cards) ? body.cards : []).slice(0, MAX_ITEMS).map(cleanCard).filter(Boolean);
    count += logins.length + cards.length;
    plan.set(profileId, {logins, cards});
  }
  if (count === 0) throw new Error('the seed file has no usable login or card');
  return plan;
}

/**
 * Hooks the real passwords service (createPasswords' return value). Returns {installed, reason?, seeded: () => Set}.
 * `log` gets plain sentences only.
 */
function installTestSeed({service, env = process.env, packaged, log = message => console.warn('[passwords] ' + message), fsApi = fs} = {}) {
  const file = env.ACIRA_PASSWORDS_TEST_SEED;
  if (!file) return {installed: false};
  const verdict = seedAllowed({env, packaged});
  if (!verdict.ok) {
    log('ACIRA_PASSWORDS_TEST_SEED ignored: ' + verdict.reason + '.');
    return {installed: false, reason: verdict.reason};
  }
  const vault = service && service.vault;
  if (!vault || typeof vault.save !== 'function') return {installed: false, reason: 'no vault'};
  let plan;
  try { plan = readPlan(path.resolve(String(file)), fsApi); } catch (error) {
    log('ACIRA_PASSWORDS_TEST_SEED ignored: ' + (error && error.message ? error.message : 'unreadable') + '.');
    return {installed: false, reason: 'unreadable'};
  }
  const save = vault.save.bind(vault), saveCard = vault.saveCard.bind(vault);
  const seeded = new Set();
  const seedProfile = profileId => {
    if (seeded.has(profileId) || typeof profileId !== 'string') return;
    seeded.add(profileId); // before saving: save() reads through the wrapped methods too
    let added = 0;
    for (const body of [plan.get('*'), plan.get(profileId)]) {
      if (!body) continue;
      for (const login of body.logins) {
        try {
          const {totp, ...fields} = login;
          const out = save(profileId, fields);
          if (out && out.created) added++;
          if (totp && out && out.id && typeof vault.setTotp === 'function') vault.setTotp(profileId, out.id, totp);
        } catch { /* one bad item must not stop the run */ }
      }
      for (const card of body.cards) { try { const out = saveCard(profileId, card); if (out && out.status === 'saved') added++; } catch { /* ditto */ } }
    }
    log('ACIRA_PASSWORDS_TEST_SEED: ' + added + ' fixture item(s) added to a test vault profile.');
  };
  for (const name of READERS) {
    const original = vault[name];
    if (typeof original !== 'function') continue;
    vault[name] = function seededReader(profileId, ...rest) {
      if (!vault.locked) seedProfile(profileId);
      return original.call(vault, profileId, ...rest);
    };
  }
  return {installed: true, seeded: () => new Set(seeded)};
}

module.exports = {installTestSeed, seedAllowed, readPlan};
