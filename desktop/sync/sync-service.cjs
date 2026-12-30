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
//                    (the quota, the founders' switch): each is that section's own status, the rest of the round goes on.
// THE FIRST CHOICE   The first time the master switch is turned on for a profile (no `firstChoice` in its sync.json) the switch is only PENDING: nothing runs, no timer is set, nothing is sent, and every kind reads as off, until the
//                    person confirms (`sync.first-choice {sections, mode}`): the chosen kinds become ON, the rest OFF, `firstChoice` is stored and the first round is due in 3 s. Mode 'add' is the ordinary first sync (this
//                    computer's things join the account's); mode 'account-only' pulls only: what is only on this computer is not added and never uploaded (its ids are kept in `excluded`, so a later round does not add them
//                    either). Nothing is ever deleted here in either mode. `sync.first-choice-cancel` turns a pending switch off again. While it is pending the view carries the counts of what is on this computer (read locally).
// THE READ AT SIGN-IN (the build after 14.11). An Insider pass travels inside the identity package, and sync itself is for profiles that hold one. So right after a sign-in (`pullIdentity`, called by the feedback service) that ONE
//                    package is read, with the switch on or off and with or without a pass on this profile, through `accounts.identitySessionFor` and a client that can only read (readOnlyClient: it has no way to write). The pass, card and
//                    points are adopted by the identity round's own rules; when both sides have their own the person is asked (view.identityChoice, also while sync is off). It is owed (`pull` in sync.json) until it went through: again after
//                    1, 5 and 30 minutes, and 20 s after the next start. A profile that is still without a pass afterwards LOOKS AGAIN: every 2 hours, 20 s after each start and when its page asks (not more than every 10 minutes), because the
//                    pass may reach the account later (another computer puts it back after a forgotten password). A signed-in profile with no pass has no sync: the view says {available: false, needsPass: true} and every other request is refused.
// ROUND 4 (passwords, history, sign-back-in list, identity): an adapter may say more about itself.
//   eligible({profileId, twoStepOn})   asked at every use: false = "not available" (its own constant is off, no protected storage, no two-step sign-in...): never read, uploaded or listed
//   optIn: true                        passwords: OFF until the person turns that row on; it is never in the first choice and never turned on by it
//   hidden: true                       identity: no row and no switch; it runs whenever sync does (its own one-time choice is `sync.identity-choice`)
//   follows: 'history'                 history-removed (15.1: favorite-icons, under 'favorites'): no row; it follows the switch of that kind, and what waits in it waits under that kind's name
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
const { withWords, syncRound, planOf, canonical } = require('./sync-merge.cjs');
const { mergeHeld, notesOf, agreed, wholeOf, readNotes, stamped, versionIn, untaken } = require('./sync-held.cjs');
const { bare, rowOf, sameRow, mergePlaced, placedAs } = require('./sync-places.cjs');
const { APART_FILE } = require('./sections/apart.cjs');
const rendererBridge = require('./renderer-bridge.cjs');

