'use strict';
// Round 4, sync: history (sections `history` and `history-removed`), applied quietly (nothing on screen moves). Plan 5.1 / 5.2.
//
//   history          ONE package per computer per DAY (part = this computer's id, "-" and the day, UTC): {id, url, title, time} of this computer's OWN visits of that day, newest first; only the newest 5000 visits overall.
//                    Each package has ONE writer, so nothing is merged: the other computers' days are read and their visits are ADDED to this profile's history (the visit's own id is a uuid, the same everywhere; a visit that came
//                    from another computer carries `syncFrom`, so it is never uploaded again as this computer's own). The engine's `days` mode uploads the days that changed (newest first, at most 100 a round), takes away this
//                    computer's days that are gone, and fetches the other computers' days that changed.
//   history-removed  ONE package per computer (part = its id): the ids of the visits this computer's person REMOVED in the last 90 days, so a deletion spreads: every other computer deletes those visits too and never takes them
//                    back from a day package that still holds them. A removal is noticed by comparing the visits now with the ids of the last round (a small private file: ids and times, never an address or a title);
//                    visits that left only because the 5000 limit dropped the oldest are not removals. It follows the History switch (no row of its own) and runs BEFORE history in a round.
// Reads and writes only this profile's visits in the window's state (`browsingHistory`), never a private or Tor profile's, never an address that is not a web address or is an onion address. Incoming visits are untrusted:
// each is checked (id, web address, time) before it is written. Both kinds are OFF behind HISTORY_SYNC_ENABLED (sync-config.cjs; test variable ACIRA_SYNC_HISTORY=1).
const { kindEnabled } = require('../sync-config.cjs');
const { change, ordinary } = require('./common.cjs');
const payloads = require('../../transfer/payload.cjs');

const KEEP = 5000, REMOVED_MS = 90 * 86400000, MAX_REMOVED = 5000, STATE = 'history';
const ID = /^visit-[0-9a-f-]{8,64}$/i, ANY_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const timeOf = (value) => { const at = Date.parse(value); return Number.isFinite(at) ? at : NaN; };
const onion = (url) => { try { return new URL(url).hostname.endsWith('.onion'); } catch { return true; } };
const mineOf = (profileId) => (visit) => (visit.browserProfileId || visit.profileId) === profileId;

