'use strict';
/** Optional new-tab collections from keyless open sources (Wikimedia Commons).
 *
 *  Privacy rules (docs: J's review): nothing is fetched unless the person chose a collection AND a new tab is being shown; one picture
 *  per new tab (with "a new picture on every new tab": the one after it, asked for when a new tab is opened, so it is there with the next
 *  one; the very first new tab asks for its own and that one, see pick's `ahead`); the main process fetches (never the page) with no cookies, no Referer, a fixed generic User-Agent, https only and
 *  redirects only to allow-listed hosts; every picture is verified (magic bytes, size, dimensions) and cached on this computer, then
 *  served with no network call; the list of pictures is one cached JSON per collection, refreshed at most once a day. Captions and
 *  credits come from that cached list. Private and Tor windows never reach this module. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { artworkImageInfo, MAX_INPUT_BYTES } = require('./artwork-image.cjs');
const LISTS = require('./artwork-remote-lists.cjs');

const HOSTS = new Set(['commons.wikimedia.org', 'upload.wikimedia.org', 'api.artic.edu', 'www.artic.edu', 'collectionapi.metmuseum.org', 'images.metmuseum.org']);
const DAY = 24 * 60 * 60 * 1000;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
/** Pictures are asked for at 3840 px (the largest Commons thumbnail step; a smaller original is returned as it is) and only pictures whose original is at least 2560 × 1440 are listed, so
 *  a large window never shows an enlarged picture. */