const MINUTE = 60 * 1000, HOUR = 60 * MINUTE;
const LAUNCH_DELAY = 20 * 1000, EVERY = 2 * HOUR, JITTER = 10 * MINUTE, AFTER_CHANGE = 2 * MINUTE, MIN_GAP = 10 * MINUTE, BACKOFF = [1 * MINUTE, 5 * MINUTE, 30 * MINUTE], NOW_DELAY = 3000;
/** The account quota the server starts with (the founders' setting `quota_bytes` is closed to the app, so this is what the view shows as the limit). */
const STORAGE_LIMIT = 16777216;
const MAX_PARTS = 20, SAFE_PROFILE = /^[A-Za-z0-9_.:-]{1,120}$/, MAX_FILE = 64 * 1024 * 1024;
const SECTION_NAME = /^[a-z-]{1,24}$/;
const FIELDS = { state: ['profileId'], now: ['profileId'], setSection: ['profileId', 'section', 'on'], setOn: ['profileId', 'on'], firstChoice: ['profileId', 'sections', 'mode'], firstChoiceCancel: ['profileId'], identityChoice: ['profileId', 'keep'], bridgeAnswer: ['profileId', 'id', 'ok', 'value'], otherTabs: ['profileId'] };
const ROUTES = { 'sync.state': 'state', 'sync.now': 'now', 'sync.set-section': 'setSection', 'sync.set-on': 'setOn', 'sync.first-choice': 'firstChoice', 'sync.first-choice-cancel': 'firstChoiceCancel', 'sync.identity-choice': 'identityChoice', 'sync.bridge-answer': 'bridgeAnswer', 'sync.other-tabs': 'otherTabs' };
const KEEP = ['mine', 'account'];
/** How many things the person has in a section: `counted` leaves out what only belongs to one of them (Spaces: a pinned tab's own icon). */
const countOf = (adapter, items) => (adapter.counted ? items.filter(adapter.counted) : items).length;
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
  const stateOf = (profileId) => { let value = runtime.get(profileId); if (!value) { value = { timer: null, due: null, backoff: 0, running: null, lastRunAt: 0, lastSyncAt: 0, lastError: null, waiting: new Map(), status: new Map(), pulling: null, pullTimer: null, pullBackoff: 0, pulledAt: 0, usage: 0, offers: {}, counts: {}, others: new Map(), skipped: new Map(), here: {}, more: false, identityChoice: null, listing: {}, ownSeen: new Set(), nudge: null }; runtime.set(profileId, value); } return value; };

  // ------------------------------------------------------------------------------------------------ local files
  const readJson = (file) => {
    try { const text = fileSystem.readFileSync(file, 'utf8'); if (text.length > MAX_FILE) return null; return JSON.parse(text); } catch { return null; }
  };
  const writeJson = (file, value) => { fileSystem.mkdirSync(path.dirname(file), { recursive: true }); writeFileAtomic(file, JSON.stringify(value), { mode: 0o600, fileSystem }); };
  /** The profile's own sync file: {v, computerId, on, sections:{name:bool}, keyCheck, seen:{"section|part":version}, own:{section:{version,digest}}, lastSyncAt, firstChoice?:{mode, at} (absent until the person confirms the first choice),
   excluded:{section:[ids set aside by "use only the account"]}, pullFirst:{section:true} (pull-only until that section's first merge)}. */
  const blankState = () => ({ v: 1, computerId: random(8).toString('hex'), on: false, sections: {}, keyCheck: null, seen: {}, own: {}, lastSyncAt: 0 });
  function load(profileId) {
    if (local.has(profileId)) return local.get(profileId);
    const raw = readJson(fileOf(profileId, 'sync.json'));
    const value = raw && raw.v === 1 && typeof raw.computerId === 'string' ? raw : blankState();
    value.sections = value.sections && typeof value.sections === 'object' ? value.sections : {}; value.seen = value.seen && typeof value.seen === 'object' ? value.seen : {}; value.own = value.own && typeof value.own === 'object' ? value.own : {};
    value.excluded = value.excluded && typeof value.excluded === 'object' ? value.excluded : {}; value.pullFirst = value.pullFirst && typeof value.pullFirst === 'object' ? value.pullFirst : {};
    local.set(profileId, value);
    stateOf(profileId).lastSyncAt = Number.isFinite(value.lastSyncAt) ? value.lastSyncAt : 0;
    return value;
  }
  /** This file is about ONE account (`account`, its user id). Another account signed in: nothing of the last one goes on, not its switch, its choices, its versions or what it was asked; the person chooses anew. The same account under another
   *  data key (a reset): the versions and the base copies go, the switch and the choices stay. Called before anything of `session` is read or sent. */
  function bind(profileId, session) {
    let state = load(profileId);
    const rt = stateOf(profileId);
    // A file from before accounts were noted, under another key, says nothing about whose it was: taken for another account's (the worst that costs is the question what to sync, once more).
    if (state.account ? state.account !== session.userId : Boolean(state.keyCheck) && state.keyCheck !== session.keyCheck) state = startOver(profileId);
    if (state.keyCheck !== session.keyCheck) { forgetBases(profileId); state.seen = {}; state.own = {}; state.keyCheck = session.keyCheck; rt.others.clear(); rt.counts = {}; rt.identityChoice = null; }
    if (state.account !== session.userId) state.account = session.userId;
    save(profileId);
    return state;
  }
  const save = (profileId) => { try { writeJson(fileOf(profileId, 'sync.json'), load(profileId)); } catch (error) { onWarning(`Sync: could not save (${error.code || 'error'}).`); } };
  const baseFile = (profileId, name) => fileOf(profileId, `base-${name}.json`);
  /** The base copy. A kind with secrets (`sealBase`/`openBase`: passwords) keeps it only sealed by the operating system's protected storage; one that cannot be opened reads as "no base" (the next sync is a first sync with "add": nothing is lost). */
  const loadBase = (profileId, name, keyCheck, adapter = null) => {
    const raw = readJson(baseFile(profileId, name));
    const version = raw ? versionIn(raw) : null;
    if (!raw || raw.v !== 1 || raw.keyCheck !== keyCheck || !Number.isSafeInteger(version)) return null;
    if (adapter && typeof adapter.openBase === 'function') { try { const items = adapter.openBase(raw.sealed, profileId); return Array.isArray(items) ? { v: 1, keyCheck: raw.keyCheck, version, items, held: raw.sealedHeld === undefined ? null : readNotes(adapter.openBase(raw.sealedHeld, profileId)) } : null; } catch { return null; } }
    return Array.isArray(raw.items) ? { ...raw, version, held: readNotes(raw.held), row: Array.isArray(raw.row) ? raw.row.filter((id) => typeof id === 'string') : null } : null;
  };
  const saveBase = (profileId, name, value, adapter = null) => writeJson(baseFile(profileId, name), adapter && typeof adapter.sealBase === 'function' ? { v: 1, keyCheck: value.keyCheck, ...stamped(value.version, value.held), sealed: adapter.sealBase(value.items, profileId), sealedHeld: adapter.sealBase(value.held, profileId) } : { v: 1, ...value, ...stamped(value.version, value.held) });
  /** What an adapter gets as its last argument: a private little file of its own (ids and times, never content) and this computer's id. */
  const contextOf = (profileId) => ({
    computerId: load(profileId).computerId, now: now(),
    // These little files say whose they are, like sync.json: one an earlier account left (its folder could not be deleted) is not read. Without a name (from before they had one) it is believed only while nothing was left behind here.
    load: (name) => { const raw = readJson(baseFile(profileId, name)), state = load(profileId); return raw && raw.v === 1 && (raw.account === undefined ? state.leftovers !== true : raw.account === (state.account ?? null)) ? raw.value ?? null : null; },
    save: (name, value) => writeJson(baseFile(profileId, name), { v: 1, account: load(profileId).account ?? null, value }),
  });
  /** Which workspaces stopped traveling (ids only, apart.cjs) outlives a new key of the same account: the marks went with the old key, and the other computers would send theirs again. */
  const forgetBases = (profileId) => { try { for (const file of fileSystem.readdirSync(dirOf(profileId))) if (file.startsWith('base-') && file !== `base-${APART_FILE}.json`) fileSystem.rmSync(path.join(dirOf(profileId), file), { force: true }); } catch { /* none */ } };
  /** Every local sync file of the profile (sync.json and the base copies). */
  const wipe = (profileId) => {
    try { local.delete(profileId); fileSystem.rmSync(dirOf(profileId), { recursive: true, force: true }); } catch {
      // The system holds a file of it. What must not outlive the account is its switch: it is turned off in the file, when that can be written; when it cannot, the file still names its account, and nobody else ever takes it over (startOver).
      const left = readJson(fileOf(profileId, 'sync.json'));
      if (left) { try { writeJson(fileOf(profileId, 'sync.json'), { ...blankState(), leftovers: true, ...(typeof left.account === 'string' ? { account: left.account } : {}) }); } catch { /* see above */ } }
    }
  };
  /** Nothing of the last account goes on: a new state in memory (never what the folder may still hold), written over the old one when the system lets it. */
  function startOver(profileId) {
    const rt = stateOf(profileId);
    wipe(profileId);
    const state = blankState();
    if (readJson(fileOf(profileId, 'sync.json'))) state.leftovers = true;
    state.excluded = {}; state.pullFirst = {};
    local.set(profileId, state);
    rt.others.clear(); rt.counts = {}; rt.offers = {}; rt.listing = {}; rt.here = {}; rt.status.clear(); rt.waiting.clear(); rt.ownSeen.clear(); rt.skipped.clear(); rt.identityChoice = null; rt.lastError = null; rt.usage = 0; rt.lastSyncAt = 0; rt.backoff = 0;
    clearDue(profileId);
    return state;
  }
  /** Somebody else is signed in than the one this file is about: seen before anything of it is shown or used. */
  function settleAccount(profileId) {
    const userId = typeof accounts.userIdOf === 'function' ? accounts.userIdOf(profileId) : null, state = load(profileId);
    if (userId && state.account && state.account !== userId) startOver(profileId);
  }
  /** Has the person made the first choice for this profile? Until then nothing runs and every kind counts as off. */
  const chosen = (profileId) => { const value = load(profileId).firstChoice; return Boolean(value && typeof value === 'object' && MODES.includes(value.mode)); };
  /** The switch is on AND the first choice is made: the only state in which a timer, a round or a request may exist. */
  const ready = (profileId) => load(profileId).on === true && chosen(profileId);
  /** Does the signed-in profile hold the Insider pass sync is for? The account side's answer (a side that has none, as in a test, has no such rule). */
  const entitled = (profileId) => { try { return typeof accounts.entitled !== 'function' || accounts.entitled(profileId) === true; } catch { return false; } };
  const switchOn = (profileId, adapter) => {
    if (!chosen(profileId)) return false;
    if (adapter.hidden) return true;
    const value = load(profileId).sections[adapter.follows || adapter.section];
    return adapter.optIn ? value === true : value !== false;
  };
  const excludedOf = (profileId, name) => { const list = load(profileId).excluded?.[name]; return new Set(Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []); };
  const seenKey = (name, part) => `${name}|${part}`;

  // ------------------------------------------------------------------------------------------------ scheduling
  const clearPull = (profileId) => { const rt = stateOf(profileId); if (rt.pullTimer) clearTimer(rt.pullTimer); rt.pullTimer = null; };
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
    // The base stands in for the server's list only with its notes (sync-held.cjs): one an Acira before 15.1 wrote may be short of what that computer could not take, so the list is fetched once
    if (base && base.held && base.version === header.version) return { items: wholeOf(base.items, base.held), version: header.version, foreign: false };
    if (!download) return { items: null, version: header.version, foreign: false };
    const fetched = await client.get(name, part);
    if (!fetched.ok) throw new RoundStop(fetched.error);
    if (!fetched.row) return { items: [], version: 0, foreign: false };
    if (fetched.row.version < Math.max(floor, header.version)) throw new SectionStop('rollback'); // older than the table itself just said it is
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
    if (typeof adapter.cut === 'function' && adapter.cut(profileId)) throw new SectionStop('too_many'); // 15.1: more here than the list can carry: what was cut off would read as removed here
    let base = loadBase(profileId, name, keyCheck, adapter);
    const canApply = adapter.quiet || manual || applyAtLaunch;
    const server = await serverOf(context, name, '', header, base, { download: canApply });
    // A deferred section in a background round: while the server holds what we last synced, local changes may go up; if it moved (or this is a first sync that has something to adopt), the section only waits
    if (server.items === null) { stateOf(profileId).waiting.set(name, true); return { status: 'waiting' }; }
    const apart = adapter.apart ? adapter.apart(profileId, contextOf(profileId)) : null, own = async () => { const all = await adapter.read(profileId); return apart ? apart.fromHere(all) : all; };
    if (apart) apart.learn(server.items, base?.items || [], base?.held || []);
    let here = await own();
    // A first sync: the same thing on both computers becomes one
    if (!base && server.items.length && adapter.join) {
      const joined = adapter.join(here, server.items);
      if (joined.idMap.size) { await adapter.rekey(profileId, joined.idMap); here = await own(); }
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
    const visible = async () => { const all = await own(); return aside.size ? all.filter((item) => !aside.has(item.id)) : all; };
    // Tried again only at the first round after the start and on "Sync now" (sync-held.cjs)
    const tried = stateOf(profileId).tried ||= new Set(), retry = canApply && (manual || !tried.has(name));
    let first = true, current = here;
    const skipped = new Set((base?.held || []).map((note) => note.id)), place = adapter.place || null;
    const result = await syncRound({
      base: base ? withWords(base.items, base.words) : [], here,
      readServer: async () => {
        if (first) { first = false; return { items: server.items, version: server.version }; }
        const again = await context.client.state();
        if (!again.ok) throw new RoundStop(again.error);
        const row = again.rows.find((entry) => entry.section === name && entry.part === '') || null;
        const fresh = await serverOf(context, name, '', row, null);
        return { items: fresh.items, version: fresh.version };
      },
      writeServer: (items, version) => put(context, adapter, name, '', items, version),
      mergeWith: (all, options) => {
        const seen = apart ? apart.sides(all, base?.held || []) : { lists: all, notes: base?.held || [], left: [] };
        if (apart) { const wanted = (list) => list.filter((item) => !aside.has(item.id)); seen.lists.here = wanted(seen.lists.here); current = wanted(apart.view(current)); }
        const held = place ? seen.notes.map((note) => ({ ...note, had: bare(note.had, place), server: bare(note.server, place) })) : seen.notes, mergeItems = (lists) => mergeHeld(lists, options, { held, retry });
        const merged = place ? mergePlaced(place, seen.lists, mergeItems, { had: base?.row || null, retry }) : mergeItems(seen.lists);
        if (seen.left.length) { merged.items = [...merged.items, ...seen.left].sort((a, b) => (a.id < b.id ? -1 : 1)); for (const item of seen.left) merged.untouched.add(item.id); }
        return merged;
      },
      applyHere: async (items, { untouched }) => {
        if (!canApply) throw new SectionStop('failed'); // cannot happen: a deferred section only reaches here with the server where it was
        if (!context.still()) throw new RoundStop('signed-out');
        const plan = planOf(current, items), ours = (id) => !untouched.has(id);
        const asked = { ...plan, add: plan.add.filter((item) => ours(item.id)), change: plan.change.filter((item) => ours(item.id)), remove: plan.remove.filter(ours), removed: plan.removed.filter((item) => ours(item.id)) };
        const outcome = await adapter.apply(profileId, asked);
        for (const id of outcome?.skipped || []) skipped.add(id);
        current = await visible();
        for (const id of untaken(asked, items, current, { resolve: adapter.resolve, place })) skipped.add(id); // whatever the section said: what is not here as asked must not go up as this computer's word
        const now = [...items.filter((item) => !skipped.has(item.id)), ...current.filter((item) => skipped.has(item.id))]; // what it could not take is not here
        return place ? placedAs(now, current, place) : now;
      },
      keepBoth: adapter.keepBoth || null, resolve: adapter.resolve || null, lasting: adapter.lasting || null, again: !tried.has(name),
    });
    if (result.status === 'busy') return { status: 'busy' };
    if (!context.still()) throw new RoundStop('signed-out');
    const held = notesOf(skipped, current, result.base, place), kept = agreed(result.base, held);
    const row = place ? rowOf(current, place) : [], ownRow = place && !sameRow(row, rowOf(result.base, place)) ? { row } : {}; // it could not take the account's order (its Spaces are put away): its own is no move
    saveBase(profileId, name, { keyCheck, version: result.version, items: kept, held, ...ownRow, ...(result.words?.length ? { words: result.words } : {}) }, adapter);
    tried.add(name);
    rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, result.version);
    stateOf(profileId).waiting.delete(name);
    stateOf(profileId).counts[name] = countOf(adapter, [...kept, ...held.flatMap((note) => (note.had && note.server ? [note.server] : []))]);
    return { status: 'synced', applied: result.applied, uploaded: result.uploaded, skipped: held.length };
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
    if (!context.still()) throw new RoundStop('signed-out');
    rt2.listing[name] = lists;
    if (adapter.absorb) await adapter.absorb(profileId, lists, contextOf(profileId)); // history-removed: what the other computers deleted is deleted here too
    if (adapter.offers || !adapter.absorb) rt2.offers[name] = adapter.offers ? await adapter.offers(profileId, lists) : [];
    rt2.counts[name] = here.length;
    return { status: 'synced' };
  }

  /** The identity (plan 5.6): ONE package holding {id:'identity', blob (the key, certificate and recognition: sealed with the section key like everything else), points, hasCard}. Nothing is sent about it until it is clear which identity the
   *  account keeps: no account identity yet (this computer's goes up), the same key (recognition is merged), a different one and this computer's never used (adopt the account's silently), one of the two sets with no points that never reported (14.11, dual boot: the side with points wins without asking, the other is kept aside) or both used (the person CHOOSES once: `sync.identity-choice`;
   *  the other one is kept aside on this computer, never deleted). The server is never told which was chosen: it only holds the sealed package. */
  async function identitySection(context, adapter, options = {}) {
    const { profileId, userId, rows } = context, name = adapter.section;
    if (typeof adapter.clear === 'function' && !adapter.clear(profileId)) throw new SectionStop('failed'); // an earlier account's identity could not go yet: this one's comes when it has (the round is owed)
    if (typeof adapter.keeps !== 'function' || !adapter.keeps(profileId, userId)) return identityRound(context, adapter, options);
    // Something this account had left behind on this computer (N4 of the review): it comes back now, or the person is asked; it never stays put away without a word. The account's own goes first.
    const header = rows.find((row) => row.section === name && row.part === '') || null, theirs = adapter.cleanItem((await serverOf(context, name, '', header, null, { download: true })).items[0]);
    if (!context.still()) throw new RoundStop('signed-out');
    const first = theirs ? await identityRound(context, adapter, options) : null;
    if (first?.status === 'choose') return first;
    for (let turn = 0; turn < 8; turn++) { // what is taken or turned down no longer waits
      const waiting = adapter.waiting(profileId, userId, theirs?.blob.publicKey ?? null);
      if (!waiting) break;
      const asked = await weighWaiting(context, adapter, waiting, theirs);
      if (asked) return asked;
    }
    return first ?? identityRound(context, adapter, options); // the account holds none: before this computer's own could go up
  }
  /**
   * What waits for this account against the identity on the profile: taken back when nothing speaks against it, else the person is asked once, as with any two sets. The answer of a question, or null when it is settled.
   * THE SIDES OF THE QUESTION. "The account's" is what the account holds, and that is on the profile by now (`theirs`, or one the person has just chosen for it); what waits was left on this computer, so it is "This computer's". Only when the
   * account holds nothing and the profile has points of its own is it the other way round: those are this computer's, and what waits is what the account had.
   * TWO OF THE PROFILE'S OWN (`waiting.own`): the one that waits was here first, so it is "This computer's"; the one on the profile came with an account that is deleted, and this account gets it unless the person says otherwise.
   */
  async function weighWaiting(context, adapter, waiting, theirs) {
    const { profileId, userId } = context, state = load(profileId), rts = stateOf(profileId), key = waiting.blob.publicKey, own = adapter.publicKey(profileId), owner = adapter.owner(profileId);
    const accounts_ = Boolean(theirs) || owner === userId || waiting.own === true, facts = adapter.facts(profileId), isTheirs = theirs?.blob.publicKey === own;
    // what the account's package says of it counts too: this computer has not asked for its points yet
    const here = isTheirs ? { hasCard: facts.hasCard || theirs.hasCard, points: Math.max(facts.points, theirs.points), engaged: facts.engaged === true || theirs.blob.recognition?.engaged === true } : facts;
    const worth = here.hasCard || here.points > 0 || here.engaged === true, said = state.waitingKeep, answer = said && said.key === key && said.against === own ? said.keep : null;
    const done = () => { delete state.waitingKeep; rts.identityChoice = null; rts.choiceAbout = null; save(profileId); };
    if (key !== own && answer === 'here') { adapter.turnDown(profileId, userId, key, own, waiting.own); done(); return null; }
    if (key === own || answer === 'waiting' || !worth) {
      if (key !== own && worth) {
        const mine = await adapter.exportOwn(profileId);
        if (!context.still()) throw new RoundStop('signed-out');
        if (!mine || adapter.setAside(profileId, { ...mine, points: here.points }, owner === userId ? { userId, over: key } : waiting.own ? { over: key } : {}) !== true) throw new SectionStop('failed');
      }
      if (adapter.takeWaiting(profileId, userId, key, waiting.own) !== true) throw new SectionStop('failed');
      if (theirs && theirs.blob.publicKey !== key) state.identity = { keep: 'mine', mine: key, theirs: theirs.blob.publicKey, at: now() }; // the next full round puts it into the account, and what the account holds is set aside
      done();
      return null;
    }
    const side = (from) => ({ hasCard: from.hasCard === true, points: from.points }), mine = accounts_ ? waiting : here, account = accounts_ ? here : waiting;
    rts.identityChoice = { needed: true, mine: side(mine), account: side(account), suggest: adapter.suggest(side(mine), side(account)) };
    rts.choiceAbout = { waiting: key, against: own, mineWaits: accounts_ };
    return { status: 'choose' };
  }
  async function identityRound(context, adapter, { readOnly = false } = {}) {
    const { profileId, keyCheck, rows } = context, name = adapter.section, rt = load(profileId), rts = stateOf(profileId);
    const header = rows.find((row) => row.section === name && row.part === '') || null;
    const mine = await adapter.exportOwn(profileId);
    if (!mine) { rts.identityChoice = null; return { status: 'synced' }; }   // a private profile, or no readable key: nothing to move
    const server = await serverOf(context, name, '', header, null, { download: true });
    if (!context.still()) throw new RoundStop('signed-out'); // from here to the end nothing is waited for before the identity is on the profile
    const theirs = adapter.cleanItem(server.items[0]);
    // What another account brought here (its person signed out and the account could not be seen to hold it) is not this account's: it never goes up, and it makes room for this account's own.
    const owner = typeof adapter.owner === 'function' ? adapter.owner(profileId) : null, foreign = Boolean(owner) && owner !== context.userId;
    const hash = (value) => crypto.createHash('sha256').update(canonical(value)).digest('hex'), digest = (item) => hash(adapter.fingerprint(item));
    // The face: the account's is offered to a profile that has none; this computer's goes up only when the account has none or the person changed it here since the last look.
    if (theirs?.face && typeof adapter.wear === 'function' && adapter.wear(profileId, theirs.face)) rt.face = hash(adapter.face(profileId));
    const face = typeof adapter.face === 'function' ? adapter.face(profileId) : null, worn = face ? hash(face) : null, changed = Boolean(face) && rt.face !== undefined && rt.face !== worn;
    const wanted = !theirs?.face || changed ? face : theirs.face, faceMoves = Boolean(wanted) && hash(wanted) !== hash(theirs?.face ?? null);
    const dress = (item) => { const { face: _own, ...rest } = item; return wanted ? { ...rest, face: wanted } : rest; };
    if (worn && !readOnly && !changed) rt.face = worn;
    const upload = async (plain) => {
      if (readOnly || foreign) return { status: 'held' }; // this round reads: what would go up waits for a full round; another account's never goes up
      const item = dress(plain);
      const answer = await put(context, adapter, name, '', [item], server.version);
      if (answer.ok) { rt.own[name] = { version: answer.version, digest: digest(item) }; rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, answer.version); rts.identityChoice = null; if (worn) rt.face = worn; return { status: 'synced', uploaded: true }; }
      return { status: 'busy' };
    };
    // The person's answer is about two keys: when either is another one by now it says nothing, and they are asked again. (An answer from before the keys were kept with it counts.)
    const choice = rt.identity && KEEP.includes(rt.identity.keep) && [undefined, mine.blob.publicKey].includes(rt.identity.mine) && [undefined, theirs?.blob.publicKey].includes(rt.identity.theirs) ? rt.identity.keep : null;
    if (!theirs) return upload(mine);
    if (theirs.blob.publicKey === mine.blob.publicKey) {
      rts.identityChoice = null;
      await adapter.adopt(profileId, theirs.blob, { mode: 'current' });   // the same key: only the recognition and the certificate are merged
      const again = await adapter.exportOwn(profileId);
      const last = rt.own[name];
      if (again && ((digest(again) !== digest(theirs) && !(last && last.digest === digest(again) && last.version === server.version)) || faceMoves)) return upload(again);
      rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, server.version);
      return { status: 'synced' };
    }
    const takeAccount = async () => {
      adapter.setAside(profileId, mine, owner === context.userId ? { userId: owner, over: theirs.blob.publicKey } : foreign ? { userId: owner } : {}); // one this same account had brought waits for it, turned down for the one it holds now; one of the profile's own comes back when the account leaves
      const taken = await adapter.adopt(profileId, theirs.blob, { mode: 'new', account: context.userId });
      if (!taken || taken.ok !== true) throw new SectionStop('failed');
      delete rt.identity; delete rt.askIdentity; save(profileId); rts.identityChoice = null;
      rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, server.version);
      return { status: 'synced' };
    };
    const keepMine = async () => {
      if (readOnly) { rts.identityChoice = null; delete rt.askIdentity; return { status: 'held' }; } // kept as it is here; the account learns of it (and the other one is set aside) with the first full round
      const done = await upload(mine);
      if (done.status === 'synced') { adapter.setAside(profileId, theirs, { userId: context.userId, over: mine.blob.publicKey }); delete rt.identity; delete rt.askIdentity; save(profileId); }
      return done;
    };
    if (foreign) return takeAccount();
    if (choice === 'account') return takeAccount();
    if (choice === 'mine') return keepMine();
    if (!adapter.facts(profileId).used) {
      const taken = await adapter.adopt(profileId, theirs.blob, { mode: 'current', account: context.userId });
      if (taken && taken.ok === true) { rts.identityChoice = null; rt.seen[seenKey(name, '')] = Math.max(rt.seen[seenKey(name, '')] || 0, server.version); return { status: 'synced' }; }
    }
    // 14.11 (dual boot): a set with no points that never reported is not worth a choice (a fresh side's own Insider card is its only use): the side with points wins without asking, the other is kept aside
    const settled = typeof adapter.autoKeep === 'function' ? adapter.autoKeep(adapter.facts(profileId), { points: theirs.points, hasCard: theirs.hasCard, engaged: theirs.blob?.recognition?.engaged === true }) : null;
    // ... but a pass of this profile's own is worth one: a sign-in never replaces it without a word, whatever its points (the computers of 14.11's report had signed in before; their rounds settle it as they did)
    if (readOnly && adapter.facts(profileId).hasCard) { rt.askIdentity = true; save(profileId); }
    if (settled === 'account' && !(rt.askIdentity === true && adapter.facts(profileId).hasCard)) return takeAccount();
    if (settled === 'mine') return keepMine();
    // both have their own: nothing is sent until the person chooses
    const me = adapter.facts(profileId);
    rts.identityChoice = { needed: true, mine: { hasCard: me.hasCard, points: me.points }, account: { hasCard: theirs.hasCard, points: theirs.points }, suggest: adapter.suggest(me, theirs) }; rts.choiceAbout = { mine: mine.blob.publicKey, theirs: theirs.blob.publicKey };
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
    if (!context.still()) throw new RoundStop('signed-out');
    await adapter.absorb(profileId, lists, contextOf(profileId));
    rt2.counts[name] = typeof adapter.count === 'function' ? await adapter.count(profileId) : null;
    if (more) rt2.more = true;
    return { status: 'synced' };
  }

  /** Does the profile still hold the account a round began with? (No such answer from the account side, as in a test: the round's own `gone` is all there is.) */
  const stillFor = (profileId, userId) => {
    const rt = stateOf(profileId), which = () => (typeof accounts.signInOf === 'function' ? accounts.signInOf(profileId) : null), signIn = which();
    return () => { try { return runtime.get(profileId) === rt && signedIn(profileId) && which() === signIn && (typeof accounts.userIdOf !== 'function' || accounts.userIdOf(profileId) === userId); } catch { return false; } };
  };
  /** A round's client that knows whose it is: an answer that comes after the person signed out (or somebody else signed in) ends the round, before anything of it is merged, applied or noted. */
  const boundClient = (client, still) => Object.freeze({ available: client.available, ...Object.fromEntries(['state', 'get', 'create', 'update', 'remove'].filter((name) => typeof client[name] === 'function').map((name) => [name, async (...given) => {
    if (!still()) throw new RoundStop('signed-out');
    const answer = await client[name](...given);
    if (!still()) throw new RoundStop('signed-out');
    return answer;
  }])) });
  /** A round whose account left while it ran leaves no file; the files of somebody who has signed in meanwhile are theirs. */
  const left = (profileId) => { if (!signedIn(profileId)) wipe(profileId); };
  /**
   * Is the identity this profile holds in the account, in a package this account's key opens, with the pass it has here? The account service asks before a sign-out takes it away (`session` is its own, with a token it has just proved).
   * One read of the table and one of the package; anything but a plain yes is a no.
   */
  async function confirmIdentity(profileId, session) {
    const adapter = on() && !stopped ? listed().find((item) => item.mode === 'identity') : null;
    if (!adapter || !usable(adapter, profileId)) return false;
    const electronSession = getSession(profileId);
    try { if (!electronSession || routeReady(electronSession) === false) return false; } catch { return false; }
    const client = readOnlyClient(createSyncClient({ config: { url: session.url, key: session.key }, accessToken: session.accessToken, send: session.signal ? (request, through) => send({ ...request, signal: session.signal }, through) : send, session: electronSession }));
    if (!client.available()) return false;
    const listing = await client.state(), header = listing.ok ? listing.rows.find((row) => row.section === adapter.section && row.part === '') : null;
    if (!header || header.keyCheck !== session.keyCheck) return false;
    const fetched = await client.get(adapter.section, '');
    if (!fetched.ok || !fetched.row || fetched.row.keyCheck !== session.keyCheck || fetched.row.version < header.version) return false;
    const opened = await open(session.dataKey, { userId: session.userId, section: adapter.section, part: '', version: fetched.row.version }, fetched.row.sealed).catch(() => null);
    const theirs = adapter.cleanItem(opened?.value?.items?.[0]), mine = await adapter.exportOwn(profileId);
    return Boolean(theirs && mine && theirs.blob.key === mine.blob.key && theirs.blob.publicKey === mine.blob.publicKey && (!mine.blob.cert || Boolean(theirs.blob.cert)));
  }
  /** Signed in, with a key to read by, but with no pass yet: worth looking again. */
  const looksAgain = (profileId) => { try { return !stopped && signedIn(profileId) && !entitled(profileId) && !(typeof accounts.keyless === 'function' && accounts.keyless(profileId)); } catch { return false; } };
  /** The identity round's client for a sign-in: the two reads of the table and nothing else. */
  const readOnlyClient = (client) => Object.freeze({ available: client.available, state: client.state, get: client.get });
  /**
   * The account's identity package, read once after a sign-in (see THE READ AT SIGN-IN). {ok:true} | {ok:false, error}; whatever fails is owed.
   */
  async function pullIdentity(profileId) {
    if (!on() || stopped || !ordinary(profileId) || !signedIn(profileId)) return { ok: false, error: 'off' };
    const adapter = listed().find((item) => item.mode === 'identity');
    if (!adapter || !usable(adapter, profileId)) return { ok: false, error: 'off' };
    const rt = stateOf(profileId);
    if (!load(profileId).pull) { load(profileId).pull = true; save(profileId); }
    if (rt.pulling) return rt.pulling;
    clearPull(profileId);
    rt.pulling = (async () => {
      let result;
      try { if (rt.running) await rt.running.catch(() => {}); result = await readIdentity(profileId, adapter); } catch (error) { result = { ok: false, error: error instanceof RoundStop || error instanceof SectionStop ? error.code : 'failed' }; }
      if (runtime.get(profileId) !== rt) { left(profileId); return { ok: false, error: 'signed-out' }; } // signed out while it was read
      rt.pulling = null;
      // `asked`: the person has not chosen yet; after a restart they are asked again
      rt.pulledAt = now();
      if (result.ok) {
        if (!result.asked && !(result.missing && !entitled(profileId))) delete load(profileId).pull; else load(profileId).pull = true;
        rt.pullBackoff = 0;
        if (entitled(profileId)) setDue(profileId, now() + NOW_DELAY); // sync was on here before (a sign-in after the service ended the old session): it goes on now
        else if (looksAgain(profileId)) { rt.pullTimer = setTimer(() => { rt.pullTimer = null; void pullIdentity(profileId).catch(() => {}); }, EVERY + Math.floor((random(2).readUInt16BE(0) / 65535) * JITTER)); rt.pullTimer?.unref?.(); }
      } else if (!stopped && signedIn(profileId) && rt.pullBackoff < BACKOFF.length) {
        rt.pullTimer = setTimer(() => { rt.pullTimer = null; void pullIdentity(profileId).catch(() => {}); }, BACKOFF[rt.pullBackoff++]);
        rt.pullTimer?.unref?.();
      }
      save(profileId);
      try { emit(profileId); } catch { /* a closed window */ }
      return result;
    })();
    return rt.pulling;
  }
  async function readIdentity(profileId, adapter) {
    let session = null;
    try { session = accounts.identitySessionFor(profileId); } catch { session = null; }
    if (!session || !session.dataKey || typeof session.accessToken !== 'function') return { ok: false, error: 'signed-out' };
    const dataKey = Buffer.from(session.dataKey);
    try { session.dataKey.fill(0); } catch { /* the caller's copy: zeroed as it asked */ }
    bind(profileId, session);
    try {
      const electronSession = getSession(profileId);
      let route = true;
      try { route = routeReady(electronSession) !== false; } catch { route = false; }
      if (!electronSession || !route) throw new RoundStop('offline');
      const still = stillFor(profileId, session.userId), client = boundClient(readOnlyClient(createSyncClient({ config: { url: session.url, key: session.key }, accessToken: session.accessToken, send, session: electronSession })), still);
      if (!client.available()) throw new RoundStop('offline');
      const listing = await client.state();
      if (!listing.ok) throw new RoundStop(listing.error);
      const context = { profileId, client, dataKey, userId: session.userId, keyCheck: session.keyCheck, still, rows: listing.rows.filter((row) => row.section === adapter.section) };
      const outcome = context.rows.length || (typeof adapter.waiting === 'function' && adapter.waiting(profileId, session.userId)) ? await identitySection(context, adapter, { readOnly: true }) : null;
      // nothing there yet, or sealed with a key this account no longer has (a reset): owed until another computer has put it back
      const missing = !context.rows.some((row) => row.part === '' && row.keyCheck === session.keyCheck);
      return { ok: true, ...(outcome?.status === 'choose' ? { asked: true } : {}), ...(missing ? { missing: true } : {}) };
    } finally { dataKey.fill(0); }
  }

  async function run(profileId, { manual }) {
    const rt = stateOf(profileId);
    if (rt.pulling) await rt.pulling.catch(() => {});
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
    if (!ready(profileId) || !entitled(profileId)) return { ok: false, error: 'off' };
    let session = null;
    try { session = accounts.sessionFor(profileId); } catch { session = null; }
    if (!session || !session.dataKey || typeof session.accessToken !== 'function') { rt.lastError = 'signed-out'; return { ok: false, error: 'signed-out' }; }
    const dataKey = Buffer.from(session.dataKey);
    try { session.dataKey.fill(0); } catch { /* the caller's copy: zeroed as it asked */ }
    const state = bind(profileId, session); // another account than the last one: its switch is off again and it is asked first; another data key: a first sync with "add"
    if (!ready(profileId)) { dataKey.fill(0); return { ok: false, error: 'off' }; }
    try {
      const electronSession = getSession(profileId);
      let ready = true;
      try { ready = routeReady(electronSession) !== false; } catch { ready = false; }
      if (!electronSession || !ready) throw new RoundStop('offline'); // the profile's own route (a proxy the person chose) is not ready: nothing is sent
      const still = stillFor(profileId, session.userId), client = boundClient(createSyncClient({ config: { url: session.url, key: session.key }, accessToken: session.accessToken, send, session: electronSession, writer: writerLabel ? writerLabel(state.computerId) : `c-${state.computerId.slice(0, 8)}` }), still);
      if (!client.available()) throw new RoundStop('offline');
      rt.nudge = null;
      const listing = await client.state();
      if (!listing.ok) throw new RoundStop(listing.error);
      rt.usage = listing.rows.reduce((total, row) => total + row.size, 0);
      const context = { profileId, client, dataKey, userId: session.userId, keyCheck: session.keyCheck, still, rows: listing.rows };
      let firstError = null;
      for (const adapter of listed()) {
        if (stopped || gone() || !still()) break;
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
      if (gone()) { left(profileId); return { ok: false, error: 'signed-out' }; }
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
      if (gone()) { left(profileId); return { ok: false, error: 'signed-out' }; }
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
    settleAccount(ctx.profileId);
    const state = load(ctx.profileId), rt = stateOf(ctx.profileId);
    // Signed in with no pass on this profile: no sync. The one thing the person may still be asked is which points and card to keep (the read at sign-in found both sides with their own).
    if (!entitled(ctx.profileId)) return { available: false, needsPass: true, pulling: Boolean(rt.pulling), identityChoice: rt.identityChoice?.needed ? rt.identityChoice : { needed: false } };
    const out = {}, needed = !chosen(ctx.profileId), first = {}, waits = new Set([...rt.waiting.keys()].map((name) => listed().find((adapter) => adapter.section === name)?.follows || name));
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
    return { available: true, on: state.on === true, identityChoice: choice || { needed: false }, firstChoice: needed ? { needed: true, sections: first } : { needed: false }, lastSyncAt: rt.lastSyncAt || null, lastError: rt.lastError, waiting: waits.size, waitingSections: [...waits], running: Boolean(rt.running), sections: out, storage: { used: rt.usage, limit: STORAGE_LIMIT }, offers: { ...rt.offers } };
  }
  /** While the first choice is pending: how many items of each real kind are on this computer (the adapters' own local read; nothing leaves the computer). */
  async function countHere(profileId) {
    const rt = stateOf(profileId);
    for (const adapter of listed()) {
      if (!choosable(adapter, profileId)) continue;   // an opt-in kind (passwords) is never read just to be counted
      try { const items = await adapter.read(profileId); rt.here[adapter.section] = Array.isArray(items) ? countOf(adapter, items) : null; } catch { rt.here[adapter.section] = null; }
    }
  }
  const pending = (ctx) => load(ctx.profileId).on === true && !chosen(ctx.profileId);
  const reply = (ctx, ok, error) => ({ ok, ...(ok ? {} : { error }), view: view(ctx) });

  const handlers = {
    async state(ctx) {
      const seen = view(ctx);
      if (seen.available && pending(ctx)) await countHere(ctx.profileId);
      if (seen.needsPass && !seen.pulling && looksAgain(ctx.profileId) && now() - stateOf(ctx.profileId).pulledAt >= MIN_GAP) void pullIdentity(ctx.profileId).catch(() => {});
      return reply(ctx, true);
    },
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
      if (request.on !== true) { for (const each of listed()) if ((each.follows || each.section) === request.section) stateOf(ctx.profileId).waiting.delete(each.section); } else if (state.on) setDue(ctx.profileId, now() + NOW_DELAY);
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
      state.pullFirst = mode === 'account-only' ? Object.fromEntries([...names, ...listed().filter((adapter) => adapter.follows && adapter.mode === 'merge' && names.includes(adapter.follows)).map((adapter) => adapter.section)].map((name) => [name, true])) : {}; // what goes with a chosen kind goes the same way
      state.firstChoice = { mode, at: now() };
      save(ctx.profileId);
      setDue(ctx.profileId, now() + NOW_DELAY, true);
      return reply(ctx, true);
    },
    /** The one-time choice of which identity the account keeps (only while the engine says `identityChoice.needed`). The other one is kept aside on this computer. The choice is carried out by a round at once; nothing about it is sent to the server but the sealed package. */
    async identityChoice(ctx, request) {
      const rts = stateOf(ctx.profileId);
      const seen = view(ctx);
      if ((!seen.available && !seen.needsPass) || !rts.identityChoice || rts.identityChoice.needed !== true) return reply(ctx, false, 'failed');
      const state = load(ctx.profileId);
      const about = rts.choiceAbout ?? {}; // the two keys the question was about
      if (about.waiting) state.waitingKeep = { key: about.waiting, against: about.against, keep: (request.keep === 'mine') === about.mineWaits ? 'waiting' : 'here', at: now() }; else state.identity = { keep: request.keep, mine: about.mine, theirs: about.theirs, at: now() }; // about what waited here for this account, or about what the account holds
      save(ctx.profileId);
      if (!ready(ctx.profileId) || !entitled(ctx.profileId)) { const read = await pullIdentity(ctx.profileId); return reply(ctx, read.ok, read.error || 'failed'); } // asked by the read at sign-in: carried out by it, with no write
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
    view, pullIdentity, confirmIdentity,
    /** The profiles that have sync files here. */
    list() { try { return fileSystem.readdirSync(directory).filter((name) => { try { return fileSystem.statSync(path.join(directory, name)).isDirectory(); } catch { return false; } }); } catch { return []; } },
    /** After the first window shows: the first round of each profile whose switch is on comes 20 s later. Nothing at all while sync is off. */
    start() {
      stopped = false; started = true;
      if (!on()) return;
      // Files from before accounts were noted: the account signed in now is the one they are about (nobody can have signed in to another one before the first window).
      for (const profile of profiles()) if (!profile.private && !profile.tor) { try { const state = load(profile.id), userId = signedIn(profile.id) && typeof accounts.userIdOf === 'function' ? accounts.userIdOf(profile.id) : null; if (state.keyCheck && !state.account && userId) { state.account = userId; save(profile.id); } } catch { /* a profile with an odd id */ } }
      launchTimer = setTimer(() => { launchTimer = null; for (const profile of profiles()) if (!profile.private && !profile.tor) { try { if (ready(profile.id)) setDue(profile.id, now(), true); if (load(profile.id).pull || looksAgain(profile.id)) void pullIdentity(profile.id).catch(() => {}); } catch { /* a profile with an odd id */ } } }, LAUNCH_DELAY);
      launchTimer?.unref?.();
    },
    /** The person changed something that syncs: a round in 2 minutes, but never sooner than 10 minutes after the last one. */
    noteChange(profileId) { try { if (on() && !stopped && ready(profileId)) setDue(profileId, Math.max(now() + AFTER_CHANGE, stateOf(profileId).lastRunAt + MIN_GAP)); } catch { /* an odd id */ } },
    /** A quit has begun: no timer, nothing new starts. */
    stop() { stopped = true; if (launchTimer) clearTimer(launchTimer); launchTimer = null; for (const profileId of runtime.keys()) { clearDue(profileId); clearPull(profileId); } try { bridge.clear(); } catch { /* nothing pending */ } },
    /** A profile was removed: its local sync files go (the account's copies on the server stay: they are the account's). */
    forget(profileId) { try { clearDue(profileId); clearPull(profileId); runtime.delete(profileId); local.delete(profileId); wipe(profileId); } catch { /* gone is the goal */ } },
    /** For tests and the end-to-end script: the next time a round is due, and whether a round is running. */
    dueAt: (profileId) => stateOf(profileId).due,
    running: (profileId) => Boolean(stateOf(profileId).running),
    syncNow: (profileId) => run(profileId, { manual: true }),
    get stopped() { return stopped; },
    get started() { return started; },
  };
}

module.exports = { createSyncService, LAUNCH_DELAY, EVERY, JITTER, AFTER_CHANGE, MIN_GAP, BACKOFF, STORAGE_LIMIT };
