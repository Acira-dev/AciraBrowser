'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Tracker / ad classification for the quarantine trial (WP-D, R20). The trial holds every request an unidentified click causes; a held CROSS-SITE request
// that the browser's OWN filter lists classify as an ad or tracker is dropped silently by the core (never released, never an ask). Without this, almost every
// click on a real site would end in a question, because pages beacon to analytics on nearly every interaction.
//
// Source of truth: the same lists the browser's content blocker uses (EasyList, EasyPrivacy, uBlock filters / privacy / badware / unbreak / quick fixes, Peter
// Lowe's list; see resources/filters/NOTICE.md), compiled by @ghostery/adblocker (MPL-2.0). Deliberately NOT DuckDuckGo Tracker Radar (CC BY-NC-SA).
// Engine: the user's updated cache (userData/filter-cache/engine.bin) when present, else the shipped resources/filters/engine.bin, else the list files
// parsed network-only. `match` is synchronous and returns null until the engine is ready or when anything fails: an unclassified request is simply
// counted like any other (an ask), never silently allowed or dropped.
//
// ctx: { electron?, log?, filtersPath? }  ->  { match({url, resourceType, pageUrl}) -> {kind:'ad_or_tracker', host} | null, ready(), load(), source() }

const fs = require('node:fs');
const path = require('node:path');

const LIST_FILES = ['easylist.txt', 'easyprivacy.txt', 'ubo-filters.txt', 'ubo-privacy.txt', 'ubo-badware.txt', 'unbreak.txt', 'ubo-quick-fixes.txt', 'plowe.txt'];
/** Navigations are never "trackers": the person's click may legitimately load a page. Everything else is judged. */
const NEVER = new Set(['mainFrame', 'subFrame']);

function createTrackerMatcher(ctx = {}) {
  const log = typeof ctx.log === 'function' ? ctx.log : () => {};
  const filtersPath = ctx.filtersPath || path.resolve(__dirname, '../../resources/filters');
  let engine = null;
  let from = 'none';
  let fromElectronDetails = null;
  let failed = false;

  const userData = () => { try { return ctx.electron && ctx.electron.app ? ctx.electron.app.getPath('userData') : ''; } catch { return ''; } };
  const engineFile = (file) => {
    try {
      const raw = fs.readFileSync(file);
      if (raw.length < 8 || raw.length > 96 * 1024 * 1024) return null;
      // the browser's cache layout: [u32 header length][JSON header {key}][serialized engine]
      const headerLength = raw.readUInt32LE(0);
      if (headerLength < 2 || headerLength > 1024 || 4 + headerLength >= raw.length) return null;
      const { ElectronBlocker } = require('@ghostery/adblocker-electron');
      return ElectronBlocker.deserialize(new Uint8Array(raw.subarray(4 + headerLength)));
    } catch (error) {
      log('tracker matcher: engine file unusable', file, error && error.message);
      return null;
    }
  };
  const parseLists = () => {
    try {
      const { FiltersEngine } = require('@ghostery/adblocker');
      const text = LIST_FILES.map((f) => { try { return fs.readFileSync(path.join(filtersPath, f), 'utf8'); } catch { return ''; } }).join('\n');
      if (text.length < 10000) return null;
      return FiltersEngine.parse(text, { enableCompression: true, loadNetworkFilters: true, loadCosmeticFilters: false, loadGenericCosmeticsFilters: false });
    } catch (error) {
      log('tracker matcher: parsing the lists failed', error && error.message);
      return null;
    }
  };

  /** Loads the engine once (synchronous, ~0.1-0.4 s from engine.bin, ~2 s when the lists must be parsed). Idempotent. */
  function load() {
    if (engine || failed) return !!engine;
    try {
      fromElectronDetails = require('@ghostery/adblocker-electron').fromElectronDetails;
      const ud = userData();
      const candidates = [ud ? ['updated', path.join(ud, 'filter-cache', 'engine.bin')] : null, ['bundled', path.join(filtersPath, 'engine.bin')]].filter(Boolean);
      for (const [label, file] of candidates) {
        const e = fs.existsSync(file) ? engineFile(file) : null;
        if (e) { engine = e; from = label; break; }
      }
      if (!engine) { engine = parseLists(); from = engine ? 'parsed' : 'none'; }
    } catch (error) {
      log('tracker matcher: load failed', error && error.message);
    }
    if (!engine) failed = true;
    return !!engine;
  }

  function match(r) {
    try {
      if (!engine && !load()) return null;
      if (!r || typeof r.url !== 'string' || NEVER.has(r.resourceType)) return null;
      const url = new URL(r.url);
      if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
      const request = fromElectronDetails({ id: 0, url: r.url, resourceType: r.resourceType || 'other', referrer: r.pageUrl || '', webContentsId: 0, method: 'GET' });
      const res = engine.match(request);
      // an exception rule ("@@...") means the lists themselves say this one is fine
      if (res && res.match === true && !res.exception) return { kind: 'ad_or_tracker', host: url.hostname };
      return null;
    } catch {
      return null;
    }
  }

  // Warm shortly after start so the first trial already has the engine (a ~0.1-0.4 s synchronous deserialize; never during startup itself).
  if (ctx.warm !== false) { const t = setTimeout(() => { try { load(); } catch { /* match() retries lazily */ } }, 4000); if (t && t.unref) t.unref(); }

  return { match, load, ready: () => !!engine, source: () => from };
}

module.exports = { createTrackerMatcher, LIST_FILES };