const WIDTH = 3840, MIN_WIDTH = 2560, MIN_HEIGHT = 1440;
const URL_CHARS = 3000;
const FILE = /^[a-f0-9]{24}\.(jpg|png)$/;
/** How long after a new tab was given its picture the one for the next new tab is asked for: after the page's own fade. */
const AHEAD_DELAY_MS = 600;
/** How many tabs' pictures are remembered per collection (a tab keeps the picture it was given). */
const MAX_GIVEN = 400;
const strip = (html) => String(html || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim().slice(0, 160);
const hash = (text, n = 24) => crypto.createHash('sha256').update(text).digest('hex').slice(0, n);

/** A hand-checked list of Wikimedia Commons pictures (desktop/artwork-remote-lists.cjs): keyless, open licenses only (public domain, CC0, CC BY,
 *  CC BY-SA), JPEG, at least 2560 px wide. Each refresh asks Commons about the listed files in a few short requests and keeps only those that still
 *  have an open licence and the size. The picture is the upload.wikimedia.org thumbnail without the tracking-style query string the API adds. */
function wikimedia(label, files) {
  return {
    label, host: 'commons.wikimedia.org',
    listUrls: () => {
      const query = (names) => `https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url%7Cextmetadata%7Cmime%7Csize&iiurlwidth=${WIDTH}&titles=${names.map((name) => encodeURIComponent('File:' + name)).join('%7C')}`;
      const urls = [];
      let batch = [];
      for (const name of files) {
        if (batch.length && (batch.length >= 50 || query([...batch, name]).length > URL_CHARS)) { urls.push(query(batch)); batch = []; }
        batch.push(name);
      }
      if (batch.length) urls.push(query(batch));
      return urls;
    },
    parse(json) {
      return Object.values(json?.query?.pages || {}).map((page) => {
        const info = page.imageinfo?.[0], meta = info?.extmetadata || {}, license = strip(meta.LicenseShortName?.value);
        if (!info?.thumburl || info.mime !== 'image/jpeg' || !(info.width >= MIN_WIDTH && info.height >= MIN_HEIGHT) || !/public domain|cc0|cc by(?!-nc)/i.test(license)) return null;
        let imageUrl;
        try { const u = new URL(info.thumburl); if (u.hostname === 'thumb.wikimedia.org') u.hostname = 'upload.wikimedia.org'; u.search = ''; imageUrl = u.href; } catch { return null; }
        return { title: strip(meta.ObjectName?.value) || strip(page.title).replace(/^File:/, ''), artist: strip(meta.Artist?.value), date: strip(meta.DateTimeOriginal?.value).replace(/^(\d{4})-.*$/, '$1').slice(0, 40), license, credit: 'Wikimedia Commons', source: info.descriptionurl, imageUrl };
      });
    },
  };
}

/** Each collection says where its list comes from and how one answer becomes `{ title, artist, date, license, credit, source, imageUrl }`. */
const COLLECTIONS = {
  landscapes: wikimedia('Wikimedia Commons: landscapes', LISTS.landscapes),
  nature: wikimedia('Wikimedia Commons: nature', LISTS.nature),
  space: wikimedia('Wikimedia Commons: space', LISTS.space),
  architecture: wikimedia('Wikimedia Commons: architecture', LISTS.architecture),
};

const allowed = (url) => { try { const u = new URL(url); return u.protocol === 'https:' && HOSTS.has(u.hostname) && !u.username && !u.password; } catch { return false; } };

/** `request(url)` must return `{ status, headers, bytes }` for ONE hop and never follow redirects itself (the app gives it an isolated,
 *  cookieless session); this module follows at most three redirects, each to an allow-listed host. */
function createRemoteArtwork({ root, request, prepare, thumbnail, now = () => Date.now(), later = (task, ms) => { const timer = setTimeout(task, ms); timer.unref?.(); return () => clearTimeout(timer); } }) {
  const directory = path.resolve(root, 'artwork-remote');
  const inflight = new Map();
  /** The picture being made ready for the next new tab, per collection: { done, now() }. */
  const coming = new Map();
  const idOf = (collection, item) => `${collection}:${hash(item.imageUrl, 12)}`;

  // 14.8: what each tab was given when it took a prepared picture (its seed alone would name another one), and the picture waiting for the next new tab.
  const ledgerFile = () => path.join(directory, 'artwork-given.json');
  let ledger = null;
  function book() {
    if (ledger) return ledger;
    try { const saved = JSON.parse(fs.readFileSync(ledgerFile(), 'utf8')); if (saved && typeof saved.given === 'object' && typeof saved.next === 'object') ledger = saved; } catch { /* none yet */ }
    return ledger ||= { given: {}, next: {} };
  }
  function save() { try { fs.writeFileSync(ledgerFile() + '.tmp', JSON.stringify(book())); fs.renameSync(ledgerFile() + '.tmp', ledgerFile()); } catch { /* a picture may change after a restart; nothing else is lost */ } }
  const givenTo = (collection) => (Object.hasOwn(book().given, collection) ? book().given[collection] : (book().given[collection] = []));
  const given = (collection, seed) => givenTo(collection).find((entry) => entry[0] === hash(String(seed), 16))?.[1];
  function give(collection, seed, id) {
    const entries = givenTo(collection), key = hash(String(seed), 16);
    const at = entries.findIndex((entry) => entry[0] === key);
    if (at >= 0) entries.splice(at, 1);
    entries.push([key, id]);
    entries.splice(0, Math.max(0, entries.length - MAX_GIVEN));
    save();
  }

  async function get(url, limit) {
    let target = url;
    for (let hop = 0; hop < 4; hop++) {
      if (!allowed(target)) throw Error('Refused: this address is not an allowed picture source.');
      await prepare?.();
      const reply = await request(target);
      if ([301, 302, 303, 307, 308].includes(reply.status)) { target = new URL(reply.headers?.location || '', target).href; continue; }
      if (reply.status !== 200) throw Error('The picture source did not answer.');
      if (reply.bytes.length > limit) throw Error('The picture is too large.');
      return reply.bytes;
    }
    throw Error('Too many redirects.');
  }
  const ensureDir = () => fs.mkdirSync(directory, { recursive: true });

  async function list(collection) {
    const spec = COLLECTIONS[collection];
    if (!spec) throw Error('Unknown collection.');
    ensureDir();
    const file = path.join(directory, collection + '.json');
    let cached = null;
    try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    if (cached && Array.isArray(cached.items) && cached.items.length && now() - cached.fetchedAt < DAY) return cached.items;
    try {
      const items = [];
      for (const url of spec.listUrls()) items.push(...spec.parse(JSON.parse((await get(url, 2 * 1024 * 1024)).toString('utf8'))));
      const usable = items.filter((item) => item && item.title && allowed(item.imageUrl));
      if (usable.length) { fs.writeFileSync(file + '.tmp', JSON.stringify({ fetchedAt: now(), items: usable })); fs.renameSync(file + '.tmp', file); return usable; }
    } catch (error) { if (!cached?.items?.length) throw error; }
    return cached.items;
  }

  function trim() {
    const files = fs.readdirSync(directory).filter((name) => FILE.test(name)).map((name) => ({ name, ...fs.statSync(path.join(directory, name)) })).sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files) { if (total <= MAX_CACHE_BYTES) break; fs.unlinkSync(path.join(directory, file.name)); total -= file.size; }
  }

  /** The file name of a picture that is already on this computer, or null. It never touches the network or the file's recency. */
  const cachedName = (item) => { const base = hash(item.imageUrl); return ['jpg', 'png'].map((ext) => `${base}.${ext}`).find((name) => fs.existsSync(path.join(directory, name))) || null; };
  /** What a caller needs to show one picture. The id is stable for the picture (collection + a hash of its address), so it can be remembered. */
  const describe = (collection, item, name) => ({ id: `${collection}:${hash(item.imageUrl, 12)}`, src: `acira-browser-ui://ui/artwork-remote/${name}`, name: item.title, artist: item.artist, date: item.date, license: item.license, credit: item.credit, source: item.source, collection });

  async function image(item) {
    const base = hash(item.imageUrl);
    const have = cachedName(item);
    if (have) { fs.utimesSync(path.join(directory, have), new Date(), new Date()); return have; }
    const bytes = await get(item.imageUrl, MAX_INPUT_BYTES), info = artworkImageInfo(bytes);
    const name = `${base}.${info.mime === 'image/png' ? 'png' : 'jpg'}`;
    fs.writeFileSync(path.join(directory, name), bytes);
    trim();
    // The picker's tile is a small copy made before the picture is handed on, so its first frame never decodes the full-size file.
    try { thumbnail?.(name); } catch { /* the tile falls back to the full picture */ }
    return name;
  }

  /** Makes the picture for the next new tab ready, shortly after `shown` was given: on disk, checked, its picker tile made. Nothing of it is decoded or held. A failure is
   *  silent: the next new tab then asks for its own, as every new tab did before. */
  function makeReady(collection, shown) {
    if (Object.hasOwn(book().next, collection) || coming.has(collection)) return;
    let start, cancel;
    const done = new Promise((resolve) => {
      let started = false;
      start = () => {
        if (started) return;
        started = true;
        cancel?.();
        (async () => {
          const listed = await list(collection);
          const recent = new Set([idOf(collection, shown), ...givenTo(collection).slice(-5).map((entry) => entry[1])]);
          const fresh = listed.filter((item) => !recent.has(idOf(collection, item)));
          const items = fresh.length ? fresh : listed;
          let at = parseInt(hash(idOf(collection, shown) + '|' + now() + '|next', 8), 16) % items.length;
          for (let tries = 0; tries < Math.min(3, items.length); tries++, at = (at + 1) % items.length) {
            const item = items[at], wasKept = !!cachedName(item);
            try { await image(item); } catch { continue; }
            book().next[collection] = { id: idOf(collection, item), unseen: !wasKept };
            save();
            return;
          }
        })().catch(() => {}).finally(() => { coming.delete(collection); resolve(); });
      };
      cancel = later(start, AHEAD_DELAY_MS);
    });
    coming.set(collection, { done, now: () => start() });
  }

  /** One picture, stable for this seed and exclusion while the list is unchanged. Manual choices exclude the previous image.
   *  `ahead` (14.8): the request comes from a tab opened just now with "a new picture on every new tab". Such a tab takes the picture made ready for it, so it is there
   *  with the tab, and the one after it is then made ready. A tab asked for again gets the picture it was given and causes no request. */
  async function pick(collection, seed, excludeId, { ahead = false } = {}) {
    ensureDir();
    const key = collection + '|' + seed + '|' + (excludeId || '');
    if (inflight.has(key)) return inflight.get(key);
    const job = (async () => {
      const listed = await list(collection);
      const named = (id) => listed.find((item) => idOf(collection, item) === id);
      if (!excludeId) {
        const kept = named(given(collection, seed));
        if (kept) try { return describe(collection, kept, await image(kept)); } catch { /* it can no longer be had: choose as for a new tab */ }
      }
      const opening = ahead && !excludeId && given(collection, seed) === undefined;
      const finish = (item, name) => {
        if (opening) { give(collection, seed, idOf(collection, item)); makeReady(collection, item); }
        return describe(collection, item, name);
      };
      if (opening) {
        // one on its way is not asked for twice: it is waited for, started at once
        const way = !Object.hasOwn(book().next, collection) && coming.get(collection);
        if (way) { way.now(); await way.done; }
        const waiting = book().next[collection];
        if (waiting) {
          delete book().next[collection];
          save();
          const item = named(waiting.id);
          if (item) try { return finish(item, await image(item)); } catch { /* as for any new tab, below */ }
        }
      }
      const alternatives = excludeId ? listed.filter(item => idOf(collection, item) !== excludeId) : listed;
      const items = alternatives.length ? alternatives : listed;
      let at = parseInt(hash(String(seed), 8), 16) % items.length, lastError;
      for (let tries = 0; tries < Math.min(3, items.length); tries++, at = (at + 1) % items.length) {
        const item = items[at];
        let name;
        try { name = await image(item); } catch (error) { lastError = error; continue; }
        return finish(item, name);
      }
      throw lastError || Error('No picture is available.');
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job;
  }

  /** The pictures already kept on this computer (the ones a new tab has shown), newest first, optionally only `ids`. It never touches the
   *  network: each collection's cached list is read however old it is, and only entries whose picture file is still in the cache are
   *  returned. This is what "my picks" is made of, so a pick is something the person has seen, and showing one costs no request. */
  function kept(ids) {
    const wanted = Array.isArray(ids) ? new Set(ids) : null;
    const found = [], listed = new Set();
    for (const collection of Object.keys(COLLECTIONS)) {
      let items;
      try { items = JSON.parse(fs.readFileSync(path.join(directory, collection + '.json'), 'utf8')).items; } catch { continue; }
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item || typeof item.title !== 'string' || typeof item.imageUrl !== 'string' || !allowed(item.imageUrl)) continue;
        const id = `${collection}:${hash(item.imageUrl, 12)}`;
        if ((wanted && !wanted.has(id)) || listed.has(id)) continue;
        // the one waiting for the next new tab has not been shown yet: it is not among "the pictures a new tab has shown"
        const waiting = book().next[collection];
        if (waiting?.unseen && waiting.id === id) continue;
        listed.add(id);
        const name = cachedName(item);
        if (!name) continue;
        let at = 0;
        try { at = fs.statSync(path.join(directory, name)).mtimeMs; } catch { continue; }
        found.push({ at, picture: describe(collection, item, name) });
      }
    }
    return found.sort((a, b) => b.at - a.at).map((entry) => entry.picture);
  }

  /** The bytes of a cached picture for `acira-browser-ui://ui/artwork-remote/<file>`, or null. Never touches the network. */
  function response(url) {
    const name = decodeURIComponent(url.pathname.split('/').pop() || '');
    if (url.hostname !== 'ui' || !FILE.test(name) || url.search || url.hash) return null;
    const target = path.join(directory, name);
    try { const stat = fs.lstatSync(target); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_INPUT_BYTES) return null; return { bytes: fs.readFileSync(target), mime: name.endsWith('.png') ? 'image/png' : 'image/jpeg' }; } catch { return null; }
  }
  return { list, pick, kept, response, collections: () => Object.entries(COLLECTIONS).map(([id, spec]) => ({ id, label: spec.label, host: spec.host })) };
}

