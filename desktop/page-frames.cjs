'use strict';
// Hidden tabs give their graphics memory back (13.11 / Beta 14, gpu-mem).
// On a Mac every page view is hosted inside the window's own layer tree, and a page view hidden the way Acira hides tabs never tells Chromium's
// DelegatedFrameHost that it is hidden (Chromium 152, browser_compositor_view_mac.mm: UseParentLayerCompositor): viz kept every hidden tab's last
// frame, and the raster tiles that frame uses, for as long as the tab lived (GPU process 509 MB at 30 tabs on 13.9, Chrome 214).
// Chromium's own switch for this (HideDelegatedFrameHostMac) is not used: it would also let go of the frames of a whole window covered for five
// minutes, the interface's included. Instead, per page: after a one-pixel capture with `stayHidden` (the page stays hidden and sees nothing), the
// widget is hidden the way Chromium's Mac code passes on; taken out of the window right after, the view has no parent layer, and Chromium drops its
// frame (viz::FrameEvictionManager keeps at most five saved frames, visible ones included).
// The tabs used last (KEEP_WARM) stay as they are, for the instant switch; the others let their frame go once hidden for SETTLE_MS (one at a time,
// on a timer, never on the switch itself), and every hidden page once hidden for IDLE_MS (four minutes: before Memory Saver freezes a page at five).
// Never while a page plays or played sound in the last minute, is captured, is in full screen, has DevTools open, is frozen, or is held by another
// feature (exempt()).
// Back on screen, a page that let its frame go is put back under the page being left and drawn there; the page being left stays on screen until the
// arriving page has drawn (a one-pixel capture of it resolves), bounded by HOLD_MAX_MS (a page busy that long on its return): never a blank or half-drawn page area. A press on it during
// that time ends the wait and goes on to the arriving page.
const KEEP_WARM = 2, SETTLE_MS = 2000, IDLE_MS = 240000, HOLD_MAX_MS = 1000, CAPTURE_MAX_MS = 3000;
// A page whose last picture must not be seen again (outdate) is waited for this long before it is shown all the same: a page that has not drawn once in that time hangs.
const OUTDATED_MAX_MS = 2000;
// D203 (14.6, Alvindo and the founder: going back to a split "feels clunky", the panes arrive in steps): a layout that brings in several panes, or takes several away, used to show each arriving
// view in its own step with no page being left kept on screen (the one-page hold above needs exactly one page on each side), so the panes drew their first frames one after another over a bare
// page area. begin() names the layout's arriving panes and the pages it leaves: when an arriving pane has been hidden for DRAW_AFTER_MS or more (its frame may be gone: a Mac page that let it go,
// a Windows page Chromium evicted), every arriving pane is shown UNDER the lowest page being left, each is captured once (a one-pixel capture resolves when it has drawn), and the pages being
// left go in the same step as the last arrival (bounded by GROUP_HOLD_MAX_MS): one swap, never a frame with a pane missing.
const DRAW_AFTER_MS = 1500, GROUP_HOLD_MAX_MS = 600;
// 14.11 (the Windows laptop at 150 %, Chat -> an agent tab: the first frame showed the page area empty): the chat page is the agent panel's own view, not a page of this module, so no page was being left
// to keep on screen. flip() marks a page shown after it was hidden for DRAW_AFTER_MS or more, or at other bounds than it was hidden at (its saved frame is the wrong size), as "in doubt"; arrival() is the
// wait for its first frame (a one-pixel capture of it resolves), bounded by ARRIVAL_MAX_MS, for whatever stands in front of it meanwhile (panel.cjs keeps the chat page up).
const ARRIVAL_MAX_MS = 400;

