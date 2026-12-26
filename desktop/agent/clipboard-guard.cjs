'use strict';
// R101 P3 (V35): a page can overwrite the system clipboard after an agent click (ClickFix, pastejacking, clippers). Three layers, none of them a question:
//   1. the asynchronous clipboard API is switched off for the documents of agent-held tabs (Permissions-Policy: clipboard-write=(), set in quarantine-trial.cjs onHeaders) and its
//      permission is withheld (quarantine-trial.cjs AGENT_WITHHELD);
//   2. what stays reachable is the legacy copy command. A page-side `copy` / `cut` listener in an ISOLATED world (the page's own scripts cannot see or remove it; it only sets a flag
//      in that world) tells this module that the page copied during the agent's burst of input. It is installed when the tab is watched and again for every document (dom-ready),
//      and re-installed at every input (idempotent), so the first click of a run is covered;
//   3. then the clipboard the person had before the burst is put back and one line is recorded in the run's Activity. The text copied by the page is never read into a log.
// The person's own copies in other programs are never touched: nothing is restored unless the page's copy event fired.
//
// Electron 44+ main-process clipboard (the one in this app, 45): ONLY the asynchronous, W3C-style API: read() -> ClipboardItem[], readText(), write(ClipboardItem[]), writeText(), clear().
// There is no readHTML / readRTF / readImage / write({text}). The first version of this module used those (and read Promises as if they were strings), so nothing was ever put back
// in the real app. Everything is now awaited; a plain synchronous clipboard (an older Electron, a test stand-in with readText/writeText only) still works through the text path.
const WORLD = 'acira-clipboard-guard', WORLD_ID = 1999; // Electron numbers isolated worlds (0 = the page, 999 = contextIsolation)
const LISTENER = `(()=>{try{if(globalThis.__acira_clip_v1)return;globalThis.__acira_clip_v1=true;globalThis.__acira_copied=0;const f=()=>{globalThis.__acira_copied=Date.now();};addEventListener('copy',f,true);addEventListener('cut',f,true);}catch{}})()`;
const TAKE = `(()=>{try{const v=Number(globalThis.__acira_copied)||0;globalThis.__acira_copied=0;return v;}catch{return 0;}})()`;
const QUIET_MS = 900, LATE_MS = 5600;
const MAX_BYTES = 24 * 1024 * 1024; // what is kept in memory of the person's clipboard for one burst (a big picture beyond this is not rebuilt: the caller says so)
const MIME = /^[a-z]+\/[a-z0-9.+-]+$/i; // 'electron application/bookmark' and other special formats cannot be rebuilt from a Blob

// The ONE special format Electron documents as readable AND writable (electron.d.ts ClipboardItem): a link on the clipboard (copied from the address bar, a link menu ...). getType gives a plain
// {title, url} object, not a Blob, and the constructor takes the same object back, so it is kept as that object and put back as itself. Any other 'electron ...' format (a raw operating-system
// format) has no documented way back: a clipboard holding one is still refused.
const BOOKMARK = 'electron application/bookmark';
const electronClipboardItem = () => { try { const found = require('electron').ClipboardItem; return typeof found === 'function' ? found : null; } catch { return null; } };

/** What the clipboard holds now, as Blobs per type (kept for the restore): {items: [{type: Blob}], text, complete}. `complete` is false when a format could not be kept. */
async function snapshot(clip) {
  const out = { items: [], text: '', complete: true, skipped: [] }; // skipped: the NAMES of formats that cannot be rebuilt (never their content)
  if (typeof clip.read === 'function') {
    try {
      let bytes = 0;
      for (const item of (await clip.read()) || []) {
        const entry = {};
        for (const type of Array.from(item.types || [])) {
          if (type === BOOKMARK) {
            const bm = await item.getType(type);
            if (bm && typeof bm === 'object' && typeof bm.url === 'string') entry[type] = { title: String(bm.title == null ? '' : bm.title), url: bm.url };
            else { out.complete = false; out.skipped.push(type); }
            continue;
          }
          if (!MIME.test(type)) { out.complete = false; out.skipped.push(String(type).slice(0, 60)); continue; }
          const blob = await item.getType(type);
          bytes += Number(blob && blob.size) || 0;
          if (bytes > MAX_BYTES) { out.complete = false; out.skipped.push(type + ' (too big)'); continue; }
          entry[type] = blob;
          if (type === 'text/plain' && !out.text) { try { out.text = String(await blob.text()); } catch { /* the text is only for the read-back check */ } }
        }
        if (Object.keys(entry).length) out.items.push(entry);
      }
      return out;
    } catch { out.items = []; out.text = ''; out.complete = false; out.skipped.push('formats that could not be read'); return out; } // a failed read is never papered over by the text path: the other formats would be lost
  }
  try { if (typeof clip.readText === 'function') { out.text = String((await clip.readText()) || ''); out.complete = true; } } catch { out.complete = false; }
  return out;
}
/** Every format the person had is on the clipboard again (a link: the same title and address). Text is compared by the caller; a clipboard that cannot be listed is judged by its text alone. */
async function sameFormats(clip, before) {
  if (typeof clip.read !== 'function' || !before.items.length) return true;
  try {
    const now = (await clip.read()) || [];
    for (const entry of before.items) {
      for (const type of Object.keys(entry)) {
        const item = now.find(i => Array.from(i.types || []).includes(type));
        if (!item) return false;
        if (type === BOOKMARK) { const bm = await item.getType(type); if (!bm || bm.url !== entry[type].url || String(bm.title == null ? '' : bm.title) !== entry[type].title) return false; }
      }
    }
    return true;
  } catch { return true; }
}
/** true when the person's clipboard is back (text read back and equal); false when something could not be put back (the caller says so). */
async function restore(clip, before, ClipboardItem = electronClipboardItem()) {
  try {
    if (!before) return false;
    if (before.items.length && typeof clip.write === 'function' && typeof ClipboardItem === 'function') await clip.write(before.items.map(entry => new ClipboardItem(entry)));
    else if (before.text) await clip.writeText(before.text);
    else if (typeof clip.clear === 'function') await clip.clear();
    else return false;
    if (before.text && typeof clip.readText === 'function') { const now = String((await clip.readText()) || ''); if (now !== before.text) return false; }
    if (!(await sameFormats(clip, before))) return false;
    return before.complete;
  } catch { return false; }
}

