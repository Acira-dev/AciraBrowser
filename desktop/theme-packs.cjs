'use strict';
// Beta 14.9: themes are downloaded, not built in. The installer carries what the Themes shop needs to show itself (each theme's values, its card and details
// pictures, textures, lettering); a theme's full-size New Tab pictures (part "base") come down when it is got, and its live loop (part "live") when Live is
// switched on. Each part is a few files under <userData>/theme-packs/<theme>/<version>/<file>.
//
//   INDEX      One format for the built-in index (desktop/theme-packs.json) and the remote one (index.json at the top of the same bucket), both written by
//              scripts/theme-packs-build.mjs; checkIndex below is its whole definition:
//                { format: 1, serial: <YYYYMMDDHHMM>, about?: <plain text>, themes: { <name>: { base?: Part, live?: Part & { loops: { night?: Loop, day?: Loop } } } } }
//                Part = { version: <12 hex>, files: [{ file, bytes, sha256 }] }   (a version is a folder of its own: files never change in place)
//                Loop = { rect, type, width, height, fps, overlay?: { file, rect, type, width, height, fps, blend: "plus-lighter" }, plate?: { file, width, height } }
//                       its own video (the first five) may be left out when it has an overlay: one additive layer over a plate (Rain Neon); a plate needs an overlay
//              A live part lists exactly the files its loops name: <loop>.mp4, its overlay <loop>-<word>.mp4, its dry plate <loop>-<word>.jpg.
//              A later format that this build could not read goes to a NEW file name (index-2.json): this build keeps reading index.json.
//   REMOTE     After start (10 s, never blocking) at most once every 6 h, and when Themes opens (at most once in 5 min), the remote index is fetched with the
//              same plain GET as the packs. It is used only when it passes checkIndex whole and its serial is newer than the index in use (the built-in one, or
//              the last good copy kept on disk, <root>/index.json): an older or equal one never rolls anything back. It replaces the index in use whole: a part
//              it no longer names is withdrawn (hidden at once, its files deleted at the next start); a part with a new version is downloaded again. The
//              built-in index is the floor: offline, or with the bucket down, the kept copy or the built-in one is used.
//   TRUST      What is trusted is the bucket's address, built in (HTTPS, a fixed origin; no redirect is followed), and the index's own strict schema. An index can
//              only name pictures (image/jpeg) and video (video/mp4) of the themes this build already knows (a theme it does not know is skipped: it is for a
//              later build), each with its size and SHA-256, under the per-file and per-theme caps below; every file is checked against both before it is used,
//              and again the first time it is served in a run. No code, HTML, CSS, font or address is ever taken from an index: names are plain [a-z0-9-] text,
//              numbers are checked against ranges, the blend is one fixed word. Anything unknown or malformed rejects the whole index. What the remote index
//              adds to the built-in one is therefore only this: whoever can write the bucket can choose which of these media files a theme shows (docs/launch).
//   TRANSPORT  `request(url, { start })` (main.cjs: Electron's net on an isolated in-memory session that follows the profile's proxy): a plain GET, no cookie,
//              no referrer, one fixed User-Agent and Accept-Language, no redirect, no query string. Nothing in the address but the theme, the version, the file.
//   RESUME     A file comes down into <file>.part; a stopped download (network, quit) keeps its part and the next try asks for the rest (Range). A server that
//              answers the whole file instead starts the part again. A file that fails its check is deleted, part and all.
//   RETRY      A download that fails for the line's sake (network, the route, a 5xx, 408 or 429) tries again by itself after 15 s, 30 s, 1, 2, then every 5 min,
//              going on where it stopped; one the bucket refuses or that fails its check waits for a press (asking again would give the same answer).
//   ONE AT A TIME  One file at a time for the whole app. Progress is said to the interface at most every 200 ms (`theme-pack` events).
//   WHAT MATTERS NOW  Which one: the theme being worn (`worn`), then the one open in the shop (open()), then the others; a theme's pictures before its loops; then
//              as they were asked for. It is asked again after every piece that arrives, so a theme just put on never waits behind another theme's loop: that
//              download pauses where it is (every byte that came is kept) and goes on from there when its turn comes.
//   LOOP BY LOOP   A live part's two loops are of use one by one: the loop of the look in use comes first (`prefer`), and each plays as soon as its own files
//              are here (a state's `loops`); the pictures (base) are used once both are here.
//   CARRIED OVER   A newer index changes a part's version even when only one of its files changed. The files it still names, of the same size (and, while the
//              app runs, the same SHA-256), move into the new version's folder: a loop that did not change is not downloaded again and does not stop. At a
//              start the same is done before the old folders go; each file's hash is still checked the first time it is served.
//   DELETE     Frees the space: a part or a whole theme. Old versions (a pack the index no longer names) are removed at start.
//   SERVE      file(theme, file) is a path only for a file that is whole and matches the index (a picture: once its whole part is here); its hash is checked again the first time it is
//              served in a run (a file changed on disk since is deleted).
// Keep this file ASCII only (main's script text stays one byte per character).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { parseRange } = require('./workspace-video.cjs');