function createPageFrames({ now = Date.now, later = (fn, ms) => setTimeout(fn, ms), cancel = id => clearTimeout(id), keepWarm = KEEP_WARM, settleMs = SETTLE_MS, idleMs = IDLE_MS, holdMaxMs = HOLD_MAX_MS, groupHoldMaxMs = GROUP_HOLD_MAX_MS, drawAfterMs = DRAW_AFTER_MS,
  release: letGo, restore, under = null, exempt = () => null, capture, outgoing, boundsOf = null, watchPress = null, mark = null, log = null, coverWait = null } = {}) {
  const hidden = []; // most recently hidden first
  let job = null, disposed = false, sweepTimer = null, busy = false;
  const drop = entry => { const i = hidden.indexOf(entry); if (i >= 0) hidden.splice(i, 1); };
  const cold = entry => !!entry?.framesReleased;
  /** The layout being applied (begin ... end): which views arrive, which pages it leaves, and the lowest of those (what the arrivals go under). Null when the layout is an ordinary one. */
  let group = null;
  const needsDraw = entry => cold(entry) || !!entry.outdated || !entry.everShown || (!!entry.hiddenAt && now() - entry.hiddenAt >= drawAfterMs);
  function begin(spec) {
    group = null;
    if (disposed || !spec || !spec.cover || !under) return;
    const arriving = (spec.arriving || []).filter(entry => entry && entry !== spec.cover), leaving = spec.leaving || [];
    if (!arriving.length || !leaving.length || (arriving.length < 2 && leaving.length < 2)) return;
    if (!arriving.some(needsDraw)) return;
    group = { arriving: new Set(arriving), leaving: new Set(leaving), cover: spec.cover };
  }
  /** The pass is over: a group hold waits for the arrivals that were really shown (a pane the layout then left hidden is not waited for). */
  function end() { group = null; const j = job; if (j?.targets) { j.expected = j.targets.size; if (j.drawn >= j.expected) stopHold('drawn'); } }
  function schedule(ms) { if (disposed) return; if (sweepTimer) cancel(sweepTimer); sweepTimer = later(sweep, ms); sweepTimer?.unref?.(); }
  /** Let go of the frame of one hidden page past the warm ones (or of any page hidden for idleMs) whose time has come; the next pass follows it. */
  function sweep() {
    sweepTimer = null;
    if (disposed || busy || job) { if (job) schedule(settleMs); return; }
    const t = now(); let next = Infinity;
    for (let i = 0; i < hidden.length; i++) {
      const entry = hidden[i]; if (entry.framesReleased) continue;
      const age = t - (entry.hiddenAt || t), due = i >= keepWarm ? settleMs : idleMs;
      if (age < due) { next = Math.min(next, due - age); continue; }
      if (exempt(entry)) { next = Math.min(next, settleMs * 15); continue; }
      busy = true; entry.framesShownMeanwhile = false;
      const done = gone => {
        busy = false;
        if (gone === true && hidden.includes(entry) && !entry.framesShownMeanwhile) { entry.framesReleased = true; log?.('frames released', entry.tabId || '', 'rank', hidden.indexOf(entry), Math.round(age / 1000) + ' s'); }
        schedule(50);
      };
      let result; try { result = letGo(entry); } catch { result = false; }
      Promise.resolve(result).then(done, () => done(false));
      return;
    }
    if (Number.isFinite(next)) schedule(Math.max(50, next));
  }
  function stopHold(reason) {
    const j = job; if (!j) return 0; job = null; cancel(j.timer); try { j.unwatch?.(); } catch { /* closed */ }
    const runs = [...j.queued.values()]; j.queued.clear();
    for (const run of runs) { try { run(); } catch { /* a closed page */ } }
    log?.('frames hold released', reason, j.id, Math.round(now() - j.at) + ' ms');
    if (mark) try { mark(j.other, 'acira-frames-released'); } catch { /* closed */ }
    schedule(settleMs);
    return runs.length;
  }
  function noteShown(entry) { drop(entry); entry.everShown = true; entry.hiddenAt = null; entry.framesShownMeanwhile = true; }
  function noteHidden(entry) { if (!entry.everShown) return; drop(entry); hidden.unshift(entry); entry.hiddenAt = now(); entry.hiddenBounds = boundsOf ? JSON.stringify(boundsOf(entry)) : null; schedule(settleMs); }
  /** A page is about to be shown: is its first frame at these bounds in doubt (let go, hidden for a while, or hidden at other bounds)? */
  function markDoubt(entry) {
    if (!entry.everShown) return;
    const key = boundsOf ? JSON.stringify(boundsOf(entry)) : null;
    if (cold(entry) || (entry.hiddenAt && now() - entry.hiddenAt >= drawAfterMs) || (key && entry.hiddenBounds && entry.hiddenBounds !== key)) entry.arrivalDoubt = true;
  }
  /** The wait for a page's first frame after it was shown in doubt: a promise that resolves when a one-pixel capture of it has (or after maxMs, or when it cannot be captured); null when nothing is in doubt.
   * While it waits, `entry.arrivalHeld` is true (the agent's glow, an OS window above the page area, stays away from a page that is not drawn yet). */
  function arrival(entry, maxMs = ARRIVAL_MAX_MS) {
    if (disposed || !entry || !entry.arrivalDoubt || !capture) return null;
    if (entry.arrivalWait) return entry.arrivalWait;
    let finish, timer = null; const started = now();
    const promise = new Promise(resolve => { finish = resolve; });
    const end = why => { if (entry.arrivalWait !== promise) return; entry.arrivalWait = null; entry.arrivalHeld = false; entry.arrivalDoubt = false; cancel(timer); log?.('arrival', entry.tabId || '', why, Math.round(now() - started) + ' ms'); finish(); };
    entry.arrivalWait = promise; entry.arrivalHeld = true;
    timer = later(() => end('time'), maxMs);
    Promise.resolve().then(() => capture(entry)).then(() => end('drawn'), () => end('no capture'));
    return promise;
  }
  /** The last picture of a hidden page must not be seen again (Privacy mode went on, and that picture still has the person's details: privacy-mode.cjs). `heard` resolves once the page has hidden them,
   * `drawn` once it has drawn since, `settle` waits until that drawing is what the screen would show. A page that kept its picture is let draw while it stays hidden, so it is ready before anyone comes back to it; one that is shown sooner waits (flip). */
  function outdate(entry, { heard, drawn, redraw, settle = () => null }) {
    if (disposed || !entry) return;
    const mine = entry.outdated = { heard, redraw, drawn: drawn.then(settle).catch(() => null) };
    heard.then(() => { mine.heard = null; });
    mine.drawn.then(() => { if (entry.outdated === mine) entry.outdated = null; });
    if (entry.everShown && !cold(entry)) redraw();
  }
  /** What a page that is about to be shown still waits for: its drawing when an old picture of it is kept, else only that it has hidden the details. */
  const waitsFor = entry => (!entry.outdated ? null : entry.everShown && !cold(entry) ? entry.outdated.drawn : entry.outdated.heard);
  /** The page being left stays on screen until the arriving page's old picture is gone; with no page being left (the New Tab page, Settings) the arriving page is shown that much later. */
  function flipOutdated(entry, run, id, wait) {
    const other = outgoing ? outgoing(entry) : null, was = cold(entry);
    const show = () => { run(); noteShown(entry); };
    const j = job = { target: entry, other, id, at: now(), queued: new Map(), timer: null, bounds: null, outdated: true, unwatch: null };
    try { if (was) restore(entry, other); else if (other) under?.(entry, other); } catch { /* the window is closing */ }
    entry.framesReleased = false;
    if (other) show(); else { j.queued.set(entry, show); entry.outdated.redraw(); }
    log?.('outdated hold', id);
    j.timer = later(() => { if (job === j) stopHold('time'); }, OUTDATED_MAX_MS);
    wait.then(() => (other && capture ? capture(entry) : null)).then(() => { if (job === j) stopHold('drawn'); }, () => { if (job === j) stopHold('no capture'); });
  }
  /** A page view is about to be shown (`showing`) or hidden; `run` changes the view. A page that let its frame go is put back first; while one other page is
   * on screen, the arriving page goes under it and the change that hides the other waits until the arriving page has drawn. */
  function flip(entry, run, showing, id) {
    if (disposed) { run(); return; }
    if (showing) markDoubt(entry);
    if (group && showing && group.arriving.has(entry)) { joinGroup(entry, run, id); return; }
    if (job?.outdated && entry === job.target && job.queued.has(entry)) {
      if (showing) return;        // every layout asks again for a page that is not shown yet: it goes on waiting
      job.queued.delete(entry);   // left again before it was ever shown
    }
    if (job) {
      if (!showing && entry !== job.target && !job.targets?.has(entry)) { job.queued.set(entry, () => { run(); noteHidden(entry); }); return; }
      stopHold(showing ? 'another page shown' : 'the arriving page hidden');
    }
    const wait = showing ? waitsFor(entry) : null;
    if (wait) { flipOutdated(entry, run, id, wait); return; }
    if (showing && cold(entry)) {
      const other = outgoing ? outgoing(entry) : null;
      try { restore(entry, other); } catch { /* the window is closing */ }
      entry.framesReleased = false;
      if (other && capture) {
        const j = job = { target: entry, other, id, at: now(), queued: new Map(), timer: null, bounds: boundsOf ? JSON.stringify(boundsOf(entry)) : null, unwatch: null };
        run(); noteShown(entry);
        try { j.unwatch = watchPress ? watchPress(other, entry, () => { if (job === j) stopHold('press'); }) : null; } catch { j.unwatch = null; }
        log?.('frames hold', id);
        j.timer = later(() => { if (job === j) stopHold('time'); }, holdMaxMs);
        Promise.resolve().then(() => capture(entry)).then(() => { if (job === j) stopHold('drawn'); }, () => { if (job === j) stopHold('no capture'); });
        return;
      }
    }
    // D151: a page that has drawn nothing yet, shown while the interface floats over the pages, is see-through, and the interface's page surface
    // that covers it there lands a few frames after a native change: the page being left stays on screen beneath it for `coverWait(entry)` ms,
    // so the window's material never shows in between (the same hold as a page that comes back, ended by time instead of a capture).
    const cover = showing && coverWait ? coverWait(entry) : 0;
    const other = cover > 0 && outgoing ? outgoing(entry) : null;
    if (other) {
      const j = job = { target: entry, other, id, at: now(), queued: new Map(), timer: null, bounds: boundsOf ? JSON.stringify(boundsOf(entry)) : null, unwatch: null };
      run(); noteShown(entry);
      try { j.unwatch = watchPress ? watchPress(other, entry, () => { if (job === j) stopHold('press'); }) : null; } catch { j.unwatch = null; }
      log?.('cover hold', id, cover + ' ms');
      j.timer = later(() => { if (job === j) stopHold('covered'); }, cover);
      return;
    }
    run();
    if (showing) noteShown(entry); else noteHidden(entry);
  }
  /** An arriving pane of a group layout: shown under the lowest page being left, captured once; the hold ends when every arrival has drawn (or after groupHoldMaxMs, or a press, or a layout that moved a pane). */
  function joinGroup(entry, run, id) {
    let j = job && job.targets ? job : null;
    if (!j) {
      if (job) stopHold('another page shown');
      j = job = { target: entry, targets: new Set(), boundsOf: new Map(), drawn: 0, expected: group.arriving.size, other: group.cover, id, at: now(), queued: new Map(), timer: null, unwatch: null };
      try { j.unwatch = watchPress ? watchPress(group.cover, entry, () => { if (job === j) stopHold('press'); }) : null; } catch { j.unwatch = null; }
      const mine = j;
      j.timer = later(() => { if (job === mine) stopHold('time'); }, groupHoldMaxMs);
      log?.('frames group hold', id, group.arriving.size + ' arriving, ' + group.leaving.size + ' leaving');
    }
    try { under(entry, group.cover); } catch { /* the window is closing */ }
    entry.framesReleased = false;
    run(); noteShown(entry);
    j.targets.add(entry); if (boundsOf) j.boundsOf.set(entry, JSON.stringify(boundsOf(entry)));
    const settle = () => { if (job !== j) return; if (++j.drawn >= j.expected) stopHold('drawn'); };
    const old = entry.outdated?.drawn;   // an old picture of this pane is not one that has drawn
    if (capture) Promise.resolve().then(() => old).then(() => capture(entry)).then(settle, settle); else settle();
  }
  function relayout() {
    if (!job || !boundsOf || job.outdated) return;
    if (job.targets) { for (const [entry, key] of job.boundsOf) if (key !== JSON.stringify(boundsOf(entry))) { stopHold('layout'); return; } return; }
    if (job.bounds !== JSON.stringify(boundsOf(job.target))) stopHold('layout');
  }
  function forget(entry) { drop(entry); entry.framesReleased = false; entry.outdated = null; entry.arrivalDoubt = false; entry.arrivalHeld = false; entry.arrivalWait = null; if (job && (job.target === entry || job.targets?.has(entry) || job.queued.has(entry))) stopHold('closed'); }
  function dispose() { disposed = true; stopHold('dispose'); if (sweepTimer) cancel(sweepTimer); hidden.length = 0; }
  return { flip, outdate, cold, sweep, relayout, forget, dispose, begin, end, arrival, get holding() { return !!job; }, get order() { return [...hidden]; } };
}