/** The real transport: Electron's net on an isolated in-memory session. No cookies, no Referer, one generic User-Agent, no redirects. */
function electronRequest(session, userAgent = 'Acira') {
  return async (url) => {
    const response = await session.fetch(url, { credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer', headers: { 'User-Agent': userAgent, Accept: 'application/json,image/*' }, signal: AbortSignal.timeout(15000) });
    const headers = {};
    response.headers.forEach((value, name) => { headers[name.toLowerCase()] = value; });
    return { status: response.status, headers, bytes: Buffer.from(await response.arrayBuffer()) };
  };
}

/** The picture fetches must leave by the same route as the profile's own pages. `status()` is the profile's proxy status
 *  ({ choice, applied, error }); `toNative(choice)` is Electron's proxy config for it. The picture session follows the choice and closes
 *  its old connections when it changes. If the route is unconfirmed, or is Tor, nothing is fetched (the built-in paintings stay). */
function followProfileProxy({ session, status, toNative }) {
  let last = null;
  return async () => {
    const state = status();
    if (!state || state.error || state.applied === false || state.busy) throw Error('This profile’s connection is not confirmed, so no picture is fetched.');
    const mode = state.choice?.mode;
    if (mode !== 'system' && mode !== 'direct' && mode !== 'fixed_servers') throw Error('This connection type uses the built-in paintings only.');
    const key = JSON.stringify(state.choice);
    if (key === last) return;
    await session.setProxy(toNative(state.choice));
    await session.closeAllConnections();
    last = key;
  };
}

module.exports = { createRemoteArtwork, electronRequest, followProfileProxy, HOSTS, COLLECTIONS };