const NAME = /^[a-z][a-z0-9-]{0,39}$/, FILE = /^[a-z0-9][a-z0-9-]{0,40}\.(jpg|mp4)$/, VERSION = /^[0-9a-f]{12}$/, HASH = /^[0-9a-f]{64}$/;
const PARTS = Object.freeze(['base', 'live']);
const MIME = Object.freeze({ '.jpg': 'image/jpeg', '.mp4': 'video/mp4' });
const FORMAT = 1, LOOPS = Object.freeze(['night', 'day']), BLENDS = Object.freeze(['plus-lighter']), BASE_FILES = Object.freeze(['image.jpg', 'image-day.jpg']);
const H264 = /^video\/mp4; codecs="avc1\.[0-9a-f]{6}"$/;
const LIMITS = Object.freeze({ indexBytes: 512 * 1024, fileBytes: 64 * 1024 * 1024, themeBytes: 160 * 1024 * 1024, themes: 64, files: 8, about: 400 });
const MAX_FILE_BYTES = LIMITS.fileBytes, PROGRESS_MS = 200;
/** The kept copy of the last good remote index, and when the remote one was last asked for (both beside the theme folders; never theme names). */
const INDEX_FILE = 'index.json', INDEX_STAMP = 'index-fetched';
const REFRESH_MS = 6 * 60 * 60 * 1000;
/** A download that failed for the line's sake tries again by itself (RETRY above). */
const RETRY_AFTER_MS = Object.freeze([15, 30, 60, 120, 300].map(s => s * 1000)), RETRY = /^(network|route|http-(408|429|5\d\d))$/;
/** The files one loop of a live part needs. Pure. */
const filesOfLoop = (which, l) => [...(l.type ? [`${which}.mp4`] : []), ...(l.overlay ? [l.overlay.file] : []), ...(l.plate ? [l.plate.file] : [])];