function createClipboardGuard({ clipboard, now = Date.now, log = () => {}, onRestored = () => {}, hostOf = () => '', ClipboardItem } = {}) {
  const tabs = new Map(); // tabId -> {wc, before (Promise of a snapshot), timers, openedAt, detach}
  const clip = () => { try { return clipboard || require('electron').clipboard; } catch { return null; } };
  const world = wc => { try { return wc && !wc.isDestroyed() && typeof wc.executeJavaScriptInIsolatedWorld === 'function'; } catch { return false; } };
  const run = (wc, code) => { try { return world(wc) ? Promise.resolve(wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }], false)).catch(() => 0) : Promise.resolve(0); } catch { return Promise.resolve(0); } };
  // R101 SEC-L2a (item 3): the same page-side flag in every sub-frame of the tab: a copy made inside a cross-origin frame after the agent's click is flagged and restored like a copy of the page itself.
  // Each frame's isolated world is reached through its own WebFrameMain (bounded); the answer is the latest copy time of any frame.
  const MAX_FRAMES = 40;
  const framesOf = wc => { try { const all = wc.mainFrame && wc.mainFrame.framesInSubtree; return Array.isArray(all) ? all.filter(f => f && f !== wc.mainFrame).slice(0, MAX_FRAMES) : []; } catch { return []; } };
  // A WebFrameMain has NO isolated-world call (Electron 45: executeJavaScript only; the real app showed the first version of this did nothing in a frame). So a frame runs the same two snippets in ITS OWN world, under a flag name chosen at random for this guard (the page does not know it); a frame that offers the isolated call keeps using it.
  const FRAME_FLAG = '__' + require('node:crypto').randomBytes(8).toString('hex');
  const forFrame = code => code.replace(/__acira_copied/g, FRAME_FLAG).replace(/__acira_clip_v1/g, FRAME_FLAG + 'v');
  const runIn = (frame, code) => { try { if (typeof frame.executeJavaScriptInIsolatedWorld === 'function') return Promise.resolve(frame.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }], false)).catch(() => 0); return typeof frame.executeJavaScript === 'function' ? Promise.resolve(frame.executeJavaScript(forFrame(code), false)).catch(() => 0) : Promise.resolve(0); } catch { return Promise.resolve(0); } };
  const runAll = (wc, code) => Promise.all([run(wc, code), ...framesOf(wc).map(f => runIn(f, code))]).then(values => values.reduce((latest, v) => (Number(v) > latest ? Number(v) : latest), 0));
  const ensure = (wc, tabId) => {
    let rec = tabs.get(tabId);
    if (!rec || rec.wc !== wc) {
      if (rec && rec.detach) rec.detach();
      rec = { wc, before: null, timers: [], openedAt: 0, detach: null };
      tabs.set(tabId, rec);
      const mine = rec;
      try { wc.once('destroyed', () => { if (tabs.get(tabId) === mine) tabs.delete(tabId); }); } catch { /* stand-ins */ }
    }
    return rec;
  };
  async function check(tabId, rec) {
    if (tabs.get(tabId) !== rec) return;
    const copied = await runAll(rec.wc, TAKE);
    if (!copied) return;
    const c = clip(); if (!c) return;
    const before = await rec.before;
    const restored = await restore(c, before, ClipboardItem);
    let host = ''; try { host = hostOf(rec.wc) || ''; } catch { host = ''; }
    try { onRestored({ tabId, restored, host }); } catch (error) { log('clipboard report failed', error && error.message); }
  }
  return {
    /** The tab is held by a run: the page-side flag is installed now and for every document that loads (so a click as the first input of the run is covered too). */
    watch(wc, tabId) {
      try {
        if (!world(wc)) return;
        const rec = ensure(wc, tabId);
        if (rec.detach) return;
        const onReady = () => { void runAll(wc, LISTENER); };
        const onFrameReady = (event, isMainFrame) => { if (isMainFrame !== true) void runAll(wc, LISTENER); };
        wc.on('dom-ready', onReady);
        wc.on('did-frame-finish-load', onFrameReady);
        rec.detach = () => { try { wc.removeListener('dom-ready', onReady); wc.removeListener('did-frame-finish-load', onFrameReady); } catch { /* destroyed */ } };
        onReady();
      } catch (error) { log('clipboard guard watch failed', error && error.message); }
    },
    /** The agent dispatched input on this tab (the host calls it for every input event; cheap when a burst is already open). */
    note(wc, tabId) {
      try {
        if (!world(wc)) return;
        const rec = ensure(wc, tabId);
        const t = now();
        for (const timer of rec.timers.splice(0)) clearTimeout(timer);
        // the person's clipboard is read (asynchronously) before the click's own handler can run; a burst keeps its first snapshot
        if (!rec.before || t - rec.openedAt > LATE_MS + QUIET_MS) { const c = clip(); rec.before = c ? snapshot(c).catch(() => null) : Promise.resolve(null); }
        rec.openedAt = t;
        void runAll(wc, LISTENER);
        for (const ms of [QUIET_MS, LATE_MS]) { const timer = setTimeout(() => { void check(tabId, rec).catch(error => log('clipboard check failed', error && error.message)); }, ms); if (timer.unref) timer.unref(); rec.timers.push(timer); }
      } catch (error) { log('clipboard guard failed', error && error.message); }
    },
    forget(tabId) { const rec = tabs.get(tabId); if (!rec) return; for (const timer of rec.timers) clearTimeout(timer); if (rec.detach) rec.detach(); tabs.delete(tabId); },
    dispose() { for (const id of [...tabs.keys()]) this.forget(id); },
    _snapshot: snapshot, _restore: restore,
  };
}
/**
 * SHEETS1: the ONE place where the agent itself uses the person's system clipboard: a paste of a block of cells into a grid editor, or a copy of a range out of one (tools/grid.ts through
 * BrowserHost.clipboardSession). The same snapshot / restore as the page-copy guard above, so the person's clipboard is back exactly as it was, every format that can be rebuilt.
 *   - nothing is touched when the person's clipboard holds something that cannot be put back (a format that cannot be kept, a picture beyond the cap): {ok:false, refused:'unrestorable'};
 *   - one burst at a time ({ok:false, refused:'busy'});
 *   - `write` puts the text on the clipboard for the burst, `read` clears it first and reads back what the burst copied; `fn` is the trusted input (Ctrl+V / Ctrl+C) in the tab;
 *   - the person's content is restored in a finally (also when fn throws or the run is stopped) and `restored` says whether it was verified; neither text is ever logged.
 */
