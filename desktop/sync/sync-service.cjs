'use strict';
// Launch plan, sync (plan Part 5): the main-process engine. It runs ONLY when sync is switched on (sync-config.cjs SYNC_ENABLED, or ACIRA_SYNC_ENABLED=1 on a test profile) AND accounts are on AND the profile is
// signed in (`accounts.sessionFor(profileId)` gives a session, never for a private, Tor or secured profile): otherwise there is no timer, no request and the view says `available: false`.
//
//   WHAT RUNS WHEN   about 20 s after start(), then every 2 hours (up to 10 minutes later, so installs do not all ask together); 2 minutes after the person changed something synced (`noteChange`), but at most once
//                    every 10 minutes; on "Sync now"; after a failure again after 1, 5 and 30 minutes, then with the next round. Never while quitting (`stop()`), never blocks start or quit (every run is on a timer
//                    and every wait is a request with its own timeout). Only profiles whose switch is ON have a timer at all; the switch is OFF until the person turns it on (`sync.set-on`).
//   ONE ROUND        `GET state` (the only regular call); then, per section that is on and available: nothing if the server still holds the version this computer last synced and nothing changed here; else fetch,
//                    open, merge three ways (sync-merge.cjs), apply what changed here (adapters, sections/), seal and upload with compare-and-swap, up to 3 lost races, then the next round.
//   DEFERRED SECTIONS  (Spaces, look, settings: they move things on screen) never apply in a background round: when the server changed they are only counted as `waiting`; local-only changes still go up while the
//                    server has not moved. They apply on "Sync now". (The plan wants them applied at launch before the window shows; start() cannot wait for the network, so they wait for "Sync now".)
//   LOCAL STATE      <directory>/<profileId>/sync.json (the switches, this computer's id, the highest version seen of every package, the key check the copies belong to) and base-<section>.json (what was last synced: the
//                    BASE of the merge), all written whole and atomically. A change of the account's data key (its key check) makes this computer forget its bases and versions: the next sync is a first sync
//                    with "add"; packages sealed with an older data key are ignored and never delete anything here. Nothing secret is written: never the data key, a section key or a token.
//   REFUSES          a package whose version is lower than one already seen (a rolled-back copy), a package that does not open (it is never overwritten), a section over its limit or over 4 MB, a write the server refuses
//                    (the quota, the service's switch): each is that section's own status, the rest of the round goes on.
// THE FIRST CHOICE   The first time the master switch is turned on for a profile (no `firstChoice` in its sync.json) the switch is only PENDING: nothing runs, no timer is set, nothing is sent, and every kind reads as off, until the
//                    person confirms (`sync.first-choice {sections, mode}`): the chosen kinds become ON, the rest OFF, `firstChoice` is stored and the first round is due in 3 s. Mode 'add' is the ordinary first sync (this
//                    computer's things join the account's); mode 'account-only' pulls only: what is only on this computer is not added and never uploaded (its ids are kept in `excluded`, so a later round does not add them
//                    either). Nothing is ever deleted here in either mode. `sync.first-choice-cancel` turns a pending switch off again. While it is pending the view carries the counts of what is on this computer (read locally).
// ROUND 4 (passwords, history, sign-back-in list, identity): an adapter may say more about itself.
//   eligible({profileId, twoStepOn})   asked at every use: false = "not available" (its own constant is off, no protected storage, no two-step sign-in...): never read, uploaded or listed
//   optIn: true                        passwords: OFF until the person turns that row on; it is never in the first choice and never turned on by it
//   hidden: true                       identity: no row and no switch; it runs whenever sync does (its own one-time choice is `sync.identity-choice`)
//   follows: 'history'                 history-removed: no row; it follows the switch of that kind
//   sealBase / openBase                the base copy of a secret kind (passwords) is written only through these (the operating system's protected storage), never as plain JSON
//   resolve(here, server)              picks the winner of an item both computers changed (passwords: the newer `updatedAt`)
//   mode 'days'                        history: one package per computer per day (part = computer id + day), the other computers' days are handed to `absorb`
//   mode 'identity'                    the engine's identity round (sync-identity.cjs)
//   read / localDays / absorb get a last argument `ctx` = {computerId, now, load(name), save(name, value)}: a small private file of the adapter's own in the profile's sync folder (base-<name>.json; ids and times only, never content)
// The interface's requests (`sync.state`, `sync.now`, `sync.set-section {section, on}`, `sync.set-on {on}`, `sync.first-choice {sections, mode}`, `sync.first-choice-cancel`, `sync.identity-choice {keep}`) carry `profileId`, which must be the window's active profile (the same rule as account.*); anything else
// is refused and nothing is written.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('../atomic-file.cjs');
const { createSyncClient } = require('./sync-client.cjs');
const { seal, open } = require('./sync-crypto.cjs');
const { syncRound, planOf, canonical } = require('./sync-merge.cjs');
const rendererBridge = require('./renderer-bridge.cjs');

const MINUTE = 60 * 1000, HOUR = 60 * MINUTE;
const LAUNCH_DELAY = 20 * 1000, EVERY = 2 * HOUR, JITTER = 10 * MINUTE, AFTER_CHANGE = 2 * MINUTE, MIN_GAP = 10 * MINUTE, BACKOFF = [1 * MINUTE, 5 * MINUTE, 30 * MINUTE], NOW_DELAY = 3000;
/** The account quota the server starts with (the service's setting `quota_bytes` is closed to the app, so this is what the view shows as the limit). */
const STORAGE_LIMIT = 16777216;
const MAX_PARTS = 20, SAFE_PROFILE = /^[A-Za-z0-9_.:-]{1,120}$/, MAX_FILE = 64 * 1024 * 1024;
const SECTION_NAME = /^[a-z-]{1,24}$/;
const FIELDS = { state: ['profileId'], now: ['profileId'], setSection: ['profileId', 'section', 'on'], setOn: ['profileId', 'on'], firstChoice: ['profileId', 'sections', 'mode'], firstChoiceCancel: ['profileId'], identityChoice: ['profileId', 'keep'], bridgeAnswer: ['profileId', 'id', 'ok', 'value'], otherTabs: ['profileId'] };
const ROUTES = { 'sync.state': 'state', 'sync.now': 'now', 'sync.set-section': 'setSection', 'sync.set-on': 'setOn', 'sync.first-choice': 'firstChoice', 'sync.first-choice-cancel': 'firstChoiceCancel', 'sync.identity-choice': 'identityChoice', 'sync.bridge-answer': 'bridgeAnswer', 'sync.other-tabs': 'otherTabs' };
const KEEP = ['mine', 'account'];
const DAY_PUTS = 100, DAY_FETCHES = 100, HISTORY_KEEP = 5000;
const MODES = ['add', 'account-only'];
const fail = (message) => { throw new Error(message); };
/** A failure that ends the round (the network, the server, the token): back-off applies. */
class RoundStop extends Error { constructor(code) { super(code); this.code = code; } }
/** A failure of one section: its own status, the round goes on. */
class SectionStop extends Error { constructor(code) { super(code); this.code = code; } }