const reject = why => { throw new Error('theme packs index: ' + why); };
const plainObject = v => Object.prototype.toString.call(v) === '[object Object]';
const only = (v, keys, where) => { if (!plainObject(v)) reject(where + ': not an object'); for (const k of Object.keys(v)) if (!keys.includes(k)) reject(where + ': unknown key ' + JSON.stringify(k).slice(0, 40)); return v; };
const int = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
function checkRect(r, where) {
  if (!Array.isArray(r) || r.length !== 4 || !r.every(n => num(n, 0, 1)) || !(r[0] < r[2] && r[1] < r[3])) reject(where + ': rect');
  return [r[0], r[1], r[2], r[3]];
}
function checkVideo(v, where) {
  if (typeof v.type !== 'string' || !H264.test(v.type)) reject(where + ': type');
  if (!int(v.width, 16, 7680) || !int(v.height, 360, 4320)) reject(where + ': size');
  if (!num(v.fps, 1, 60)) reject(where + ': fps');
  return { rect: checkRect(v.rect, where), type: v.type, width: v.width, height: v.height, fps: v.fps };
}
function checkFiles(files, where) {
  if (!Array.isArray(files) || !files.length || files.length > LIMITS.files) reject(where + ': files');
  const seen = new Set();
  return files.map(f => {
    only(f, ['file', 'bytes', 'sha256'], where);
    if (typeof f.file !== 'string' || !FILE.test(f.file) || seen.has(f.file) || !int(f.bytes, 1, LIMITS.fileBytes) || typeof f.sha256 !== 'string' || !HASH.test(f.sha256)) reject(where + ': file');
    seen.add(f.file); return { file: f.file, bytes: f.bytes, sha256: f.sha256 };
  });
}
/** A loop: the video in its rect, its overlay (added over it and the picture) and its dry plate (the picture without what the overlay adds). Pure. */
function checkLoop(which, l, where) {
  only(l, ['rect', 'type', 'width', 'height', 'fps', 'overlay', 'plate'], where);
  // its own video, or none at all (then it is its overlay alone, over the plate or the still): never half of one
  const own = ['rect', 'type', 'width', 'height', 'fps'].some(k => l[k] !== undefined);
  if (!own && l.overlay === undefined) reject(where + ': a loop needs its own video or an overlay');
  if (l.plate !== undefined && l.overlay === undefined) reject(where + ': a plate needs an overlay');
  const out = own ? checkVideo(l, where) : {}, named = own ? [`${which}.mp4`] : [];
  if (l.overlay !== undefined) {
    const o = only(l.overlay, ['file', 'rect', 'type', 'width', 'height', 'fps', 'blend'], where + ' overlay');
    if (typeof o.file !== 'string' || !new RegExp(`^${which}-[a-z0-9]{1,20}\\.mp4$`).test(o.file)) reject(where + ': overlay file');
    if (!BLENDS.includes(o.blend)) reject(where + ': blend');
    out.overlay = { file: o.file, ...checkVideo(o, where + ' overlay'), blend: o.blend }; named.push(o.file);
  }
  if (l.plate !== undefined) {
    const p = only(l.plate, ['file', 'width', 'height'], where + ' plate');
    if (typeof p.file !== 'string' || !new RegExp(`^${which}-[a-z0-9]{1,20}\\.jpg$`).test(p.file)) reject(where + ': plate file');
    if (!int(p.width, 16, 8192) || !int(p.height, 16, 8192)) reject(where + ': plate size');
    out.plate = { file: p.file, width: p.width, height: p.height }; named.push(p.file);
  }
  return { loop: out, named };
}
/**
 * An index (the built-in one or a downloaded one), checked whole: throws on anything unknown or malformed (INDEX above). `known`: the themes this build knows;
 * a valid entry for any other theme is skipped (it is for a later build), never used. Returns { format, serial, themes, skipped }. Pure.
 */
function checkIndex(index, { known } = {}) {
  only(index, ['format', 'serial', 'about', 'themes'], 'index');
  if (index.format !== FORMAT) reject('format');
  if (!int(index.serial, 1, 999999999999)) reject('serial');
  if (index.about !== undefined && (typeof index.about !== 'string' || index.about.length > LIMITS.about || /[\u0000-\u001f<>]/.test(index.about))) reject('about');
  only(index.themes, Object.keys(index.themes || {}), 'themes');
  const names = Object.keys(index.themes); if (names.length > LIMITS.themes) reject('too many themes');
  const themes = {}, skipped = [];
  for (const name of names) {
    if (!NAME.test(name)) reject('theme name');
    const parts = only(index.themes[name], PARTS, name), t = {};
    if (parts.base !== undefined) {
      const b = only(parts.base, ['version', 'files'], name + '/base');
      if (typeof b.version !== 'string' || !VERSION.test(b.version)) reject(name + '/base: version');
      const files = checkFiles(b.files, name + '/base');
      if (!files.some(f => f.file === 'image.jpg') || files.some(f => !BASE_FILES.includes(f.file))) reject(name + '/base: only image.jpg and image-day.jpg');
      t.base = { version: b.version, files };
    }
    if (parts.live !== undefined) {
      const l = only(parts.live, ['version', 'files', 'loops'], name + '/live');
      if (typeof l.version !== 'string' || !VERSION.test(l.version)) reject(name + '/live: version');
      const files = checkFiles(l.files, name + '/live'), loops = {}, named = [];
      only(l.loops, LOOPS, name + '/live loops');
      for (const which of LOOPS) if (l.loops[which] !== undefined) { const c = checkLoop(which, l.loops[which], `${name}/${which}`); loops[which] = c.loop; named.push(...c.named); }
      if (!named.length) reject(name + '/live: no loop');
      if (named.length !== files.length || !named.every(f => files.some(x => x.file === f))) reject(name + '/live: its files must be exactly the ones its loops name');
      t.live = { version: l.version, files, loops };
    }
    if (Object.values(t).reduce((a, s) => a + s.files.reduce((b, f) => b + f.bytes, 0), 0) > LIMITS.themeBytes) reject(name + ': over the per-theme cap');
    if (known && !known.has(name)) { skipped.push(name); continue; }
    themes[name] = t;
  }
  return { format: FORMAT, serial: index.serial, themes, skipped };
}