function createClipboardBorrow({ clipboard, ClipboardItem } = {}) {
  let busy = false;
  const clip = () => { try { return clipboard || require('electron').clipboard; } catch { return null; } };
  return async function clipboardSession(opts, fn) {
    const c = clip();
    if (!c || typeof fn !== 'function') return { ok: false, refused: 'unavailable' };
    if (busy) return { ok: false, refused: 'busy' };
    busy = true;
    try {
      const before = await snapshot(c);
      if (!before.complete) return { ok: false, refused: 'unrestorable', ...(before.skipped.length ? { detail: before.skipped.slice(0, 3).join(', ') } : {}) };
      const write = opts && typeof opts.write === 'string' ? opts.write : null;
      const read = !!(opts && opts.read);
      let touched = false;
      let result = null;
      try {
        if (write !== null) { touched = true; await c.writeText(write); }
        else if (read) { touched = true; if (typeof c.clear === 'function') await c.clear(); else await c.writeText(''); }
        const value = await fn();
        let text = '';
        if (read && typeof c.readText === 'function') { try { text = String((await c.readText()) || ''); } catch { text = ''; } }
        result = { ok: true, value, text, restored: true };
        return result;
      } finally {
        if (touched) { const back = await restore(c, before, ClipboardItem); if (result) result.restored = back; }
      }
    } finally { busy = false; }
  };
}

module.exports = { createClipboardGuard, createClipboardBorrow, LISTENER, TAKE, WORLD, WORLD_ID };