/** A visit as the package carries it, or null (not a web address, an onion address, no id or no time). */
function cleanVisit(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string' || !ANY_ID.test(raw.id)) return null;
  const url = typeof raw.url === 'string' ? payloads.webUrl(raw.url) : null, at = timeOf(raw.time);
  if (!url || onion(url) || !Number.isFinite(at)) return null;
  return { id: raw.id, url, title: typeof raw.title === 'string' ? raw.title.slice(0, 2048) : '', time: new Date(at).toISOString(), ...(raw.personOnly === true ? { personOnly: true } : {}) }; // PAY9: the agent on the other computer may not search it either
}
const newestFirst = (a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function createHistorySections(deps) {
  const switchOn = () => (typeof deps.kindEnabled === 'function' ? deps.kindEnabled('history') === true : kindEnabled('history'));
  const eligible = () => switchOn();
  const own = (profileId) => {
    const state = deps.getState();
    if (!ordinary(state, profileId)) throw Object.assign(new Error('history: not an ordinary profile'), { code: 'private' });
    return (state.browsingHistory || []).filter(mineOf(profileId));
  };
  /** {known: {id: time (ms)} (the visits there were at the end of the last round), removed: [{id, at}] (this computer's removals), others: [{id, at}] (what the other computers removed)}. */
  const readState = (ctx) => {
    const raw = ctx.load(STATE);
    return { known: raw && raw.known && typeof raw.known === 'object' && !Array.isArray(raw.known) ? raw.known : {}, removed: Array.isArray(raw?.removed) ? raw.removed.filter((entry) => entry && typeof entry.id === 'string') : [], others: Array.isArray(raw?.others) ? raw.others.filter((entry) => entry && typeof entry.id === 'string') : [] };
  };
  const saveState = (ctx, state) => ctx.save(STATE, state);
  const knownOf = (visits) => Object.fromEntries(visits.map((visit) => [visit.id, timeOf(visit.time)]));

  /** Visits that this computer's person removed since the last round (not those the 5000 limit dropped). */
  const removals = (state, visits, now) => {
    const present = new Set(visits.map((visit) => visit.id)), oldest = visits.length >= KEEP - 10 ? Math.min(...visits.map((visit) => timeOf(visit.time)).filter(Number.isFinite)) : null;
    const have = new Set(state.removed.map((entry) => entry.id));
    for (const [id, at] of Object.entries(state.known)) {
      if (present.has(id) || have.has(id)) continue;
      if (oldest !== null && Number.isFinite(at) && at <= oldest) continue; // the limit dropped it
      state.removed.push({ id, at: now }); have.add(id);
    }
    state.removed = state.removed.filter((entry) => Number.isFinite(entry.at) && now - entry.at < REMOVED_MS).slice(-MAX_REMOVED);
  };

  const removed = {
    section: 'history-removed', title: 'Deleted history', available: true, quiet: true, applied: 'background', mode: 'own-part', limit: MAX_REMOVED, follows: 'history', eligible,
    /** This computer's own removals (read also notices what was removed since the last round). */
    async read(profileId, ctx) {
      const state = readState(ctx), visits = own(profileId);
      removals(state, visits, ctx.now);
      state.known = knownOf(visits); saveState(ctx, state);
      return state.removed.map(({ id, at }) => ({ id, at })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },
    /** What the other computers removed is removed here too (this computer's own removals are not touched). */
    async absorb(profileId, lists, ctx) {
      const state = readState(ctx), now = ctx.now, seen = new Map(state.others.map((entry) => [entry.id, entry.at]));
      for (const list of lists) for (const item of Array.isArray(list.items) ? list.items : []) if (item && typeof item.id === 'string' && ANY_ID.test(item.id) && !seen.has(item.id)) seen.set(item.id, Number.isFinite(item.at) ? Math.min(item.at, now) : now);
      state.others = [...seen].map(([id, at]) => ({ id, at })).filter((entry) => now - entry.at < REMOVED_MS).slice(-MAX_REMOVED * 3);
      const gone = new Set(state.others.map((entry) => entry.id)), visits = own(profileId), doomed = visits.filter((visit) => gone.has(visit.id));
      if (doomed.length) {
        const ids = new Set(doomed.map((visit) => visit.id));
        change(deps, (next) => { next.browsingHistory = next.browsingHistory.filter((visit) => !(mineOf(profileId)(visit) && ids.has(visit.id))); });
        for (const id of ids) delete state.known[id];  // removed because the others did: not this computer's own removal
      }
      saveState(ctx, state);
    },
  };

  const days = {
    section: 'history', title: 'History', available: true, quiet: true, applied: 'background', mode: 'days', limit: KEEP, eligible,
    /** This computer's own visits (not those that came from another computer), grouped by day: {day: [{id, url, title, time}]}. Only the newest 5000 of the whole history count. */
    async localDays(profileId) {
      const out = {};
      for (const visit of own(profileId).slice(0, KEEP)) {
        if (visit.syncFrom) continue;
        const clean = cleanVisit(visit);
        if (clean) (out[clean.time.slice(0, 10)] ||= []).push(clean);
      }
      for (const day of Object.keys(out)) out[day].sort(newestFirst);
      return out;
    },
    count: async (profileId) => own(profileId).length,
    /** Only for the first choice's count (what is on this computer): the ids of this profile's visits. */
    async read(profileId) { return own(profileId).map((visit) => ({ id: visit.id })); },
    /** The other computers' days: their visits are added to this profile's history (not the ones removed anywhere, not the ones already here). */
    async absorb(profileId, lists, ctx) {
      const state = readState(ctx), gone = new Set([...state.removed, ...state.others].map((entry) => entry.id));
      const visits = own(profileId), have = new Set(visits.map((visit) => visit.id));
      const incoming = new Map();
      for (const list of lists) for (const raw of Array.isArray(list.items) ? list.items : []) {
        const clean = cleanVisit(raw);
        if (clean && !gone.has(clean.id) && !have.has(clean.id) && !incoming.has(clean.id)) incoming.set(clean.id, { clean, from: String(list.part || '').slice(0, 8) });
      }
      const oldest = visits.length >= KEEP ? Math.min(...visits.map((visit) => timeOf(visit.time)).filter(Number.isFinite)) : -Infinity;
      const add = [...incoming.values()].filter(({ clean }) => timeOf(clean.time) > oldest).sort((a, b) => newestFirst(a.clean, b.clean)).slice(0, KEEP);
      if (add.length) {
        change(deps, (next) => {
          next.browsingHistory.push(...add.map(({ clean, from }) => ({ id: clean.id, browserProfileId: profileId, profileId: '', url: clean.url, title: clean.title || new URL(clean.url).hostname, time: clean.time, ...(clean.personOnly ? { personOnly: true } : {}), syncFrom: from })));
          next.browsingHistory.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
        });
      }
      state.known = knownOf(own(profileId)); saveState(ctx, state);   // what is here now is what the next round compares with
    },
  };
  return [removed, days];
}

module.exports = { createHistorySections, cleanVisit };