function createSyncService({
  directory, enabled = false, accounts = { sessionFor: () => null }, sections = () => [], send, profiles = () => [], getSession = () => null, routeReady = () => true,
  bridge = rendererBridge.shared, emit = () => {}, now = Date.now, random = crypto.randomBytes, fileSystem = fs, onWarning = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, applyAtLaunch = false, writerLabel = null,
}) {
  const on = () => (typeof enabled === 'function' ? enabled() === true : enabled === true);
  const runtime = new Map();     // profileId -> {timer, due, backoff, running, lastRunAt, lastSyncAt, lastError, waiting:Map, status:Map, usage, offers, counts, others}
  const local = new Map();       // profileId -> the sync.json contents, loaded once
  let stopped = false, started = false, launchTimer = null;

  /** The account side's cached answer to "is two-step sign-in on?" (a missing function, an error or anything but true is false). */
  const twoStep = (profileId) => { try { return typeof accounts.twoStepOn === 'function' && accounts.twoStepOn(profileId) === true; } catch { return false; } };
  /** Can this adapter be used for this profile right now? Its own switch constant, protected storage, two-step sign-in: whatever it asks of the moment. */
  const usable = (adapter, profileId) => {
    if (!adapter.available) return false;
    if (typeof adapter.eligible !== 'function') return true;
    try { return adapter.eligible({ profileId, twoStepOn: twoStep(profileId) }) === true; } catch { return false; }
  };
  /** Kinds that have a row and a place in the first choice: usable, and neither hidden, opt-in nor a follower. */
  const choosable = (adapter, profileId) => usable(adapter, profileId) && !adapter.hidden && !adapter.optIn && !adapter.follows;
  const ordinary = (profileId) => profiles().some((profile) => profile.id === profileId && !profile.private && !profile.tor);
  const listed = () => { try { return sections().filter((section) => section && SECTION_NAME.test(section.section)); } catch { return []; } };
  const known = (name) => listed().find((section) => section.section === name) || null;
  const dirOf = (profileId) => { if (typeof profileId !== 'string' || !SAFE_PROFILE.test(profileId)) throw new Error('Unknown profile.'); return path.join(directory, profileId); };
  const fileOf = (profileId, name) => path.join(dirOf(profileId), name);
  const stateOf = (profileId) => { let value = runtime.get(profileId); if (!value) { value = { timer: null, due: null, backoff: 0, running: null, lastRunAt: 0, lastSyncAt: 0, lastError: null, waiting: new Map(), status: new Map(), usage: 0, offers: {}, counts: {}, others: new Map(), skipped: new Map(), here: {}, more: false, identityChoice: null, listing: {}, ownSeen: new Set(), nudge: null }; runtime.set(profileId, value); } return value; };

  // ------------------------------------------------------------------------------------------------ local files
  const readJson = (file) => {
    try { const text = fileSystem.readFileSync(file, 'utf8'); if (text.length > MAX_FILE) return null; return JSON.parse(text); } catch { return null; }
  };
  const writeJson = (file, value) => { fileSystem.mkdirSync(path.dirname(file), { recursive: true }); writeFileAtomic(file, JSON.stringify(value), { mode: 0o600, fileSystem }); };
  /** The profile's own sync file: {v, computerId, on, sections:{name:bool}, keyCheck, seen:{"section|part":version}, own:{section:{version,digest}}, lastSyncAt, firstChoice?:{mode, at} (absent until the person confirms the first choice),
   excluded:{section:[ids set aside by "use only the account"]}, pullFirst:{section:true} (pull-only until that section's first merge)}. */
  function load(profileId) {
    if (local.has(profileId)) return local.get(profileId);
    const raw = readJson(fileOf(profileId, 'sync.json'));
    const value = raw && raw.v === 1 && typeof raw.computerId === 'string' ? raw : { v: 1, computerId: random(8).toString('hex'), on: false, sections: {}, keyCheck: null, seen: {}, own: {}, lastSyncAt: 0 };
    value.sections = value.sections && typeof value.sections === 'object' ? value.sections : {}; value.seen = value.seen && typeof value.seen === 'object' ? value.seen : {}; value.own = value.own && typeof value.own === 'object' ? value.own : {};
    value.excluded = value.excluded && typeof value.excluded === 'object' ? value.excluded : {}; value.pullFirst = value.pullFirst && typeof value.pullFirst === 'object' ? value.pullFirst : {};
    local.set(profileId, value);
    stateOf(profileId).lastSyncAt = Number.isFinite(value.lastSyncAt) ? value.lastSyncAt : 0;
    return value;
  }
  const save = (profileId) => { try { writeJson(fileOf(profileId, 'sync.json'), load(profileId)); } catch (error) { onWarning(`Sync: could not save (${error.code || 'error'}).`); } };
  const baseFile = (profileId, name) => fileOf(profileId, `base-${name}.json`);
  /** The base copy. A kind with secrets (`sealBase`/`openBase`: passwords) keeps it only sealed by the operating system's protected storage; one that cannot be opened reads as "no base" (the next sync is a first sync with "add": nothing is lost). */
  const loadBase = (profileId, name, keyCheck, adapter = null) => {
    const raw = readJson(baseFile(profileId, name));
    if (!raw || raw.v !== 1 || raw.keyCheck !== keyCheck || !Number.isSafeInteger(raw.version)) return null;
    if (adapter && typeof adapter.openBase === 'function') { try { const items = adapter.openBase(raw.sealed, profileId); return Array.isArray(items) ? { v: 1, keyCheck: raw.keyCheck, version: raw.version, items } : null; } catch { return null; } }
    return Array.isArray(raw.items) ? raw : null;
  };
  const saveBase = (profileId, name, value, adapter = null) => writeJson(baseFile(profileId, name), adapter && typeof adapter.sealBase === 'function' ? { v: 1, keyCheck: value.keyCheck, version: value.version, sealed: adapter.sealBase(value.items, profileId) } : { v: 1, ...value });
  /** What an adapter gets as its last argument: a private little file of its own (ids and times, never content) and this computer's id. */
  const contextOf = (profileId) => ({
    computerId: load(profileId).computerId, now: now(),
    load: (name) => { const raw = readJson(baseFile(profileId, name)); return raw && raw.v === 1 ? raw.value ?? null : null; },
    save: (name, value) => writeJson(baseFile(profileId, name), { v: 1, value }),
  });
  const forgetBases = (profileId) => { try { for (const file of fileSystem.readdirSync(dirOf(profileId))) if (file.startsWith('base-')) fileSystem.rmSync(path.join(dirOf(profileId), file), { force: true }); } catch { /* none */ } };
  /** Every local sync file of the profile (sync.json and the base copies). */
  const wipe = (profileId) => { try { local.delete(profileId); fileSystem.rmSync(dirOf(profileId), { recursive: true, force: true }); } catch { /* gone is the goal */ } };
  /** Has the person made the first choice for this profile? Until then nothing runs and every kind counts as off. */
  const chosen = (profileId) => { const value = load(profileId).firstChoice; return Boolean(value && typeof value === 'object' && MODES.includes(value.mode)); };
  /** The switch is on AND the first choice is made: the only state in which a timer, a round or a request may exist. */
  const ready = (profileId) => load(profileId).on === true && chosen(profileId);
  const switchOn = (profileId, adapter) => {
    if (!chosen(profileId)) return false;
    if (adapter.hidden) return true;
    const value = load(profileId).sections[adapter.follows || adapter.section];
    return adapter.optIn ? value === true : value !== false;
  };
  const excludedOf = (profileId, name) => { const list = load(profileId).excluded?.[name]; return new Set(Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []); };
  const seenKey = (name, part) => `${name}|${part}`;

  // ------------------------------------------------------------------------------------------------ scheduling
  const clearDue = (profileId) => { const rt = stateOf(profileId); if (rt.timer) clearTimer(rt.timer); rt.timer = null; rt.due = null; };
  /** Run this profile at `at` (a time): an earlier time wins over a later one already set (`force` replaces it). */
  function setDue(profileId, at, force = false) {
    if (stopped || !on() || !ready(profileId)) return;
    const rt = stateOf(profileId);
    if (!force && rt.due !== null && rt.due <= at) return;
    clearDue(profileId);
    rt.due = at;
    rt.timer = setTimer(() => { rt.timer = null; rt.due = null; void tick(profileId); }, Math.max(0, at - now()));
    rt.timer?.unref?.();
  }
  const regular = () => now() + EVERY + Math.floor((random(2).readUInt16BE(0) / 65535) * JITTER);
  async function tick(profileId) {
    if (stopped || !on()) return;
    try { await run(profileId, { manual: false }); } catch (error) { onWarning(`Sync: a round stopped (${error?.code || 'error'}).`); }
  }

  // ------------------------------------------------------------------------------------------------ one round
  const summary = (profileId, name) => stateOf(profileId).status.get(name) || null;
  const setStatus = (profileId, name, status) => stateOf(profileId).status.set(name, status);

  /** What a section's package holds, from its header row and (when needed) the package itself. */
  async function serverOf({ client, dataKey, userId, keyCheck, profileId }, name, part, header, base, { download = true } = {}) {
    const rt = load(profileId), key = seenKey(name, part);
    if (!header) return { items: [], version: 0, foreign: false };
    const floor = rt.seen[key] || 0;
    if (header.version < floor) throw new SectionStop('rollback');
    if (header.keyCheck !== keyCheck) return { items: [], version: header.version, foreign: true }; // an older data key's package: ignored, never deleted from here
    if (base && base.version === header.version) return { items: base.items, version: header.version, foreign: false };
    if (!download) return { items: null, version: header.version, foreign: false };
    const fetched = await client.get(name, part);
    if (!fetched.ok) throw new RoundStop(fetched.error);
    if (!fetched.row) return { items: [], version: 0, foreign: false };
    if (fetched.row.version < floor) throw new SectionStop('rollback');
    if (fetched.row.keyCheck !== keyCheck) return { items: [], version: fetched.row.version, foreign: true };
    const opened = await open(dataKey, { userId, section: name, part, version: fetched.row.version }, fetched.row.sealed);
    const value = opened && opened.value;
    if (!value || value.v !== 1 || !Array.isArray(value.items)) throw new SectionStop('unreadable'); // never overwritten
    rt.seen[key] = Math.max(rt.seen[key] || 0, fetched.row.version);
    return { items: value.items, version: fetched.row.version, foreign: false };
  }

  /** Seal and write one package: the first write, or the compare-and-swap. Resolves {ok, version} | {conflict}; throws the failures that end the round or the section. */
  async function put(context, adapter, name, part, items, version) {
    const { client, dataKey, userId, keyCheck } = context;
    if (items.length > (adapter.limit || 0)) throw new SectionStop('too_many');
    const next = version === 0 ? 1 : version + 1;
    let sealed;
    try { sealed = await seal(dataKey, { userId, section: name, part, version: next }, { v: 1, items }); } catch (error) { throw new SectionStop(error?.code === 'too-large' ? 'too_large' : 'failed'); }
    const parts = { keyCheck, sealed: sealed.sealed, size: sealed.size };
    const answer = version === 0 ? await client.create(name, part, parts) : await client.update(name, part, version, parts);
    if (answer.ok) {
      const kept = { section: name, part, version: next, keyCheck, size: sealed.size, writer: '', updatedAt: '' };
      const at = context.rows.findIndex((row) => row.section === name && row.part === part);
      if (at >= 0) context.rows[at] = kept; else context.rows.push(kept);
      return { ok: true, version: next };
    }
    if (answer.error === 'conflict') return { conflict: true };
    if (answer.error === 'quota' || answer.error === 'too_large') throw new SectionStop(answer.error);
    throw new RoundStop(answer.error === 'immutable' || answer.error === 'version' ? 'failed' : answer.error);
  }

  async function mergeSection(context, adapter, { manual }) {
    const { profileId, keyCheck, rows } = context, name = adapter.section, rt = load(profileId);
    const header = rows.find((row) => row.section === name && row.part === '') || null;
    let base = loadBase(profileId, name, keyCheck, adapter);
    const canApply = adapter.quiet || manual || applyAtLaunch;
    const server = await serverOf(context, name, '', header, base, { download: canApply });
    // A deferred section in a background round: while the server holds what we last synced, local changes may go up; if it moved (or this is a first sync that has something to adopt), the section only waits
    if (server.items === null) { stateOf(profileId).waiting.set(name, true); return { status: 'waiting' }; }
    let here = await adapter.read(profileId);
    // A first sync: the same thing on both computers becomes one
    if (!base && server.items.length && adapter.join) {
      const joined = adapter.join(here, server.items);
      if (joined.idMap.size) { await adapter.rekey(profileId, joined.idMap); here = await adapter.read(profileId); }
    }
    // "Use only the account": what is only on this computer is set aside (its ids are kept) and neither uploaded now nor later; it is never removed. An id the account holds by now is an ordinary item again.
    const pull = Boolean(rt.pullFirst && rt.pullFirst[name]);
    const serverIds = new Set(server.items.map((item) => item.id));
    if (pull && !base) { rt.excluded ||= {}; rt.excluded[name] = here.map((item) => item.id).filter((id) => !serverIds.has(id)); }
    if (pull) { delete rt.pullFirst[name]; save(profileId); }
    const aside = excludedOf(profileId, name);
    if (aside.size) {
      const present = new Set(here.map((item) => item.id));
      const kept = [...aside].filter((id) => present.has(id) && !serverIds.has(id));
      if (kept.length !== aside.size) { rt.excluded[name] = kept; save(profileId); }
      aside.clear(); for (const id of kept) aside.add(id);
      here = here.filter((item) => !aside.has(item.id));
    }
    const visible = async () => { const all = await adapter.read(profileId); return aside.size ? all.filter((item) => !aside.has(item.id)) : all; };
    let first = true, skipped = new Set(), current = here;
    const result = await syncRound({
      base: base ? base.items : [], here,
      readServer: async () => {
        if (first) { first = false; return { items: server.items, version: server.version }; }
        const again = await context.client.state();
        if (!again.ok) throw new RoundStop(again.error);
        const row = again.rows.find((entry) => entry.section === name && entry.part === '') || null;
        const fresh = await serverOf(context, name, '', row, null);
        return { items: fresh.items, version: fresh.version };
      },
      writeServer: (items, version) => put(context, adapter, name, '', items, version),
      applyHere: async (items) => {
        if (!canApply) throw new SectionStop('failed'); // cannot happen: a deferred section only reaches here with the server where it was
        const outcome = await adapter.apply(profileId, { ...planOf(current, items) });
        for (const id of outcome?.skipped || []) skipped.add(id);
        current = await visible();
      },
      keepBoth: adapter.keepBoth || null, resolve: adapter.resolve || null,
    });
    if (result.status === 'busy') return { status: 'busy' };
    const kept = result.base.filter((item) => !skipped.has(item.id));
    saveBase(profileId, name, { keyCheck, version: result.version, items: kept }, adapter);
    rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, result.version);
    stateOf(profileId).waiting.delete(name);
    stateOf(profileId).counts[name] = kept.length;
    return { status: 'synced', applied: result.applied, uploaded: result.uploaded, skipped: skipped.size };
  }

  /** A section with one package per computer (the list of extensions, the list of open tabs): upload this computer's own, read the others' for the offers and the listing. Nothing here is ever applied.
   *  An adapter with `minGapMs` (the list of tabs: at most every 15 minutes) uploads a changed list at most that often, except on "Sync now" and for the first upload after the app started (launch); a change held back
   *  asks for a round of its own when the gap is over (`rt.nudge`, set after the round's own next-round time). */
  async function ownPartSection(context, adapter, { manual = false } = {}) {
    const { profileId, keyCheck, rows, client, dataKey, userId } = context, name = adapter.section, rt = load(profileId), part = rt.computerId, rt0 = stateOf(profileId);
    const header = rows.find((row) => row.section === name && row.part === part) || null;
    const here = await adapter.read(profileId, contextOf(profileId));
    const digest = crypto.createHash('sha256').update(canonical(here)).digest('hex'), own = rt.own[name];
    const current = header && header.keyCheck === keyCheck ? header : null;
    if (!current || !own || own.version !== current.version || own.digest !== digest) {
      const gap = Number.isFinite(adapter.minGapMs) ? adapter.minGapMs : 0, last = own && Number.isFinite(own.at) ? own.at : 0;
      if (gap && current && own && !manual && rt0.ownSeen.has(name) && now() - last < gap) rt0.nudge = Math.min(rt0.nudge ?? Infinity, last + gap); // held back: asks again when the gap is over
      else {
        let version = header ? header.version : 0, written = null;
        for (let attempt = 0; attempt < 2 && !written; attempt++) {
          const answer = await put(context, adapter, name, part, here, version);
          if (answer.ok) written = answer;
          else { const again = await client.state(); if (!again.ok) throw new RoundStop(again.error); version = again.rows.find((row) => row.section === name && row.part === part)?.version ?? 0; }
        }
        if (!written) return { status: 'busy' };
        rt.own[name] = { version: written.version, digest, at: now() };
        rt.seen[seenKey(name, part)] = Math.max(rt.seen[seenKey(name, part)] || 0, written.version);
      }
    }
    rt0.ownSeen.add(name);
    const rt2 = stateOf(profileId), lists = [];
    for (const row of rows.filter((entry) => entry.section === name && entry.part !== part && entry.keyCheck === keyCheck).slice(0, MAX_PARTS)) {
      const key = seenKey(name, row.part), cached = rt2.others.get(key);
      if (cached && cached.version === row.version) { lists.push({ part: row.part, items: cached.items, updatedAt: row.updatedAt }); continue; }
      if (row.version < (rt.seen[key] || 0)) continue; // a rolled-back list is not believed
      const fetched = await client.get(name, row.part);
      if (!fetched.ok) throw new RoundStop(fetched.error);
      if (!fetched.row || fetched.row.keyCheck !== keyCheck) continue;
      const opened = await open(dataKey, { userId, section: name, part: row.part, version: fetched.row.version }, fetched.row.sealed);
      if (!opened || !opened.value || opened.value.v !== 1 || !Array.isArray(opened.value.items)) continue;
      rt.seen[key] = Math.max(rt.seen[key] || 0, fetched.row.version);
      rt2.others.set(key, { version: fetched.row.version, items: opened.value.items });
      lists.push({ part: row.part, items: opened.value.items, updatedAt: row.updatedAt });
    }
    rt2.listing[name] = lists;
    if (adapter.absorb) await adapter.absorb(profileId, lists, contextOf(profileId)); // history-removed: what the other computers deleted is deleted here too
    if (adapter.offers || !adapter.absorb) rt2.offers[name] = adapter.offers ? await adapter.offers(profileId, lists) : [];
    rt2.counts[name] = here.length;
    return { status: 'synced' };
  }

  /** The identity (plan 5.6): ONE package holding {id:'identity', blob (the key, certificate and recognition: sealed with the section key like everything else), points, hasCard}. Nothing is sent about it until it is clear which identity the
   *  account keeps: no account identity yet (this computer's goes up), the same key (recognition is merged), a different one and this computer's never used (adopt the account's silently) or used (the person CHOOSES once: `sync.identity-choice`;
   *  the other one is kept aside on this computer, never deleted). The server is never told which was chosen: it only holds the sealed package. */
  async function identitySection(context, adapter) {
    const { profileId, keyCheck, rows } = context, name = adapter.section, rt = load(profileId), rts = stateOf(profileId);
    const header = rows.find((row) => row.section === name && row.part === '') || null;
    const mine = await adapter.exportOwn(profileId);
    if (!mine) { rts.identityChoice = null; return { status: 'synced' }; }   // a private profile, or no readable key: nothing to move
    const server = await serverOf(context, name, '', header, null, { download: true });
    const theirs = adapter.cleanItem(server.items[0]);
    const digest = (item) => crypto.createHash('sha256').update(canonical(adapter.fingerprint(item))).digest('hex');
    const upload = async (item) => {
      const answer = await put(context, adapter, name, '', [item], server.version);
      if (answer.ok) { rt.own[name] = { version: answer.version, digest: digest(item) }; rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, answer.version); rts.identityChoice = null; return { status: 'synced', uploaded: true }; }
      return { status: 'busy' };
    };
    const choice = rt.identity && KEEP.includes(rt.identity.keep) ? rt.identity.keep : null;
    if (!theirs) return upload(mine);
    if (theirs.blob.publicKey === mine.blob.publicKey) {
      rts.identityChoice = null;
      await adapter.adopt(profileId, theirs.blob, { mode: 'current' });   // the same key: only the recognition and the certificate are merged
      const again = await adapter.exportOwn(profileId);
      const last = rt.own[name];
      if (again && digest(again) !== digest(theirs) && !(last && last.digest === digest(again) && last.version === server.version)) return upload(again);
      rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, server.version);
      return { status: 'synced' };
    }
    if (choice === 'account') {
      adapter.setAside(profileId, mine);
      const taken = await adapter.adopt(profileId, theirs.blob, { mode: 'new' });
      if (!taken || taken.ok !== true) throw new SectionStop('failed');
      delete rt.identity; save(profileId); rts.identityChoice = null;
      rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, server.version);
      return { status: 'synced' };
    }
    if (choice === 'mine') {
      const done = await upload(mine);
      if (done.status === 'synced') { adapter.setAside(profileId, theirs); delete rt.identity; save(profileId); }
      return done;
    }
    if (!adapter.facts(profileId).used) {
      const taken = await adapter.adopt(profileId, theirs.blob, { mode: 'current' });
      if (taken && taken.ok === true) { rts.identityChoice = null; rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, server.version); return { status: 'synced' }; }
    }
    // both have their own: nothing is sent until the person chooses
    const me = adapter.facts(profileId);
    rts.identityChoice = { needed: true, mine: { hasCard: me.hasCard, points: me.points }, account: { hasCard: theirs.hasCard, points: theirs.points }, suggest: adapter.suggest(me, theirs) };
    return { status: 'choose' };
  }

  const dayOf = (part) => part.slice(-10), DAY = /^\d{4}-\d{2}-\d{2}$/;
  /** A section with one package per computer per DAY (history): part = computer id, "-" and the day (UTC). This computer uploads the days whose content changed (newest first, at most DAY_PUTS a round) and takes away its own days that are gone
   *  (aged out, deleted); the other computers' days are fetched (newest first, only what changed) and handed to `absorb`. Nothing here merges: every package has ONE writer. */
  async function daysSection(context, adapter) {
    const { profileId, keyCheck, rows, client, dataKey, userId } = context, name = adapter.section, rt = load(profileId), ctx = contextOf(profileId), prefix = `${rt.computerId}-`;
    const days = await adapter.localDays(profileId, ctx);  // {day: items}, this computer's own visits grouped by day
    const wanted = Object.keys(days).filter((day) => DAY.test(day)).sort().reverse();
    const mineRows = rows.filter((row) => row.section === name && row.part.startsWith(prefix) && DAY.test(dayOf(row.part)));
    let puts = 0, more = false;
    for (const day of wanted) {
      const part = prefix + day, items = days[day];
      const digest = crypto.createHash('sha256').update(canonical(items)).digest('hex'), key = `${name}|${part}`, own = rt.own[key];
      const header = mineRows.find((row) => row.part === part) || null, current = header && header.keyCheck === keyCheck ? header : null;
      if (current && own && own.version === current.version && own.digest === digest) continue;
      if (puts >= DAY_PUTS) { more = true; break; }
      puts++;
      let version = header ? header.version : 0, written = null;
      for (let attempt = 0; attempt < 2 && !written; attempt++) {
        const answer = await put(context, adapter, name, part, items, version);
        if (answer.ok) written = answer;
        else { const again = await client.state(); if (!again.ok) throw new RoundStop(again.error); version = again.rows.find((row) => row.section === name && row.part === part)?.version ?? 0; }
      }
      if (!written) continue; // a lost race on our own part (another copy of this computer's files): the next round tries again
      rt.own[key] = { version: written.version, digest };
      rt.seen[seenKey(name, part)] = Math.max(rt.seen[seenKey(name, part)] || 0, written.version);
    }
    let removed = 0;
    for (const row of mineRows) {
      if (days[dayOf(row.part)] || row.keyCheck !== keyCheck) continue;
      if (removed >= DAY_PUTS) { more = true; break; }
      removed++;
      const answer = await client.remove(name, row.part, row.version);
      if (answer.ok) { delete rt.own[`${name}|${row.part}`]; const at = context.rows.findIndex((entry) => entry.section === name && entry.part === row.part); if (at >= 0) context.rows.splice(at, 1); }
      else if (answer.error !== 'conflict') throw new RoundStop(answer.error);
    }
    const rt2 = stateOf(profileId), lists = [], live = new Set();
    const others = rows.filter((row) => row.section === name && !row.part.startsWith(prefix) && DAY.test(dayOf(row.part)) && row.keyCheck === keyCheck).sort((a, b) => (dayOf(a.part) < dayOf(b.part) ? 1 : dayOf(a.part) > dayOf(b.part) ? -1 : 0));
    let fetches = 0, total = 0;
    for (const row of others) {
      if (total >= HISTORY_KEEP) break;
      const cacheKey = seenKey(name, row.part);
      live.add(cacheKey);
      const cached = rt2.others.get(cacheKey);
      if (cached && cached.version === row.version) { lists.push({ part: row.part, day: dayOf(row.part), items: cached.items }); total += cached.items.length; continue; }
      if (row.version < (rt.seen[cacheKey] || 0)) continue; // a rolled-back day is not believed
      if (fetches >= DAY_FETCHES) { more = true; break; }
      fetches++;
      const fetched = await client.get(name, row.part);
      if (!fetched.ok) throw new RoundStop(fetched.error);
      if (!fetched.row || fetched.row.keyCheck !== keyCheck) continue;
      const opened = await open(dataKey, { userId, section: name, part: row.part, version: fetched.row.version }, fetched.row.sealed);
      if (!opened || !opened.value || opened.value.v !== 1 || !Array.isArray(opened.value.items)) continue;
      rt.seen[cacheKey] = Math.max(rt.seen[cacheKey] || 0, fetched.row.version);
      rt2.others.set(cacheKey, { version: fetched.row.version, items: opened.value.items });
      lists.push({ part: row.part, day: dayOf(row.part), items: opened.value.items }); total += opened.value.items.length;
    }
    for (const key of [...rt2.others.keys()]) if (key.startsWith(`${name}|`) && !live.has(key)) rt2.others.delete(key);
    await adapter.absorb(profileId, lists, contextOf(profileId));
    rt2.counts[name] = typeof adapter.count === 'function' ? await adapter.count(profileId) : null;
    if (more) rt2.more = true;
    return { status: 'synced' };
  }

  async function run(profileId, { manual }) {
    const rt = stateOf(profileId);
    if (rt.running) return rt.running;
    rt.running = (async () => {
      let result = { ok: false, error: 'off' };
      try { result = await round(profileId, { manual }); return result; } finally {
        rt.running = null;
        if (result.error !== 'off') { rt.lastRunAt = now(); try { emit(profileId); } catch { /* a closed window */ } } // a round that did not happen changes nothing and tells nobody
      }
    })();
    return rt.running;
  }

  async function round(profileId, { manual }) {
    const rt = stateOf(profileId);
    const gone = () => runtime.get(profileId) !== rt; // `forget` ran while this round waited (signed out, account deleted, profile removed): it saves nothing and leaves no file
    if (stopped || !on() || !ordinary(profileId)) return { ok: false, error: 'off' };
    const state = load(profileId);
    if (!ready(profileId)) return { ok: false, error: 'off' };
    let session = null;
    try { session = accounts.sessionFor(profileId); } catch { session = null; }
    if (!session || !session.dataKey || typeof session.accessToken !== 'function') { rt.lastError = 'signed-out'; return { ok: false, error: 'signed-out' }; }
    const dataKey = Buffer.from(session.dataKey);
    try { session.dataKey.fill(0); } catch { /* the caller's copy: zeroed as it asked */ }
    try {
      const electronSession = getSession(profileId);
      let ready = true;
      try { ready = routeReady(electronSession) !== false; } catch { ready = false; }
      if (!electronSession || !ready) throw new RoundStop('offline'); // the profile's own route (a proxy the person chose) is not ready: nothing is sent
      const client = createSyncClient({ config: { url: session.url, key: session.key }, accessToken: session.accessToken, send, session: electronSession, writer: writerLabel ? writerLabel(state.computerId) : `c-${state.computerId.slice(0, 8)}` });
      if (!client.available()) throw new RoundStop('offline');
      // another data key: forget the bases and versions, the next sync is a first sync with "add"
      if (state.keyCheck !== session.keyCheck) { forgetBases(profileId); state.seen = {}; state.own = {}; state.keyCheck = session.keyCheck; rt.others.clear(); rt.counts = {}; save(profileId); }
      rt.nudge = null;
      const listing = await client.state();
      if (!listing.ok) throw new RoundStop(listing.error);
      rt.usage = listing.rows.reduce((total, row) => total + row.size, 0);
      const context = { profileId, client, dataKey, userId: session.userId, keyCheck: session.keyCheck, rows: listing.rows };
      let firstError = null;
      for (const adapter of listed()) {
        if (stopped || gone()) break;
        if (!usable(adapter, profileId)) { setStatus(profileId, adapter.section, 'unavailable'); continue; }
        if (!switchOn(profileId, adapter)) { setStatus(profileId, adapter.section, 'off'); continue; }
        try {
          const outcome = adapter.mode === 'own-part' ? await ownPartSection(context, adapter, { manual }) : adapter.mode === 'days' ? await daysSection(context, adapter) : adapter.mode === 'identity' ? await identitySection(context, adapter) : await mergeSection(context, adapter, { manual });
          setStatus(profileId, adapter.section, outcome.status);
          rt.skipped.set(adapter.section, outcome.skipped || 0);
        } catch (error) {
          if (error instanceof RoundStop) throw error;
          // Round 4 (S2): a section that lives in the interface's own storage and found no open window (or none that answered) WAITS: it is no failure, nothing was read, sent or applied
          if (error?.code === 'waiting') { setStatus(profileId, adapter.section, 'waiting'); rt.waiting.set(adapter.section, true); continue; }
          const code = error instanceof SectionStop ? error.code : error?.code === 'not-available' ? 'unavailable' : 'failed';
          if (!(error instanceof SectionStop)) onWarning(`Sync: ${adapter.section} stopped (${error?.code || 'error'}).`);
          setStatus(profileId, adapter.section, `error:${code}`);
          firstError ||= code;
        }
      }
      if (gone()) { wipe(profileId); return { ok: false, error: 'signed-out' }; }
      if (stopped) { save(profileId); return { ok: false, error: 'quit' }; }
      rt.usage = context.rows.reduce((total, row) => total + row.size, 0); // what the account holds after this round's own writes
      rt.lastSyncAt = now(); state.lastSyncAt = rt.lastSyncAt; rt.lastError = firstError; rt.backoff = 0;
      save(profileId);
      if (rt.more) { rt.more = false; setDue(profileId, now() + 2 * MINUTE, true); } else setDue(profileId, regular(), true); // a first sync of a long history goes on in the next round
      if (rt.nudge !== null && Number.isFinite(rt.nudge)) { setDue(profileId, rt.nudge); } // a held-back list asks for its own round when its gap is over (the earlier time wins)
      rt.nudge = null;
      return { ok: true };
    } catch (error) {
      const code = error instanceof RoundStop ? error.code : 'failed';
      if (!(error instanceof RoundStop)) onWarning(`Sync: a round failed (${error?.code || 'error'}).`);
      if (gone()) { wipe(profileId); return { ok: false, error: 'signed-out' }; }
      rt.lastError = code; save(profileId);
      // 1, 5 and 30 minutes, then with the next round
      if (rt.backoff < BACKOFF.length) { setDue(profileId, now() + BACKOFF[rt.backoff], true); rt.backoff++; } else { rt.backoff = 0; setDue(profileId, regular(), true); }
      return { ok: false, error: code };
    } finally { dataKey.fill(0); }
  }

  // ------------------------------------------------------------------------------------------------ the view and the requests
  const unavailable = () => ({ available: false });
  /** Is the profile signed in? The account side's cheap answer when it has one, else its session (whose data key copy is zeroed at once). */
  function signedIn(profileId) {
    try {
      if (typeof accounts.signedIn === 'function') return accounts.signedIn(profileId) === true;
      const session = accounts.sessionFor(profileId);
      try { session?.dataKey?.fill?.(0); } catch { /* a copy */ }
      return Boolean(session);
    } catch { return false; }
  }
  /** What the interface is shown: {available, on, lastSyncAt, lastError, waiting, sections:{name:{on, count}}, storage:{used, limit}} (and a few small states). */
  function view(ctx) {
    if (!on() || !ctx || !ctx.profileId || ctx.private || ctx.tor || !ordinary(ctx.profileId)) return unavailable();
    if (!signedIn(ctx.profileId)) return unavailable();
    const state = load(ctx.profileId), rt = stateOf(ctx.profileId);
    const out = {}, needed = !chosen(ctx.profileId), first = {};
    let identity = false;
    for (const adapter of listed()) {
      if (adapter.hidden || adapter.follows) { if (adapter.hidden && usable(adapter, ctx.profileId)) identity = true; continue; }   // no row of its own (identity, deleted history)
      const here = usable(adapter, ctx.profileId);
      if (choosable(adapter, ctx.profileId)) first[adapter.section] = { count: Number.isInteger(rt.here[adapter.section]) ? rt.here[adapter.section] : null, eligible: true };
      out[adapter.section] = here
        ? { on: switchOn(ctx.profileId, adapter), count: Number.isInteger(rt.counts[adapter.section]) ? rt.counts[adapter.section] : null, status: summary(ctx.profileId, adapter.section), quiet: adapter.quiet === true, ...(adapter.optIn ? { optIn: true } : {}) }
        : { on: false, count: null, available: false, reason: adapter.reason || 'not available' };
    }
    const choice = identity && rt.identityChoice && rt.identityChoice.needed ? rt.identityChoice : null;
    return { available: true, on: state.on === true, identityChoice: choice || { needed: false }, firstChoice: needed ? { needed: true, sections: first } : { needed: false }, lastSyncAt: rt.lastSyncAt || null, lastError: rt.lastError, waiting: rt.waiting.size, waitingSections: [...rt.waiting.keys()], running: Boolean(rt.running), sections: out, storage: { used: rt.usage, limit: STORAGE_LIMIT }, offers: { ...rt.offers } };
  }
  /** While the first choice is pending: how many items of each real kind are on this computer (the adapters' own local read; nothing leaves the computer). */
  async function countHere(profileId) {
    const rt = stateOf(profileId);
    for (const adapter of listed()) {
      if (!choosable(adapter, profileId)) continue;   // an opt-in kind (passwords) is never read just to be counted
      try { const items = await adapter.read(profileId); rt.here[adapter.section] = Array.isArray(items) ? items.length : null; } catch { rt.here[adapter.section] = null; }
    }
  }
  const pending = (ctx) => load(ctx.profileId).on === true && !chosen(ctx.profileId);
  const reply = (ctx, ok, error) => ({ ok, ...(ok ? {} : { error }), view: view(ctx) });

  const handlers = {
    async state(ctx) { if (view(ctx).available && pending(ctx)) await countHere(ctx.profileId); return reply(ctx, true); },
    async now(ctx) {
      if (!view(ctx).available || !ready(ctx.profileId)) return reply(ctx, false, 'off');
      const result = await run(ctx.profileId, { manual: true });
      return reply(ctx, result.ok, result.error || 'failed');
    },
    /** The other computers' open tabs, read-only, from the last round (sync.other-tabs): nothing is asked of the server here. An empty list when the kind is off, not built, or no other computer has tabs. */
    async otherTabs(ctx) {
      const adapter = known('tabs');
      if (!view(ctx).available || !adapter || !adapter.available || typeof adapter.computers !== 'function' || !ready(ctx.profileId) || !usable(adapter, ctx.profileId) || !switchOn(ctx.profileId, adapter)) return { ok: true, computers: [] };
      return { ok: true, computers: adapter.computers(stateOf(ctx.profileId).listing.tabs || []) };
    },
    async setSection(ctx, request) {
      const adapter = known(request.section);
      if (!adapter || !usable(adapter, ctx.profileId) || adapter.hidden || adapter.follows || !view(ctx).available) return reply(ctx, false, 'failed');
      if (!chosen(ctx.profileId)) return reply(ctx, false, 'off'); // every kind is off until the first choice is made
      const state = load(ctx.profileId);
      state.sections[request.section] = request.on === true; save(ctx.profileId);
      if (request.on !== true) { stateOf(ctx.profileId).waiting.delete(request.section); } else if (state.on) setDue(ctx.profileId, now() + NOW_DELAY);
      return reply(ctx, true);
    },
    async setOn(ctx, request) {
      if (!view(ctx).available) return reply(ctx, false, 'failed');
      const state = load(ctx.profileId);
      state.on = request.on === true; save(ctx.profileId);
      // the very first time: only pending (nothing is scheduled or sent) until the person confirms the first choice
      if (state.on && chosen(ctx.profileId)) setDue(ctx.profileId, now() + NOW_DELAY, true);
      else { clearDue(ctx.profileId); stateOf(ctx.profileId).waiting.clear(); }
      if (state.on && !chosen(ctx.profileId)) await countHere(ctx.profileId);
      return reply(ctx, true);
    },
    /** Confirms the first choice: the chosen kinds are ON and the others OFF, then the first round. 'empty' (nothing chosen) changes nothing. */
    async firstChoice(ctx, request) {
      if (!view(ctx).available || !pending(ctx)) return reply(ctx, false, 'failed');
      const real = listed().filter((adapter) => choosable(adapter, ctx.profileId)).map((adapter) => adapter.section);
      const names = [...new Set(request.sections)];
      if (names.some((name) => !real.includes(name))) return reply(ctx, false, 'failed'); // a kind that is not there (or not real) is never chosen
      if (!names.length) return reply(ctx, false, 'empty');
      const mode = request.mode === undefined ? 'add' : request.mode, state = load(ctx.profileId);
      for (const name of real) state.sections[name] = names.includes(name);
      state.pullFirst = mode === 'account-only' ? Object.fromEntries(names.map((name) => [name, true])) : {};
      state.firstChoice = { mode, at: now() };
      save(ctx.profileId);
      setDue(ctx.profileId, now() + NOW_DELAY, true);
      return reply(ctx, true);
    },
    /** The one-time choice of which identity the account keeps (only while the engine says `identityChoice.needed`). The other one is kept aside on this computer. The choice is carried out by a round at once; nothing about it is sent to the server but the sealed package. */
    async identityChoice(ctx, request) {
      const rts = stateOf(ctx.profileId);
      if (!view(ctx).available || !rts.identityChoice || rts.identityChoice.needed !== true || !ready(ctx.profileId)) return reply(ctx, false, 'failed');
      const state = load(ctx.profileId);
      state.identity = { keep: request.keep, at: now() }; save(ctx.profileId);
      const result = await run(ctx.profileId, { manual: true });
      return reply(ctx, result.ok, result.error || 'failed');
    },
    /** "Not now": a pending switch goes off again and nothing was sent. A switch that already works is left alone. */
    async firstChoiceCancel(ctx) {
      if (!view(ctx).available) return reply(ctx, false, 'failed');
      if (pending(ctx)) { const state = load(ctx.profileId); state.on = false; save(ctx.profileId); clearDue(ctx.profileId); stateOf(ctx.profileId).waiting.clear(); }
      return reply(ctx, true);
    },
  };

  return {
    /** The interface's entry point: `request` {type:'sync.*', profileId, ...}, `ctx` {profileId (the tab's), activeProfileId (the window's), private, tor}. Unknown types, missing or other profile ids and extra fields are refused. */
    async handle(request, ctx = {}) {
      if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.type !== 'string' || !Object.hasOwn(ROUTES, request.type)) fail('Unknown sync request.');
      const route = ROUTES[request.type];
      for (const key of Object.keys(request)) if (key !== 'type' && !FIELDS[route].includes(key)) fail('Unexpected sync request field.');
      const mine = { ...ctx, profileId: typeof request.profileId === 'string' ? request.profileId : '' };
      const window = ctx.activeProfileId ?? ctx.profileId;
      // Round 4 (S2): the interface's answer to an ask of the renderer bridge. It names the random id main made and the profile main asked about; it is taken only for a pending ask, so it needs no window rule (the engine may be
      // syncing a profile other than the one on screen). With sync off nothing is pending and every answer is refused.
      if (route === 'bridgeAnswer') {
        if (!on() || typeof request.profileId !== 'string' || typeof request.id !== 'string' || typeof request.ok !== 'boolean') return { ok: false, error: 'failed' };
        return { ok: bridge.answer(request) === true };
      }
      if (!on() || typeof request.profileId !== 'string' || !request.profileId || request.profileId !== window) return { ok: false, error: 'failed', view: unavailable() };
      if (route === 'setSection') { if (typeof request.section !== 'string' || !SECTION_NAME.test(request.section) || typeof request.on !== 'boolean') fail('Invalid sync request.'); }
      if (route === 'setOn' && typeof request.on !== 'boolean') fail('Invalid sync request.');
      if (route === 'identityChoice' && !KEEP.includes(request.keep)) fail('Invalid sync request.');
      if (route === 'firstChoice') {
        if (!Array.isArray(request.sections) || request.sections.length > 32 || request.sections.some((name) => typeof name !== 'string' || !SECTION_NAME.test(name)) || (request.mode !== undefined && !MODES.includes(request.mode))) fail('Invalid sync request.');
      }
      return handlers[route](mine, request);
    },
    view,
    /** After the first window shows: the first round of each profile whose switch is on comes 20 s later. Nothing at all while sync is off. */
    start() {
      stopped = false; started = true;
      if (!on()) return;
      launchTimer = setTimer(() => { launchTimer = null; for (const profile of profiles()) if (!profile.private && !profile.tor) { try { if (ready(profile.id)) setDue(profile.id, now(), true); } catch { /* a profile with an odd id */ } } }, LAUNCH_DELAY);
      launchTimer?.unref?.();
    },
    /** The person changed something that syncs: a round in 2 minutes, but never sooner than 10 minutes after the last one. */
    noteChange(profileId) { try { if (on() && !stopped && ready(profileId)) setDue(profileId, Math.max(now() + AFTER_CHANGE, stateOf(profileId).lastRunAt + MIN_GAP)); } catch { /* an odd id */ } },
    /** A quit has begun: no timer, nothing new starts. */
    stop() { stopped = true; if (launchTimer) clearTimer(launchTimer); launchTimer = null; for (const profileId of runtime.keys()) clearDue(profileId); try { bridge.clear(); } catch { /* nothing pending */ } },
    /** A profile was removed: its local sync files go (the account's copies on the server stay: they are the account's). */
    forget(profileId) { try { clearDue(profileId); runtime.delete(profileId); local.delete(profileId); wipe(profileId); } catch { /* gone is the goal */ } },
    /** For tests and the end-to-end script: the next time a round is due, and whether a round is running. */
    dueAt: (profileId) => stateOf(profileId).due,
    running: (profileId) => Boolean(stateOf(profileId).running),
    syncNow: (profileId) => run(profileId, { manual: true }),
    get stopped() { return stopped; },
    get started() { return started; },
  };
}

module.exports = { createSyncService, LAUNCH_DELAY, EVERY, JITTER, AFTER_CHANGE, MIN_GAP, BACKOFF, STORAGE_LIMIT };
