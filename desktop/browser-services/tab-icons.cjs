'use strict';
// Tab icons for the browser chrome. The chrome UI used to draw `<img src="https://site/favicon.ico">` itself, which loads outside the tab's session: no
// proxy, no blocking, no cookie partition, and the site learns when you have a tab open. Icons are now fetched through the tab's own session and handed to
// the UI as data URLs. Images only, bounded in size and time, cached by address.
//
// Which icon: a page declares several (sizes, an .ico, an SVG), so resolveIcon asks icon-pick for the few files worth fetching for the biggest place an
// icon is drawn, measures each real file (icon-image: the true pixel size, the best picture of an .ico), and keeps the first that is sharp enough.
// Only files the page itself declares are fetched, with a plain request without cookies, and at most MAX_TRIES per page. A site that answers its own
// icon only to somebody signed in (a private dashboard) is asked once more with the cookies its page was loaded with: same origin only, never another
// address, and a redirect ends it. An icon that could not be had is asked for again soon: a site that was down for a minute is not a globe until you quit.
const { normalizeIcon, sideOf } = require('./icon-image.cjs');
const { plan, candidatesFrom, needFor, readPageLinks, isInline, inlineBytes } = require('./icon-pick.cjs');
// The most an icon file may weigh on the wire (an uncompressed .ico with every size up to 256 px is about 370 KB); what is kept is cut down by icon-image.
// What a file is comes from its bytes, never from its label: "image/jpg" and "image/ico" are common, wrong, and draw fine.
const MAX_BYTES = 1024 * 1024, MAX_CACHE = 400, FAILED_MS = 10000;
const originOf = (url) => { try { return new URL(url).origin; } catch { return ''; } };
function createTabIcons({ timeoutMs = 15000, nativeImage = null, now = () => Date.now() } = {}) {
  const cache = new Map(), failed = new Map();
  /** One request: {bytes} of a picture, or {refused: true} when the site answered with something else (a sign-in page, "not allowed"). Throws when it did not answer. */
  async function ask(session, url, init) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await session.fetch(url, { signal: controller.signal, ...init });
      if (!response.ok) return { refused: response.status === 401 || response.status === 403 };
      if (Number(response.headers.get('content-length')) > MAX_BYTES) { controller.abort(); return {}; }
      const bytes = Buffer.from(await response.arrayBuffer());
      return bytes.length && bytes.length <= MAX_BYTES ? { bytes } : {};
    } finally { clearTimeout(timer); }
  }
  /** The icon file at `url` made ready ({type, bytes, data (a data: URL), width, height, vector}), or null when it cannot be had. `pageUrl` is the page
   *  that declares it (see the second try above). Never throws. */
  async function fetchImage(session, url, need = needFor(2), pageUrl = '') {
    if (isInline(url)) { try { return normalizeIcon({ bytes: inlineBytes(url), need, nativeImage }); } catch { return null; } }
    if (!session || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
    // An in-memory session (private tab or window) has no storage path: its icons are fetched every time and never kept here after the page is gone.
    const keep = Boolean(session.storagePath), key = String(session.storagePath || session.partition || '') + '|' + need + '|' + url;
    if (keep && cache.has(key)) return cache.get(key);
    if (keep && now() - (failed.get(key) ?? -Infinity) < FAILED_MS) return null;
    let result = null;
    try {
      const made = (answer) => (answer.bytes ? normalizeIcon({ bytes: answer.bytes, need, nativeImage }) : null);
      const first = await ask(session, url, { credentials: 'omit', redirect: 'follow' });
      result = made(first);
      if (!result && (first.refused || first.bytes) && pageUrl && originOf(url) === originOf(pageUrl)) result = made(await ask(session, url, { credentials: 'include', redirect: 'error' }));
    } catch { result = null; }
    if (keep) {
      const into = result ? cache : failed;
      failed.delete(key); into.set(key, result || now());
      if (into.size > MAX_CACHE) into.delete(into.keys().next().value);
    }
    return result;
  }
  /** A data URL for the icon, or '' when it cannot be had. Never throws. */
  async function fetchIcon(session, url) { return (await fetchImage(session, url))?.data || ''; }
  /** The best icon this page declares, for a place `need` device pixels wide: {url, data, bytes, type, width, height, vector}, or null when it has none.
   *  `announced` is the engine's list of icon addresses, `links` the page's own `<link>` tags (icon-pick.readPageLinks) or null when unreadable.
   *  `usual`: a page that was read and declares nothing is asked for /favicon.ico, as the engine's own list does when it comes (it does not always). */
  async function resolveIcon(session, { announced = [], links = null, pageUrl = '', need = needFor(2), usual = false } = {}) {
    let best = null, candidates = candidatesFrom({ links, announced, pageUrl });
    if (!candidates.length && usual && links && /^https?:/i.test(pageUrl)) candidates = candidatesFrom({ announced: [originOf(pageUrl) + '/favicon.ico'] });
    for (const candidate of plan(candidates, need)) {
      if (best && !candidate.vector && candidate.px && candidate.px <= sideOf(best)) continue; // it says it is no bigger than what we have
      const found = await fetchImage(session, candidate.url, need, pageUrl);
      if (!found) continue;
      const icon = { url: candidate.url, ...found };
      if (icon.vector || sideOf(icon) >= need) return icon;
      if (!best || sideOf(icon) > sideOf(best)) best = icon;
    }
    return best;
  }
  /** resolveIcon for a page in a tab, given the tab's webContents: reads the page's `<link>` tags (a local read in an isolated world) and calls
   *  `deliver(icon|null)` with the answer. A page whose renderer is too busy to answer within `quickMs` (a heavy page is still loading) gets the best
   *  of the engine's own list at once and, if its tags then show a better icon, a second call: the tab never waits for the page. `current()` says
   *  whether the answer is still wanted (the tab may have moved on). Never throws. */
  async function resolvePageIcon(contents, { announced = [], pageUrl = '', need = needFor(2), usual = false, deliver, current = () => true, quickMs = 300, readLinks = readPageLinks } = {}) {
    try {
      const session = contents.session, reading = readLinks(contents, { timeoutMs: 4000 });
      // the agent (when it runs) is told which icon addresses this tab's page declared, so these fetches are judged as the page's requests; no handle: nothing, counted as before
      try { const own = globalThis[Symbol.for('acira.agent.ownRequests')]; if (own) for (const { url } of candidatesFrom({ announced, pageUrl }).filter((found) => !isInline(found.url)).slice(0, 6)) own.note(url, { tabId: contents.id, origin: pageUrl, ttlMs: 15000 }); } catch { /* agent off */ }
      let timer;
      const early = await Promise.race([reading, new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), quickMs); })]);
      clearTimeout(timer);
      if (early !== undefined) { const found = await resolveIcon(session, { announced, links: early, pageUrl, need, usual }); if (current()) deliver(found); return; }
      const first = await resolveIcon(session, { announced, links: null, pageUrl, need });
      if (!current()) return;
      deliver(first);
      const links = await reading;
      if (!links || !current()) return;
      const better = await resolveIcon(session, { announced, links, pageUrl, need, usual });
      if (current() && better && (!first || better.url !== first.url)) deliver(better);
    } catch { /* the tab keeps the icon it has */ }
  }
  return { fetchIcon, fetchImage, resolveIcon, resolvePageIcon, size: () => cache.size };
}
module.exports = { createTabIcons, MAX_BYTES };