/** The Electron side of letting a hidden page view's frame go (Mac): a one-pixel capture with `stayHidden` (the page stays hidden and sees nothing),
 * then the view leaves the window. Only for a view that is hidden, in `parent`, and throttled when hidden (a test profile keeps hidden pages painting:
 * nothing to give back there). Resolves true when the view left the window; a capture that fails or takes longer than CAPTURE_MAX_MS changes nothing. */
async function letGoOfFrame({ parent, view }) {
  const wc = view?.webContents, ok = () => !!parent && !!wc && !wc.isDestroyed() && !view.getVisible() && parent.children.includes(view);
  if (!ok() || (typeof wc.getBackgroundThrottling === 'function' && !wc.getBackgroundThrottling())) return false;
  let timer; try { await Promise.race([wc.capturePage({ x: 0, y: 0, width: 1, height: 1 }, { stayHidden: true, stayAwake: false }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('capture timed out')), CAPTURE_MAX_MS); })]); }
  catch { return false; } finally { clearTimeout(timer); }
  if (!ok()) return false; // shown again or closed meanwhile: leave it be
  parent.removeChildView(view);
  return true;
}
module.exports = { createPageFrames, letGoOfFrame, ARRIVAL_MAX_MS, KEEP_WARM, SETTLE_MS, IDLE_MS, HOLD_MAX_MS, CAPTURE_MAX_MS, DRAW_AFTER_MS, GROUP_HOLD_MAX_MS };
