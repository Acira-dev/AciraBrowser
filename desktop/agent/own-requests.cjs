'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// SEARCH3 (12 Dec 2026): the browser's OWN fetches made on a tab's session by the main process (the tab icon) reach Electron's webRequest with no web contents and no initiator, exactly like a request nobody
// could attribute. The trial hub counted every one of them as "page_less_unattributed" for EVERY live trial of the session, so a plain search Enter on one tab raised the "could not watch everything" question
// (F9 coverage_gap) whenever any tab of the session was drawing its icon (12 of 26 real parallel runs on the big shopping/video sites).
//
// The browser says so BEFORE the fetch happens, through ONE handle this module installs when the agent starts: `globalThis[Symbol.for('acira.agent.ownRequests')].note(address, { tabId, origin })` (tabId = the web
// contents id of the tab whose page declared the icon; origin = that page's address or origin) returns the function that ends the announcement. The browser's hook reads that global and does nothing when it is
// absent (agent off, not started yet): the request then counts as a gap, exactly as before (the safe side). Nothing in the browser requires this file; the registry lives only here, in the agent's bundle.
//
// The hub (quarantine-trial.cjs attribute) then judges an announced request, which names no web contents, no initiator and no referrer, as a request FROM the declaring tab's page (an icon on another site is a
// cross-site request of that page, held or asked like any other; a declaring tab the agent does not hold is a person's tab: nothing of the agent's to judge). When the declaring tab is unknown the request is claimed
// only when the declaring page's origin is the address's own origin or EVERY agent-held tab is on it; anything else stays a gap. A redirect of an announced fetch (the icon address answers with another address of the
// same origin) is recorded from the redirect event itself (noteHop), never by origin alone. Every failure falls back to the old behaviour: the request counts as a gap.
//
// The handle lives on the MAIN process's globalThis: the page's JavaScript runs in renderer processes and cannot reach it. It is a frozen object on a non-writable, non-configurable property, so no later code of the
// main process replaces it either; a second copy of this file (a packaged build may bundle it twice) finds the installed handle and uses it, so there is exactly one registry in the process.

const KEY = Symbol.for('acira.agent.ownRequests');

const MAX = 64;      // announced fetches in flight, all tabs together
const PER_TAB = 8;   // announced fetches in flight for one declaring tab (a page that names many icons exhausts only its own share; nothing is ever evicted)
const MAX_HOPS = 4;  // recorded redirect addresses per announced fetch
const TTL_MS = 20_000;

function build() {
  const byKey = new Map(), entries = new Set(), perTab = new Map();
  const keyOf = (url) => { try { return new URL(String(url)).href; } catch { return String(url); } };
  const originOf = (url) => { try { const o = new URL(String(url)).origin; return o === 'null' ? '' : o; } catch { return ''; } };
  const tabOf = (id) => (Number.isInteger(id) && id > 0 ? id : 0);

  /**
   * Announces `address` as being fetched by the browser itself for the page of tab `tabId` (0 / absent: unknown; `origin`: that page's address or origin). `ttlMs` shortens the announcement. Returns the function that
   * ends it (idempotent). When a table is full nothing is registered (and nothing is evicted): the fetch simply counts as a gap, exactly as before.
   */
  function note(address, { tabId, origin, ttlMs } = {}) {
    const tab = tabOf(tabId), key = keyOf(address), addressOrigin = originOf(address);
    if (!addressOrigin) return () => undefined;
    for (const e of byKey.get(key) || []) if (e.tab === tab && e.keys.has(key) && e.first === key) { e.refresh(ttlMs); return e.release; } // the same page naming the same address again: one announcement
    if (entries.size >= MAX || (perTab.get(tab) || 0) >= PER_TAB) return () => undefined;
    const entry = { tab, origin: addressOrigin, declared: originOf(origin) || '', first: key, keys: new Set([key]), hops: 0, timer: null, release: null, refresh: null };
    entries.add(entry);
    perTab.set(tab, (perTab.get(tab) || 0) + 1);
    let set = byKey.get(key); if (!set) byKey.set(key, (set = new Set())); set.add(entry);
    let released = false;
    entry.release = () => {
      if (released) return;
      released = true;
      if (entry.timer) clearTimeout(entry.timer);
      for (const k of entry.keys) { const s = byKey.get(k); if (s) { s.delete(entry); if (!s.size) byKey.delete(k); } }
      entries.delete(entry);
      const n = (perTab.get(tab) || 1) - 1;
      if (n <= 0) perTab.delete(tab); else perTab.set(tab, n);
    };
    entry.refresh = (ms) => { if (released) return; if (entry.timer) clearTimeout(entry.timer); entry.timer = setTimeout(entry.release, Math.min(Number(ms) > 0 ? Number(ms) : TTL_MS, TTL_MS)); if (entry.timer.unref) entry.timer.unref(); };
    entry.refresh(ttlMs);
    return entry.release;
  }

  /** The declaring pages of every announced fetch of exactly this address ({tab: web contents id, 0 = unknown, origin: the declaring page's origin or ''}), or null when none is in flight. */
  function claimOf(address) {
    const set = byKey.get(keyOf(address));
    if (!set || !set.size) return null;
    return [...set].map((e) => ({ tab: e.tab, origin: e.declared }));
  }

  function isOwnRequest(address) { return claimOf(address) !== null; }

  /**
   * A redirect of an announced fetch (the webRequest redirect event: `fromUrl` answered with `toUrl`): the next address is announced too, for the same declaring page, ONLY when it is on the same origin as the
   * announced address (a hop to another origin stays an ordinary, unannounced request). Bounded per fetch. Returns whether it was recorded.
   */
  function noteHop(fromUrl, toUrl) {
    const set = byKey.get(keyOf(fromUrl));
    if (!set || !set.size) return false;
    const to = keyOf(toUrl), toOrigin = originOf(toUrl);
    let recorded = false;
    for (const entry of set) {
      if (toOrigin !== entry.origin || entry.hops >= MAX_HOPS || entry.keys.has(to)) continue;
      let target = byKey.get(to);
      if (!target) byKey.set(to, (target = new Set()));
      target.add(entry); entry.keys.add(to); entry.hops++;
      recorded = true;
    }
    return recorded;
  }

  return Object.freeze({ note, claimOf, isOwnRequest, noteHop, MAX, PER_TAB, MAX_HOPS, TTL_MS });
}

function install() {
  const found = Object.getOwnPropertyDescriptor(globalThis, KEY);
  if (found && found.value && typeof found.value.note === 'function' && typeof found.value.claimOf === 'function') return found.value; // another copy of this file installed it first: one registry
  const handle = build();
  try { Object.defineProperty(globalThis, KEY, { value: handle, writable: false, configurable: false, enumerable: false }); } catch { /* cannot install: the browser's hooks find nothing and requests count as a gap */ }
  return handle;
}

const handle = install();
module.exports = { handle, noteOwnRequest: handle.note, claimOf: handle.claimOf, isOwnRequest: handle.isOwnRequest, noteHop: handle.noteHop, MAX: handle.MAX, PER_TAB: handle.PER_TAB, MAX_HOPS: handle.MAX_HOPS, TTL_MS: handle.TTL_MS, KEY };