function createThemePacks({ root, index, baseUrl, request, emit = () => {}, now = Date.now, prefer = () => 'night', worn = () => '', later = (run, ms) => { const t = setTimeout(run, ms); t.unref?.(); return t; } }) {
  const builtIn = checkIndex(index), known = new Set(Object.keys(builtIn.themes));
  let current = { ...builtIn, source: 'built-in' };
  // the last good remote index, when it is newer than the built-in one (a newer build's own index wins over an older kept copy)
  try { const kept = checkIndex(JSON.parse(fs.readFileSync(path.join(root, INDEX_FILE), 'utf8')), { known }); if (kept.serial > current.serial) current = { ...kept, source: 'kept' }; } catch { /* none, or not usable: the built-in one stands */ }
  let themes = current.themes;
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const jobs = new Map();           // "<theme>:<part>" -> { state: 'downloading' (under way, waiting or paused) | 'failed', received, total, error }
  const checked = new Set();        // files whose hash was checked in this run
  let running = null, opened = '', asked = 0;   // the download under way, the theme open in the shop, how many were asked for
  const unfinished = new Map();     // a paused file's part -> { size, hash }: what came so far is not read again when it goes on
  const spec = (name, part) => (Object.hasOwn(themes, name) && Object.hasOwn(themes[name], part) ? themes[name][part] : null);
  const dirOf = (name, s) => path.join(root, name, s.version);
  const plain = file => { try { const st = fs.lstatSync(file); return st.isFile() && !st.isSymbolicLink() ? st : null; } catch { return null; } };
  const hashOf = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const here = (name, s, f) => plain(path.join(dirOf(name, s), f.file))?.size === f.bytes;
  const ready = (name, part) => { const s = spec(name, part); return !!s && s.files.every(f => here(name, s, f)); };
  /** The loops of a theme whose own files are all here, whatever else its part still waits for. */
  const loopsHere = name => { const s = spec(name, 'live'); return s ? LOOPS.filter(w => s.loops[w] && filesOfLoop(w, s.loops[w]).every(n => here(name, s, s.files.find(f => f.file === n)))) : []; };
  const say = (name, part) => { try { emit({ type: 'theme-pack', name, part, ...state(name, part) }); } catch { /* the interface may be gone */ } };
  function state(name, part) {
    const s = spec(name, part); if (!s) return { state: 'none', received: 0, total: 0 };
    const total = s.files.reduce((a, f) => a + f.bytes, 0), job = jobs.get(name + ':' + part);
    const some = () => { const loops = part === 'live' ? loopsHere(name) : []; return loops.length ? { loops } : {}; };
    // received: what is on the disk of it, whole files and the start of one, under way or not (so what is still to come is always total - received)
    if (job) return { state: job.state, received: job.state === 'failed' ? cameOf(name, s) : job.received, total, ...(job.error ? { error: job.error } : {}), ...some() };
    return ready(name, part) ? { state: 'ready', received: total, total } : { state: 'missing', received: cameOf(name, s), total, ...some() };
  }
  function status() {
    const out = {};
    for (const name of Object.keys(themes)) { out[name] = {}; for (const part of Object.keys(themes[name])) out[name][part] = state(name, part); }
    return out;
  }

  /** One file: into <file>.part (resumed when there is one), checked, then renamed. Throws an Error whose `code` is network | http-<n> | integrity | route, or
   *  cancelled (deleted, or changed by a newer index, while it came) or paused (another one matters more now): `stop()` says which after each piece, which is kept
   *  first, so a paused file is asked for from exactly there. */
  async function fetchFile(name, s, f, onBytes, stop = () => '') {
    const dir = dirOf(name, s), final = path.join(dir, f.file), part = final + '.part';
    fs.mkdirSync(dir, { recursive: true });
    if (plain(final)?.size === f.bytes) { onBytes(f.bytes); return; }
    let have = plain(part)?.size || 0;
    if (have >= f.bytes) { fs.rmSync(part, { force: true }); have = 0; }
    const fail = code => Object.assign(new Error(code), { code });
    if (!base) throw fail('route');   // a test profile with no test address: nothing leaves the Mac
    let reply;
    try { reply = await request(`${base}/${name}/${s.version}/${f.file}`, { start: have }); } catch (error) { throw fail(error && error.code === 'route' ? 'route' : 'network'); }
    let hash = crypto.createHash('sha256');
    if (reply.status === 206 && have) {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(reply.headers['content-range'] || ''));
      if (!range || Number(range[1]) !== have || Number(range[3]) !== f.bytes) { try { reply.abort?.(); } catch {} fs.rmSync(part, { force: true }); throw fail('integrity'); }
      const known = unfinished.get(part); if (known?.size === have) hash = known.hash; else hash.update(fs.readFileSync(part));
    } else if (reply.status === 200) { have = 0; fs.writeFileSync(part, ''); }
    else { try { reply.abort?.(); } catch {} throw fail('http-' + reply.status); }
    unfinished.delete(part); onBytes(have);
    const out = fs.openSync(part, 'a'); let size = have;
    const halt = () => { const why = size < f.bytes ? stop() : ''; if (why) { try { reply.abort?.(); } catch {} throw fail(why); } };
    try {
      halt();
      for await (const chunk of reply.body) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > f.bytes) { try { reply.abort?.(); } catch {} throw fail('integrity'); }
        hash.update(bytes); fs.writeSync(out, bytes); onBytes(size); halt();
      }
    } catch (error) {
      fs.closeSync(out);
      if (error && error.code === 'integrity') { fs.rmSync(part, { force: true }); throw error; }
      if (error && error.code === 'cancelled') throw error;
      unfinished.set(part, { size, hash }); if (error && error.code === 'paused') throw error;
      throw fail('network');   // the part stays: the next try asks for the rest
    }
    fs.closeSync(out);
    if (size !== f.bytes) throw fail('network');
    if (stop() === 'cancelled') throw fail('cancelled');
    if (hash.digest('hex') !== f.sha256) { fs.rmSync(part, { force: true }); throw fail('integrity'); }
    fs.renameSync(part, final); checked.add(final);
  }

  /** Brings a part down (one file at a time for the whole app: WHAT MATTERS NOW above). Resolves with the part's state once it is here, failed or deleted; never rejects. */
  function get(name, part) {
    const s = spec(name, part); if (!s) return Promise.resolve(state(name, part));
    const key = name + ':' + part;
    if (ready(name, part)) { jobs.delete(key); return Promise.resolve(state(name, part)); }
    const known = jobs.get(key); if (known && known.state === 'downloading') return known.done;
    const job = { name, part, s, key, asked: asked++, state: 'downloading', received: cameOf(name, s), total: s.files.reduce((a, f) => a + f.bytes, 0), error: null, cancelled: false, resolve: null, done: null };
    job.done = new Promise(resolve => { job.resolve = resolve; });
    jobs.set(key, job); say(name, part); start();
    return job.done;
  }
  const cameOf = (name, s) => s.files.reduce((a, f) => { const at = path.join(dirOf(name, s), f.file); return a + (here(name, s, f) ? f.bytes : Math.min(plain(at + '.part')?.size || 0, f.bytes)); }, 0);
  /** The one that matters most now, of those under way, paused or waiting. */
  function next() {
    const order = [worn(), opened], rank = j => { const at = order.indexOf(j.name); return at < 0 ? order.length : at; };
    return [...jobs.values()].filter(j => j.state === 'downloading').sort((a, b) => rank(a) - rank(b) || PARTS.indexOf(a.part) - PARTS.indexOf(b.part) || a.asked - b.asked)[0] || null;
  }
  function start() {
    if (running) return;   // it looks for itself after each piece
    running = next(); if (running) void download(running).finally(() => { running = null; start(); });
  }
  async function download(job) {
    const { name, part, s } = job, stop = () => (job.cancelled ? 'cancelled' : next() !== job ? 'paused' : '');
    // the loop of the look in use first (LOOP BY LOOP above); one whole loop is said at once, so it plays while the other comes
    const first = part === 'live' ? prefer() : '', files = [...s.files].sort((a, b) => Number(b.file.startsWith(first)) - Number(a.file.startsWith(first)));
    let last = 0;
    try {
      for (const f of files) {
        if (here(name, s, f)) continue;
        if (stop()) throw Object.assign(new Error('stopped'), { code: stop() });
        const others = cameOf(name, s) - Math.min(plain(path.join(dirOf(name, s), f.file + '.part'))?.size || 0, f.bytes);
        await fetchFile(name, s, f, bytes => { job.received = others + bytes; const t = now(); if (t - last >= PROGRESS_MS) { last = t; say(name, part); } }, stop);
        if (part === 'live' && !job.cancelled && f !== files.at(-1)) say(name, part);
      }
      tries = 0;
    } catch (error) {
      if (error && error.code === 'paused' && !job.cancelled) { say(name, part); return; }   // still to come: it goes on when its turn comes
      if (!job.cancelled) { job.state = 'failed'; job.error = (error && error.code) || 'network'; }
    }
    // a cancelled one leaves nothing behind it, and never the job that took its place
    if (job.state !== 'failed' && jobs.get(job.key) === job) jobs.delete(job.key);
    say(name, part); if (job.state === 'failed') retryLater();
    job.resolve(state(name, part));
  }
  /** A download is no longer wanted: the one under way stops at its next piece, one that waits is over now. */
  function drop(job) { job.cancelled = true; jobs.delete(job.key); if (job !== running) setImmediate(() => job.resolve(state(job.name, job.part))); }
  /** The theme open in the shop ('' when none is): its downloads come right after the worn theme's. */
  function open(name) { opened = Object.hasOwn(themes, name) ? name : ''; }
  let tries = 0, waiting = null;
  /** The line failed: what stopped goes on by itself a little later (RETRY above). What was deleted or changed meanwhile has no job any more. */
  function retryLater() {
    if (waiting || ![...jobs.values()].some(j => j.state === 'failed' && RETRY.test(j.error))) return;
    waiting = later(() => {
      waiting = null;
      for (const [key, job] of [...jobs]) if (job.state === 'failed' && RETRY.test(job.error)) { const [name, part] = key.split(':'); void get(name, part); }
    }, RETRY_AFTER_MS[Math.min(tries++, RETRY_AFTER_MS.length - 1)]);
  }

  /** Deletes a part, or the whole theme (part omitted): its files go, and so does a download of it, under way or waiting. */
  function remove(name, part) {
    if (!Object.hasOwn(themes, name)) return status();
    for (const p of part ? [part] : Object.keys(themes[name])) {
      const job = jobs.get(name + ':' + p); if (job) drop(job);
      const s = spec(name, p); if (!s) continue;
      for (const f of s.files) { const file = path.join(dirOf(name, s), f.file); fs.rmSync(file, { force: true }); fs.rmSync(file + '.part', { force: true }); unfinished.delete(file + '.part'); checked.delete(file); }
      say(name, p);
    }
    if (!part) fs.rmSync(path.join(root, name), { recursive: true, force: true });
    else { try { const dir = path.join(root, name); for (const v of fs.readdirSync(dir)) { const d = path.join(dir, v); if (!fs.readdirSync(d).length) fs.rmdirSync(d); } } catch { /* nothing there */ } }
    return status();
  }

  /** The verified local file for a protocol response, or null: a loop's file once it is whole, a picture once its part is; checked once a run against its hash. */
  function file(name, fileName) {
    if (!NAME.test(String(name)) || !FILE.test(String(fileName)) || !Object.hasOwn(themes, name)) return null;
    for (const part of Object.keys(themes[name])) {
      const s = themes[name][part], f = s.files.find(x => x.file === fileName); if (!f || !(part === 'live' ? here(name, s, f) : ready(name, part))) continue;
      const target = path.join(dirOf(name, s), f.file);
      if (!checked.has(target)) { if (hashOf(target) !== f.sha256) { fs.rmSync(target, { force: true }); say(name, part); void get(name, part); return null; } checked.add(target); }
      return { path: target, bytes: f.bytes, mime: MIME[path.extname(f.file)] };
    }
    return null;
  }
  /** As a protocol response: whole, or the asked byte range (a video asks for ranges). */
  function response(name, fileName, rangeHeader) {
    const found = file(name, fileName); if (!found) return null;
    const range = parseRange(rangeHeader, found.bytes), start = range ? range.start : 0, end = range ? range.end : found.bytes - 1;
    const headers = { 'Content-Type': found.mime, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${found.bytes}`;
    return new Response(Readable.toWeb(fs.createReadStream(found.path, { start, end })), { status: range ? 206 : 200, headers });
  }

  /** CARRIED OVER above: a file the index in use names and that is not in its version's folder, but is in another version's of the same theme, moves there.
   *  `was`: the index it replaces while the app runs (then the hash it was known by must be the same, and a part of a download moves too). */
  function carry(was = null) {
    for (const [name, t] of Object.entries(themes)) {
      let versions = []; try { versions = fs.readdirSync(path.join(root, name)).filter(v => VERSION.test(v)); } catch { continue; }
      for (const part of Object.keys(t)) {
        const s = t[part], from = was ? was[name]?.[part] : null; if (was && (!from || from.version === s.version)) continue;
        for (const f of s.files) {
          if (here(name, s, f)) continue;
          if (was && !from.files.some(o => o.file === f.file && o.sha256 === f.sha256)) continue;
          for (const v of was ? [from.version] : versions) {
            if (v === s.version) continue;
            const old = path.join(root, name, v, f.file), next = path.join(dirOf(name, s), f.file);
            try {
              const whole = plain(old)?.size === f.bytes, ending = whole ? '' : '.part'; if (!whole && !(was && plain(old + '.part'))) continue;
              fs.mkdirSync(dirOf(name, s), { recursive: true }); fs.renameSync(old + ending, next + ending); if (whole && checked.delete(old)) checked.add(next); break;
            } catch { /* downloaded again then */ }
          }
        }
      }
    }
  }

  /** At start: versions the index no longer names, and anything that is not a theme of the index, are deleted (a new pack version frees the old one's space). */
  function tidy() {
    carry();
    let names = []; try { names = fs.readdirSync(root); } catch { return; }
    for (const name of names) {
      if (name === INDEX_FILE || name === INDEX_STAMP) continue;
      const dir = path.join(root, name);
      if (!Object.hasOwn(themes, name)) { fs.rmSync(dir, { recursive: true, force: true }); continue; }
      const keep = new Set(Object.values(themes[name]).map(s => s.version));
      try { for (const v of fs.readdirSync(dir)) if (!keep.has(v)) fs.rmSync(path.join(dir, v), { recursive: true, force: true }); } catch { /* not a folder */ }
    }
  }
  tidy();
  /** Whether `file` is one of the theme's pack files (then only the pack may serve it, never the app's own folder). */
  const has = (name, fileName) => Object.hasOwn(themes, name) && Object.values(themes[name]).some(s => s.files.some(f => f.file === fileName));

  /** What the interface draws from the index in use: its serial, where it came from, and each theme's loops with their part's version and each file's own mark
   *  (the start of its hash: a file that did not change keeps its address across versions, so a page that plays it goes on). */
  function catalog() {
    const live = {};
    for (const [name, t] of Object.entries(themes)) if (t.live) live[name] = { version: t.live.version, loops: t.live.loops, marks: Object.fromEntries(t.live.files.map(f => [f.file, f.sha256.slice(0, 12)])) };
    return { serial: current.serial, source: current.source, live };
  }
  /** A newer index replaces the one in use: a download of a part it changes or withdraws stops (its files stay until the next start), the files it still names
   *  move to their new version, and the interface is told. */
  function adopt(next, source) {
    const before = themes; current = { ...next, source }; themes = current.themes;
    for (const job of [...jobs.values()]) if (themes[job.name]?.[job.part]?.version !== before[job.name]?.[job.part]?.version) drop(job);
    carry(before);
    try { emit({ type: 'theme-packs-index', serial: current.serial }); } catch { /* the interface may be gone */ }
  }
  let fetching = null, lastAsked = (() => { try { return fs.statSync(path.join(root, INDEX_STAMP)).mtimeMs; } catch { return 0; } })();
  /**
   * Asks the bucket for its index (REMOTE above) unless it was asked within `maxAgeMs`. Resolves with { outcome } (adopted | same | older | invalid | too-large |
   * http-<n> | network | route | recent | no-address); never rejects. Nothing is sent when the route is Tor or not confirmed (the transport refuses: 'route').
   */
  function refresh({ maxAgeMs = REFRESH_MS } = {}) {
    if (!base) return Promise.resolve({ outcome: 'no-address' });
    if (fetching) return fetching;
    if (now() - lastAsked < maxAgeMs) return Promise.resolve({ outcome: 'recent' });
    fetching = (async () => {
      let reply;
      try { reply = await request(`${base}/${INDEX_FILE}`, {}); } catch (error) { return { outcome: error && error.code === 'route' ? 'route' : 'network' }; }
      lastAsked = now();
      try { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(path.join(root, INDEX_STAMP), new Date(lastAsked).toISOString() + '\n'); } catch { /* the next start asks again */ }
      if (reply.status !== 200) { try { reply.abort?.(); } catch {} return { outcome: 'http-' + reply.status }; }
      const chunks = []; let size = 0;
      try {
        for await (const chunk of reply.body) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += bytes.length;
          if (size > LIMITS.indexBytes) { try { reply.abort?.(); } catch {} return { outcome: 'too-large' }; }
          chunks.push(bytes);
        }
      } catch { return { outcome: 'network' }; }
      const text = Buffer.concat(chunks);
      let next; try { next = checkIndex(JSON.parse(text.toString('utf8')), { known }); } catch { return { outcome: 'invalid' }; }
      if (next.serial <= current.serial) return { outcome: next.serial === current.serial ? 'same' : 'older' };
      try { const kept = path.join(root, INDEX_FILE); fs.writeFileSync(kept + '.part', text); fs.renameSync(kept + '.part', kept); } catch { /* used for this run only */ }
      adopt(next, 'remote');
      return { outcome: 'adopted', serial: next.serial, skipped: next.skipped };
    })().finally(() => { fetching = null; });
    return fetching;
  }
  return { status, state, get, open, remove, file, response, ready, has, catalog, refresh, parts: name => (Object.hasOwn(themes, name) ? Object.keys(themes[name]) : []) };
}

/** The address a test profile may use instead of the built-in one: http only for this machine, nothing else in it but a path. '' when not acceptable. Pure. */
function testBase(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.username || url.password || url.search || url.hash) return '';
    if (url.protocol === 'https:') return url.href.replace(/\/+$/, '');
    if (url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return url.href.replace(/\/+$/, '');
  } catch { /* not an address */ }
  return '';
}

/** The real transport: Electron's net on the isolated in-memory session `session`, after `prepare()` has put that session on the profile's route (it throws when
 *  the route is unconfirmed or Tor: then nothing is fetched). A plain GET: no cookie, no referrer, no cache, no redirect, one fixed User-Agent and
 *  Accept-Language, a Range only when resuming. A download that sends nothing for 30 s is stopped (its part stays). */
function electronPackRequest({ net, session, prepare, stallMs = 30 * 1000 }) {
  return async (url, { start = 0 } = {}) => {
    try { await prepare(); } catch { throw Object.assign(new Error('route'), { code: 'route' }); }
    const req = net.request({ url, method: 'GET', session, credentials: 'omit', useSessionCookies: false, redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
    req.setHeader('User-Agent', 'Acira'); req.setHeader('Accept', '*/*'); req.setHeader('Accept-Language', 'en');
    if (start > 0) req.setHeader('Range', `bytes=${start}-`);
    const res = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { req.abort(); reject(new Error('stalled')); }, stallMs);
      req.on('response', r => { clearTimeout(timer); resolve(r); });
      req.on('error', e => { clearTimeout(timer); reject(e); });
      req.end();
    });
    const headers = {}; for (const [k, v] of Object.entries(res.headers || {})) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
    async function* body() {
      const it = res[Symbol.asyncIterator]();
      for (;;) {
        let timer; const next = await Promise.race([it.next(), new Promise((_, reject) => { timer = setTimeout(() => { req.abort(); reject(new Error('stalled')); }, stallMs); })]);
        clearTimeout(timer); if (next.done) return; yield next.value;
      }
    }
    return { status: res.statusCode, headers, body: body(), abort: () => req.abort() };
  };
}

/** Acira Cloud's public storage (LIVE-STEPS.md): the bucket theme-packs, read-only to everyone. Built in, as the update feeds are. */
const BUILT_IN_BASE = 'https://lzdndhalljkmqabbtruv.supabase.co/storage/v1/object/public/theme-packs';

module.exports = { createThemePacks, electronPackRequest, checkIndex, testBase, BUILT_IN_BASE, PARTS, NAME, FILE, LIMITS, FORMAT, INDEX_FILE };
