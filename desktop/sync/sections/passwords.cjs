'use strict';
// Round 4, sync: saved passwords (section `passwords`), applied quietly. Items are the vault's login records, ids kept:
//   {id, origin, username, password, note, createdAt, updatedAt}      kind `login` only: never the email-mask rows, the mask service's connection or the "never save" rows
// Each item travels inside the section package, which is sealed with the section key (AES-256-GCM under HKDF(dataKey, "acira-sync-v1/passwords")): the vault's own key and files never leave the computer, and the password export and
// import are unchanged. Merge by id with the engine's three-way rule; an item BOTH computers changed goes to the newer `updatedAt` (a tie: the account's). Removals follow the base-copy rule.
//
// OFF AT FOUR LEVELS, all of which must hold at the moment of use (`eligible`):
//   1. the constant PASSWORDS_SYNC_ENABLED (sync-config.cjs; test variable ACIRA_SYNC_PASSWORDS=1),
//   2. real protected storage on this computer: the vault's own `keys.available()` AND the stricter rule the account store uses (no Linux `basic_text` or `unknown` backend),
//   3. two-step sign-in is on for the account (`accounts.twoStepOn(profileId)`, cached by the account side; a missing function reads as false),
//   4. the person's own switch for this profile in the Sync group (`optIn`: off until they turn it on, never part of the first choice).
// Never logged: no record, no field of one. Errors carry only a code. The base copy (what was last synced) holds passwords, so it is written only SEALED by the vault's own key (`sealBase`/`openBase`), never as plain JSON.
const { kindEnabled } = require('../sync-config.cjs');
const { MAX_RECORDS } = require('../../passwords/vault.cjs');

const FIELDS = ['id', 'origin', 'username', 'password', 'note', 'createdAt', 'updatedAt'];
const ID = /^[0-9a-f]{32}$/;
const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
/** A login as the package carries it: only these fields, the right types, or null (an item that is not a login of ours). */
function cleanItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
  if (typeof raw.origin !== 'string' || !raw.origin || typeof raw.password !== 'string' || !raw.password) return null;
  const createdAt = num(raw.createdAt, 0);
  return { id: raw.id, origin: raw.origin, username: typeof raw.username === 'string' ? raw.username : '', password: raw.password, note: typeof raw.note === 'string' ? raw.note : '', createdAt, updatedAt: num(raw.updatedAt, createdAt) };
}
const sorted = (items) => [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** `deps.passwords()` gives the vault (desktop/passwords/vault.cjs) and is only called when it is needed; `deps.protectedStorage()` is the account store's stricter protected-storage question; `deps.kindEnabled(kind)` is for tests. */
function createPasswordsSection(deps) {
  const vault = () => { const found = typeof deps.passwords === 'function' ? deps.passwords() : null; if (!found) throw Object.assign(new Error('passwords: not available'), { code: 'not-available' }); return found; };
  const switchOn = () => (typeof deps.kindEnabled === 'function' ? deps.kindEnabled('passwords') === true : kindEnabled('passwords'));
  const protectedHere = () => { try { return vault().available() === true && typeof deps.protectedStorage === 'function' && deps.protectedStorage() === true; } catch { return false; } };
  return {
    section: 'passwords', title: 'Passwords', available: true, quiet: true, applied: 'background', mode: 'merge', limit: MAX_RECORDS, optIn: true,
    eligible: ({ twoStepOn }) => switchOn() && twoStepOn === true && protectedHere(),
    async read(profileId) { return sorted(vault().syncRead(profileId).map(cleanItem).filter(Boolean)); },
    /** The newer `updatedAt` wins an item both computers changed; equal: the account's. */
    resolve(here, server) { return num(here.updatedAt, 0) > num(server.updatedAt, 0) ? here : server; },
    /** First sync: the same login (same site and username) on both computers is ONE item, the account's id. */
    join(here, server) {
      const key = (item) => `${item.origin}\0${item.username}`;
      const taken = new Map(server.map((item) => [key(item), item.id]));
      const claimed = new Set(), idMap = new Map();
      for (const item of sorted(here)) { const found = taken.get(key(item)); if (found && !claimed.has(found) && found !== item.id) { claimed.add(found); idMap.set(item.id, found); } }
      return { idMap, items: here.map((item) => ({ ...item, id: idMap.get(item.id) ?? item.id })) };
    },
    rekey(profileId, idMap) { if (idMap.size) vault().syncRekey(profileId, idMap); },
    async apply(profileId, plan) {
      const wanted = [...(plan.add || []), ...(plan.change || [])], accepted = [], skipped = [];
      for (const item of wanted) { const clean = cleanItem(item); if (clean) accepted.push(clean); else skipped.push(item && typeof item.id === 'string' ? item.id : ''); }
      const out = vault().syncApply(profileId, { put: accepted, remove: plan.remove || [] });
      return { skipped: [...skipped, ...out.skipped] };
    },
    /** The base copy, sealed (the engine calls these in place of plain JSON). */
    sealBase: (items, profileId) => vault().sealText(profileId, JSON.stringify(items)),
    openBase: (sealed, profileId) => JSON.parse(vault().openText(profileId, sealed)),
  };
}

module.exports = { createPasswordsSection, cleanItem, FIELDS };
