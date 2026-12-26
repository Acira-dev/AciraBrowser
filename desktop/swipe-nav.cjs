'use strict';
// Two-finger swipe between pages (macOS "Swipe between pages"). Chrome does this in its own layer, above Chromium's content code, so
// Electron has no history swiping: its `swipe` event is the three-finger gesture only, and a plain two-finger swipe did nothing in
// Acira. This module is the whole feature, in three parts that can be tested apart:
//
//   pageCanScroll()      the overscroll rule: a swipe belongs to the page while the page can still scroll that way (a carousel, a map,
//                        a code block, a page wider than the window), or has cancelled the wheel, or has asked for no overscroll
//                        chaining (`overscroll-behavior-x`). Only a page at its edge, with nothing to scroll, lets the swipe through.
//   createSwipeTracker() the gesture: the trackpad's phases and deltas in, "show the arrow / how far / armed / open the list / go back
//                        N pages / cancel" out. Pure; time and effects are injected.
//   createSwipeNav()     the arrow chip and the list of earlier pages, drawn by desktop/swipe-nav.html in two small native views above
//                        the page (made like the tab hover card), and the navigation itself.
//
// The scroll phases come from a native event monitor (desktop/native/mac-material.mm, watchScroll): NSEvent's phase and momentumPhase
// are what tell a finger on the pad from the coast after it lifts, and Electron's wheel events do not carry them. What the page can still
// scroll comes from the page preload (page-input-preload.cjs), which sends a small snapshot of the scrollers under the pointer.
//
// Direction is the content's: dx > 0 moves the page to the right, which is the pull toward its LEFT edge, which is Back. With natural
// scrolling that is fingers to the right; with it off it is fingers to the left, as in Safari and Chrome.

/** Points of horizontal travel for the arrow to be full ("past the threshold"), and before the direction counts at all. */
const COMMIT = 100, ENGAGE = 10;
/** Still and past the threshold for this long: the list of earlier pages opens (ms). A row is this many points of vertical travel. */
const HOLD_MS = 450, ROW_STEP = 36;
/** How long a swipe waits for the page's scroll snapshot before it is left to the page (ms); how old a snapshot may be (ms). */
const FACTS_MS = 160, FACTS_FRESH_MS = 250;
/** After the fingers lift short of the threshold, the coast of the swipe may still carry it over (ms between momentum events). */
const COAST_MS = 220;
/** Movement smaller than this (points per event) is the finger resting, not moving. */
const NOISE = 2;
const MAX_ROWS = 6;
/** How long before the hold fires the list's view starts to be made (ms). */
const WARM_MS = 250;
/**
 * 14.11 (founder, 17 Dec: smoother swipes). The fingers' speed is a least-squares line through the swipe's positions over the last VELOCITY_MS, the way
 * touch velocity trackers measure it, so one uneven event does not swing it; nothing moved for RESTING_MS is fingers resting (speed 0). It goes with
 * every progress (the arrow page draws between messages with it) and decides the lift on a Mac: over FLING points a second toward the arrow it is a
 * flick and completes at once (the coast would carry it over anyway, a moment later); resting, moving back, or crawling under COAST_SLOW points a second
 * more than COAST_SLOW_REACH short of the threshold, no coast can carry it, and the arrow goes back at once instead of standing still for COAST_MS first.
 */
const VELOCITY_MS = 64, RESTING_MS = 48, FLING = 1100, COAST_SLOW = 30, COAST_SLOW_REACH = 30;
/** At the lift the speed is read over the last LIFT_VELOCITY_MS as a curve, not a line (a second-order least-squares fit, its slope at the newest sample): a
 * flick speeds up to the very end, and a line through it would only see its middle. With too few samples for a curve it is the line's; under LIFT_SAMPLES
 * samples over LIFT_SPAN_MS it is not told at all (two events are not a flick: the old rule, the coast, decides). */
const LIFT_VELOCITY_MS = 48, LIFT_SAMPLES = 3, LIFT_SPAN_MS = 16;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** NSEventPhase bits to words (began 1, stationary 2, changed 4, ended 8, cancelled 16, mayBegin 32). */
function phaseName(bits) {
  const n = Number(bits) || 0;
  return n & 1 ? 'began' : n & 2 ? 'stationary' : n & 4 ? 'changed' : n & 8 ? 'ended' : n & 16 ? 'cancelled' : n & 32 ? 'mayBegin' : 'none';
}

/** The native monitor's numbers as one sample: positions are window pixels from the top left, deltas are points. */
function decodeSample(phase, momentum, dx, dy, x, y, natural) {
  return {phase: phaseName(phase), momentum: phaseName(momentum), dx: Number(dx) || 0, dy: Number(dy) || 0, x: Number(x) || 0, y: Number(y) || 0, natural: natural !== 0 && natural !== false};
}

/** Is the macOS setting on, on a Mac? A missing method or a throw is off: nothing happens rather than something unasked for. */
function swipeEnabled(platform, prefs) {
  if (platform !== 'darwin') return false;
  try { return prefs?.isSwipeTrackingFromScrollEventsEnabled?.() === true; } catch { return false; }
}

/** Windows and Linux have no system switch for "swipe between pages": Acira's own setting (Settings › Tabs, on by default since 14.7) decides,
 * and ACIRA_NO_TOUCHPAD_SWIPE=1 in the environment turns it off whatever the setting says. `on` is the setting. */
function webSwipeEnabled(platform, env, on = true) {
  if (platform !== 'win32' && platform !== 'linux') return false;
  if (env && String(env.ACIRA_NO_TOUCHPAD_SWIPE || '') === '1') return false;
  return on === true;
}

/** Chromium's numbers for a touchpad history swipe on Windows and Linux (content/browser/renderer_host/overscroll_configuration.cc and overscroll_controller.cc,
 * Chromium 156.0.8078.75): the arrow starts after 60 DIP of sideways travel, sideways must be 2.5 times the vertical, the swipe completes at 30 % of the
 * display's longer side (the 60 included), a fling over 1100 DIP/s completes below that. `size` is the display's size in DIP. Pure.
 * One change from Chromium (14.9, founder: "make the swiping smooth"): the complete distance is at most TOUCHPAD_COMPLETE_MAX DIP. At 30 % a slow swipe
 * had to cover 384 DIP on a 1280-wide laptop, 461 on 1920 x 1080 at 125 % and 1152 on a 4K display at 100 %, much of the pad's width; a deliberate
 * slow swipe now completes at the same hand distance on every display. Quick swipes complete by speed (the fling) as before. The wheel-message road
 * (`wheelRoad`: a touchpad without the precision driver, touchpad-phases.cjs LEGACY_*) keeps the whole 30 %: a mouse's sideways thumb wheel looks the
 * same there, and the distance is what keeps a short turn of it from going back a page. */
const TOUCHPAD_START = 60, TOUCHPAD_COMPLETE = .3, TOUCHPAD_COMPLETE_MAX = 300, TOUCHPAD_RATIO = 2.5, TOUCHPAD_FLING = 1100;
function touchpadTune(size, wheelRoad = false) {
  const longest = Math.max(Number(size?.width) || 0, Number(size?.height) || 0) || 1280;
  // coastMs 0 (14.11): the rebuilt phases end a swipe at its lift and never send a coast after it (touchpad-phases.cjs ignores the inertia), so a lift short of the
  // distance is let go at once; waiting COAST_MS for a coast that cannot come only held the arrow still before it went back.
  return {commit: Math.max(wheelRoad ? longest * TOUCHPAD_COMPLETE : Math.min(longest * TOUCHPAD_COMPLETE, TOUCHPAD_COMPLETE_MAX), TOUCHPAD_START + 40), engage: TOUCHPAD_START, progressFrom: TOUCHPAD_START, ratio: TOUCHPAD_RATIO, cancelRatio: TOUCHPAD_RATIO, flingVelocity: TOUCHPAD_FLING, coastMs: 0};
}

/**
 * The overscroll rule. `facts` is what the page preload saw for one horizontal wheel: `prevented` (the page cancelled the wheel) and `chain`,
 * the scrollers from the element under the pointer outward, the page's own last: {scrolls, left, max, rtl, behavior} where `scrolls` says
 * the element scrolls sideways at all (overflow auto or scroll, or the page's own scroller not hidden), `left` is its scrollLeft, `max` how
 * far it can scroll, `rtl` whether its scroll offsets run negative, `behavior` its overscroll-behavior-x. `direction` is 'back' (toward the
 * left edge) or 'forward'. True when the swipe is the page's to keep.
 */
function pageCanScroll(facts, direction) {
  if (!facts || facts.prevented) return true;
  const chain = Array.isArray(facts.chain) ? facts.chain : [];
  for (const node of chain) {
    // Not a sideways scroller, or nothing to scroll: the wheel chains on to the next one out.
    if (!node || !node.scrolls || !(Number(node.max) > 1)) continue;
    const left = Number(node.left) || 0, max = Number(node.max), start = node.rtl ? -max : 0, end = node.rtl ? 0 : max;
    if (direction === 'back' ? left > start + 1 : left < end - 1) return true;
    // At its edge: a scroller that stops the chain (contain, none) also stops the swipe, as Chrome does.
    if (node.behavior && node.behavior !== 'auto') return true;
  }
  return false;
}

/**
 * One gesture at a time, from the pad's phases. `opts`: enabled() (the setting, checked at the start), begin(sample) (false: not over a page),
 * canGo(direction), verdict(direction) ('go' | 'blocked' | 'wait', from the page's scroll snapshot), rows(direction) (how many earlier
 * pages a list would show), emit(effect), now/after/clear (time), config (the numbers above).
 * Effects: start {direction}, progress {progress 0..1, velocity (progress a second, when known)}, armed {on}, list {open, count}, select {index}, commit {direction, steps}, cancel.
 * `opts.moves` (the sidebar's pager, 14.11 prototype): start also says how far the fingers had come (`along`), and every movement after it is a
 * move {along, velocity} (points, and points a second, along the swipe's direction; the pager follows the fingers 1:1, past the threshold too).
 */
function createSwipeTracker(opts = {}) {
  const base = {commit: COMMIT, engage: ENGAGE, holdMs: HOLD_MS, warmMs: WARM_MS, rowStep: ROW_STEP, factsMs: FACTS_MS, coastMs: COAST_MS, noise: NOISE, flingVelocity: FLING, ...opts.config};
  let cfg = base, web = false;   // a gesture may carry its own numbers (sample.tune: Windows and Linux, whose lift says its own speed); the Mac's never do
  const now = opts.now || Date.now, after = opts.after || ((fn, ms) => setTimeout(fn, ms)), clear = opts.clear || (timer => clearTimeout(timer));
  const emit = effect => { try { opts.emit?.(effect); } catch { /* an effect that fails never breaks the gesture */ } };
  let st = 'idle', dir = null, x = 0, y = 0, p = 0, shown = false, armed = false, held = false, sel = 0, rows = 0, heldY = 0, natural = true;
  let hold = null, warm = null, wait = null, coast = null;
  let trail = [], movedAt = null;   // the swipe's recent positions {t, x} (the speed), and when it last moved (main's clock)

  const timers = () => { clear(hold); clear(warm); clear(wait); clear(coast); hold = warm = wait = coast = null; };
  const reset = () => { timers(); st = 'idle'; dir = null; x = y = p = 0; shown = armed = held = false; sel = rows = heldY = 0; trail = []; movedAt = null; };
  const along = () => dir === 'back' ? x : -x;
  /** After a sample moved x: its position for the speed. A Windows / Linux sample carries its wheel event's own time (`t`), which IPC does not jitter. */
  const note = (dx, dy, t) => {
    const moved = Math.abs(dx) + Math.abs(dy) > .01;
    if (moved) movedAt = now();
    if (!moved && !Number.isFinite(t)) return;
    const at = Number.isFinite(t) ? t : now();
    trail.push({t: at, x});
    while (trail.length > 2 && at - trail[0].t > VELOCITY_MS) trail.shift();
  };
  /** The swipe's speed along its own direction (points a second, toward the arrow positive) over the last `span` ms, or null while it cannot be told (too few samples, or no time between them). */
  const speed = (span = VELOCITY_MS) => {
    if (movedAt !== null && now() - movedAt >= RESTING_MS) return 0;   // nothing has moved for a while: the fingers rest
    const newest = trail[trail.length - 1];
    if (!newest) return null;
    const points = trail.filter(point => newest.t - point.t <= span);
    if (points.length < 2 || newest.t - points[0].t < 8) return null;
    const mt = points.reduce((sum, point) => sum + point.t, 0) / points.length, mx = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    let sxx = 0, sxy = 0;
    for (const point of points) { sxx += (point.t - mt) ** 2; sxy += (point.t - mt) * (point.x - mx); }
    if (!(sxx > 0)) return null;
    const vx = sxy / sxx * 1000;
    return dir === 'forward' ? -vx : vx;
  };
  /** The speed at the lift (LIFT_VELOCITY_MS above): x = a + b·τ + c·τ² through the last samples, τ the time before the newest; b is the speed then. */
  const liftSpeed = () => {
    const line = speed(LIFT_VELOCITY_MS), newest = trail[trail.length - 1];
    if (line === null || line === 0 || !newest) return line;
    const points = trail.filter(point => newest.t - point.t <= LIFT_VELOCITY_MS);
    if (points.length < LIFT_SAMPLES || newest.t - points[0].t < LIFT_SPAN_MS) return null;
    if (points.length < 4) return line;
    let n = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, y0 = 0, y1 = 0, y2 = 0;
    for (const point of points) { const u = (point.t - newest.t) / 1000, v = point.x - newest.x; n++; s1 += u; s2 += u * u; s3 += u ** 3; s4 += u ** 4; y0 += v; y1 += u * v; y2 += u * u * v; }
    const det = (a, b, c, d, e, f, g, h, i) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    const D = det(n, s1, s2, s1, s2, s3, s2, s3, s4);
    if (!(Math.abs(D) > 1e-18)) return line;
    const vx = det(n, y0, s2, s1, y1, s3, s2, y2, s4) / D;
    if (!Number.isFinite(vx)) return line;
    return dir === 'forward' ? -vx : vx;
  };
  const done = () => { timers(); st = 'off'; shown = armed = held = false; };
  const cancel = () => { const was = shown; done(); if (was) emit({type: 'cancel'}); };
  const commit = steps => { const direction = dir; done(); emit({type: 'commit', direction, steps}); };
  const moved = () => { if (!opts.moves) return; const v = speed(); emit(v === null ? {type: 'move', along: along()} : {type: 'move', along: along(), velocity: Math.round(v)}); };
  const progress = () => {
    const from = cfg.progressFrom || 0, span = cfg.commit - from, next = clamp((along() - from) / span, 0, 1);
    if (next === p) return;
    p = next;
    const v = speed();
    emit(v === null ? {type: 'progress', progress: p} : {type: 'progress', progress: p, velocity: Math.round(v / span * 1000) / 1000});
  };
  const armHold = () => {
    clear(hold); clear(warm);
    // The list's view is made a little before it is needed, so a swipe that is simply let go never pays for it.
    warm = after(() => { warm = null; if (st === 'tracking' && armed && !held) emit({type: 'warm'}); }, Math.max(0, cfg.holdMs - cfg.warmMs));
    hold = after(() => {
      hold = null;
      if (st !== 'tracking' || !armed || held) return;
      rows = Math.min(MAX_ROWS, Number(opts.rows?.(dir)) || 0);
      if (rows >= 2) { held = true; sel = 0; heldY = 0; emit({type: 'list', open: true, count: rows}); }
    }, cfg.holdMs);
  };

  function decide() {
    const ax = Math.abs(x), ay = Math.abs(y);
    if (ay >= cfg.engage && ay > ax) { st = 'off'; return; }          // up and down: the page's scroll
    if (ax < cfg.engage || ax < ay * (cfg.ratio || 1.2)) return;        // not far enough, or not clearly sideways yet
    dir = x > 0 ? 'back' : 'forward';
    if (!opts.canGo?.(dir)) { st = 'off'; return; }                     // nowhere to go: nothing is shown
    st = 'probing';
    resolveFacts();
  }
  function resolveFacts() {
    const verdict = opts.verdict?.(dir) || 'wait';
    if (verdict === 'blocked') { clear(wait); wait = null; st = 'off'; return; }
    if (verdict === 'go') {
      clear(wait); wait = null; st = 'tracking'; shown = true;
      emit(opts.moves ? {type: 'start', direction: dir, along: along()} : {type: 'start', direction: dir});
      progress();
      return;
    }
    // The page's snapshot has not come yet: the swipe waits a moment for it, and with none it is left to the page.
    if (!wait) wait = after(() => { wait = null; if (st === 'probing') st = 'off'; }, cfg.factsMs);
  }
  function track(dx, dy) {
    const sideways = along();
    if (sideways < -cfg.engage) { cancel(); return; }                   // the fingers went back the other way
    if (!held && Math.abs(y) > Math.max(sideways, 0) * .9 + cfg.engage * 2) { cancel(); return; } // more up-down than sideways
    if (cfg.cancelRatio && !held && sideways > cfg.engage && Math.abs(y) * cfg.cancelRatio > sideways) { cancel(); return; } // no longer clearly sideways (Chromium's 2.5)
    progress(); moved();
    const moving = Math.abs(dx) + Math.abs(dy) >= cfg.noise;
    if (!armed && p >= 1) { armed = true; emit({type: 'armed', on: true}); armHold(); }
    else if (armed && !held && p < .9) { armed = false; emit({type: 'armed', on: false}); clear(hold); clear(warm); hold = warm = null; }
    else if (armed && !held && moving) armHold();
    if (held) {
      heldY = clamp(heldY + (natural ? dy : -dy), 0, rows * cfg.rowStep - 1);   // fingers down moves down the list; no dead travel past either end
      const index = clamp(Math.floor(heldY / cfg.rowStep), 0, rows - 1);
      if (index !== sel) { sel = index; emit({type: 'select', index}); }
      if (p < .5) { held = false; armed = false; emit({type: 'list', open: false}); emit({type: 'armed', on: false}); }
    }
  }
  /** The fingers lifted. `given` is the speed a Windows / Linux lift says (content x, DIP a second); a Mac's is measured here (speed() above). */
  function lift(given) {
    clear(hold); clear(warm); hold = warm = null;
    if (st === 'tracking') {
      if (held) { commit(sel + 1); return; }
      if (armed) { commit(1); return; }
      const toward = given !== undefined ? (dir === 'back' ? given : -given) : liftSpeed();
      // A fast flick completes below the threshold (Chromium: over 1100 DIP/s in the swipe's direction).
      if (toward !== null && toward >= cfg.flingVelocity && along() > cfg.engage) { commit(1); return; }
      // Short of the threshold with the fingers up: the swipe's coast can still carry it over; with no coast it is let go. Fingers that rested, moved back or
      // crawled far short of it give no coast that could: let go now (14.11), rather than after a still COAST_MS.
      const hopeless = toward !== null && (toward <= 0 || (toward < COAST_SLOW && along() + COAST_SLOW_REACH < cfg.commit));
      if (along() > cfg.engage && cfg.coastMs > 0 && !hopeless) { st = 'coasting'; coast = after(() => { coast = null; if (st === 'coasting') cancel(); }, cfg.coastMs); return; }
      cancel();
      return;
    }
    if (st === 'probing' || st === 'watching') st = 'off';
  }
  function coasting(dx, dy) {
    x += dx; y += dy; note(dx, dy);
    clear(coast); coast = after(() => { coast = null; if (st === 'coasting') cancel(); }, cfg.coastMs);
    progress(); moved();
    if (p >= 1) commit(1);
  }
  function move(dx, dy, t) {
    x += dx; y += dy; note(dx, dy, t);
    if (st === 'watching') decide();
    else if (st === 'probing') resolveFacts();
    else if (st === 'tracking') track(dx, dy);
  }

  /** One scroll event: {phase, momentum, dx, dy, x, y, natural} (see decodeSample). */
  function feed(sample) {
    const phase = sample.phase || 'none', momentum = sample.momentum || 'none', dx = Number(sample.dx) || 0, dy = Number(sample.dy) || 0;
    const t = Number(sample.t);
    if (phase === 'began') {
      reset(); natural = sample.natural !== false; web = Boolean(sample.tune); cfg = web ? {...base, ...sample.tune} : base;
      if (!opts.enabled?.() || opts.begin?.(sample) === false) { st = 'off'; return; }
      st = 'watching';
      move(dx, dy, t);
      return;
    }
    if (phase === 'cancelled') { if (st === 'tracking' || st === 'coasting') cancel(); else if (st !== 'idle') done(); return; }
    if (phase === 'changed') { move(dx, dy, t); return; }
    // A Mac sample never carries a speed of its own: the tracker measures it. A Windows / Linux lift says it (touchpad-phases.cjs knows the coast from the fingers).
    if (phase === 'ended') { move(dx, dy, t); lift(web ? Number(sample.velocity) || 0 : undefined); return; }
    if (momentum !== 'none') {
      if (st === 'tracking') lift();                                    // the lift was not reported: the coast says it
      if (st === 'coasting') { if (momentum === 'ended') cancel(); else coasting(dx, dy); }
    }
  }
  /** The page's scroll snapshot arrived (or changed): a swipe that was waiting goes on, a swipe the page now owns stops. */
  function factsChanged() {
    if (st === 'probing') resolveFacts();
    else if (st === 'tracking' && opts.verdict?.(dir) === 'blocked') cancel();
  }
  /** Something else took the screen (a menu, another tab, the window closing): let the gesture go. */
  function abort() { if (st === 'tracking' || st === 'coasting') cancel(); else if (st !== 'idle') done(); }

  return {
    feed, factsChanged, abort, reset,
    get state() { return st; },
    get direction() { return dir; },
    get config() { return cfg; },
    get snapshot() { return {state: st, direction: dir, progress: p, armed, held, selected: sel, shown}; },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
const path = require('node:path');
const {createTouchpadPhases, LINUX_NOTCH} = require('./touchpad-phases.cjs');
const FILE = path.join(__dirname, 'swipe-nav.html'), PRELOAD = path.join(__dirname, 'swipe-nav-preload.cjs');
// Interface pixels (the pages are zoomed with the interface, so a view is `px × uiScale` window pixels).
const STRIP = 76, CHIP = 36, SHADOW = 28, REST = 12, LIST_GAP = 10, LIST_WIDTH = 300, ROW = 44, LIST_PAD = 4, EDGE = 8;
const IDLE_MS = 60000, EXIT_MS = 180;

/** Where the chip's strip and the list go, in window pixels. `page` is the page view's box; `side` is the edge the swipe pulls from.
 * The strip is a fixed rectangle at the page's edge, so the chip slides in from the page's own border and nothing about it ever resizes;
 * the list sits beside the chip's resting place, centred on it, and stays inside the page. Pure. */
function swipePlacement({page, side, rows = 0, scale = 1}) {
  const k = scale, strip = Math.round(STRIP * k), tall = Math.round((CHIP + 2 * SHADOW) * k);
  const middle = page.y + page.height / 2;
  const chip = {x: side === 'right' ? page.x + page.width - strip : page.x, y: Math.round(middle - tall / 2), width: strip, height: tall};
  const width = Math.min(LIST_WIDTH, Math.max(160, (page.width / k) - (REST + CHIP + LIST_GAP) - REST - 2 * SHADOW)), height = LIST_PAD * 2 + ROW * rows;
  const margin = SHADOW * k, listW = Math.round(width * k), listH = Math.round(height * k);
  const lx = side === 'right' ? page.x + page.width - Math.round((REST + CHIP + LIST_GAP) * k) - listW : page.x + Math.round((REST + CHIP + LIST_GAP) * k);
  const ly = clamp(Math.round(middle - listH / 2), page.y + Math.round(EDGE * k), Math.max(page.y + Math.round(EDGE * k), page.y + page.height - listH - Math.round(EDGE * k)));
  return {chip, list: {x: lx - margin, y: ly - margin, width: listW + 2 * margin, height: listH + 2 * margin}};
}

/** A history entry's address for a row: no scheme, no www, no bare slash. */
function rowAddress(url) {
  try { const u = new URL(url); return (u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname) + u.search).slice(0, 200); } catch { return String(url || '').slice(0, 200); }
}

/** The earlier (back) or later (forward) pages of a web page's own history, nearest first; null unless every row is a website. Pure. */
function historyRows(entries, active, direction, limit = MAX_ROWS) {
  if (!Array.isArray(entries) || !Number.isInteger(active) || active < 0 || active >= entries.length) return null;
  const step = direction === 'back' ? -1 : 1, rows = [];
  for (let i = active + step; i >= 0 && i < entries.length && rows.length < limit; i += step) {
    const entry = entries[i];
    if (!entry || !/^https?:\/\//i.test(entry.url || '')) break;
    rows.push({index: i, steps: Math.abs(i - active), title: String(entry.title || '').slice(0, 300), url: entry.url, address: rowAddress(entry.url)});
  }
  return rows;
}

/**
 * The arrow and the list. Dependencies (all of the window it belongs to): WebContentsView and getWindow(); pageAt(x, y) → {tabId, bounds,
 * contents} for the website under a window point, or null; cursor() the pointer in window pixels (the fallback for a point that misses); pageOf(tabId) the same by tab; canGo(tabId, direction); history(tabId, direction) → {rows} for the held list
 * (or null); navigate(tabId, direction, row) (row null: one step); icons(rows, tabId) → {host: dataURL}; enabled() (the setting); blocked()
 * (a menu, a card, a closing window); isDark(), motion() ('premium' | 'fast' | 'off'), uiScale(), tokens() (the interface's popup colours).
 */
function createSwipeNav(deps) {
  const {WebContentsView, getWindow} = deps;
  const now = deps.now || Date.now, after = deps.after || ((fn, ms) => setTimeout(fn, ms)), clear = deps.clear || (timer => clearTimeout(timer));
  const views = {chip: null, list: null};   // role -> {view, ready, queue}
  let gesture = null, facts = null, scale = 1, idleTimer = null, exitTimer = null, visible = {chip: false, list: false}, listed = null;

  const scaleNow = () => Number(deps.uiScale?.()) || 1;
  const live = role => { const slot = views[role]; return slot && !slot.view.webContents.isDestroyed() ? slot : null; };

  function prepare(role) {
    clear(idleTimer); idleTimer = after(destroy, IDLE_MS); idleTimer?.unref?.();
    if (live(role)) return views[role];
    const win = getWindow();
    if (!win || win.isDestroyed()) return null;
    scale = scaleNow();
    const view = new WebContentsView({webPreferences: {preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, partition: 'acira-swipe-nav', zoomFactor: scale}});
    view.setBackgroundColor?.('#00000000'); view.setBounds?.({x: 0, y: 0, width: Math.round(STRIP * scale), height: Math.round((CHIP + 2 * SHADOW) * scale)}); view.setVisible?.(false);
    const slot = {view, ready: false, queue: []};
    views[role] = slot;
    const wc = view.webContents;
    wc.setZoomFactor?.(scale);
    wc.ipc.on('acira:swipe-nav', (_event, message) => {
      if (views[role] !== slot || message !== 'ready') return;
      wc.setZoomFactor?.(scale);   // Chromium restores the zoom it kept for this origin as the page loads
      slot.ready = true;
      for (const item of slot.queue.splice(0)) try { wc.send('acira:swipe-nav-state', item); } catch { /* a closed view */ }
    });
    wc.setWindowOpenHandler?.(() => ({action: 'deny'}));
    wc.on?.('will-navigate', event => event.preventDefault());
    try { win.contentView.addChildView(view); } catch { /* the window is closing */ }
    wc.loadFile(FILE, {query: {role}}).catch(() => {});
    return slot;
  }
  function destroy() {
    clear(idleTimer); clear(exitTimer); idleTimer = exitTimer = null; visible = {chip: false, list: false};
    for (const role of Object.keys(views)) {
      const slot = views[role]; views[role] = null;
      if (!slot) continue;
      try { getWindow()?.contentView.removeChildView(slot.view); } catch { /* gone */ }
      try { if (!slot.view.webContents.isDestroyed()) slot.view.webContents.close(); } catch { /* gone */ }
    }
  }
  function send(role, message) {
    const slot = live(role);
    if (!slot) return;
    if (!slot.ready) { if (message.type === 'progress') { const last = slot.queue[slot.queue.length - 1]; if (last?.type === 'progress') { slot.queue[slot.queue.length - 1] = message; return; } } slot.queue.push(message); return; }
    try { slot.view.webContents.send('acira:swipe-nav-state', message); } catch { /* a closed view */ }
  }
  // The look: dark or light, the motion, and the interface's own popup colours (--overlay, --text, --muted, --menu-hover, --float-shadow), so the arrow and the list are the same surface as a menu.
  const common = () => { let tokens = null; try { tokens = deps.tokens?.() || null; } catch { /* the page has its own */ } return {dark: deps.isDark?.() !== false, motion: deps.motion?.() || 'premium', tokens}; };
  function show(role, bounds) {
    const slot = live(role);
    if (!slot) return;
    slot.view.setBounds(bounds);
    const win = getWindow();
    try { win?.contentView.addChildView(slot.view); } catch { /* the window is closing */ }
    slot.view.setVisible?.(true); visible[role] = true;
  }
  function hideView(role) {
    const slot = live(role);
    visible[role] = false;
    if (slot) try { slot.view.setVisible?.(false); } catch { /* gone */ }
  }
  /** Every effect of the gesture ends here. `leave` says how the views go: the arrow sinks back (cancel) or is spent (commit). */
  function finish(leave) {
    clear(exitTimer); exitTimer = null;
    if (gesture) try { deps.follow?.(gesture.tabId, false); } catch { /* the page went away */ }
    for (const role of ['chip', 'list']) if (visible[role]) send(role, {type: 'leave', leave, ...common()});
    const wait = deps.motion?.() === 'off' ? 0 : EXIT_MS, run = () => { exitTimer = null; hideView('chip'); hideView('list'); };
    if (wait) { exitTimer = after(run, wait); exitTimer?.unref?.(); } else run();
  }

  const tracker = createSwipeTracker({
    now, after, clear, config: deps.config,
    enabled: () => Boolean(deps.enabled?.()) && !deps.blocked?.(),
    begin: sample => {
      // The point the monitor read from the event; where the pointer is, when that misses every page (AppKit sends a scroll to the view under the pointer).
      // A Windows / Linux sample names its tab (the page's own preload sent it); a Mac sample has only a point.
      let page = sample.tabId ? deps.pageOf?.(sample.tabId) : deps.pageAt?.(sample.x, sample.y);
      if (!page && !sample.tabId) { const pointer = deps.cursor?.(); if (pointer) page = deps.pageAt?.(pointer.x, pointer.y); }
      if (!page) return false;
      facts = facts && facts.tabId === page.tabId ? facts : null;
      gesture = {tabId: page.tabId, startedAt: now()}; listed = null;
      return true;
    },
    canGo: direction => Boolean(gesture) && Boolean(deps.canGo?.(gesture.tabId, direction)),
    verdict: direction => {
      if (!gesture || !facts || facts.tabId !== gesture.tabId) return 'wait';
      // The page's snapshot is about the physical way the wheel went (toward the left edge or the right one); in a right-to-left interface on Windows / Linux Back is the other way (deps.rtl is never given on a Mac).
      const physical = deps.rtl?.() ? (direction === 'back' ? 'forward' : 'back') : direction;
      if (now() - facts.at > FACTS_FRESH_MS || facts.toward !== (physical === 'back' ? -1 : 1)) return 'wait';
      return pageCanScroll(facts, physical) ? 'blocked' : 'go';
    },
    rows: direction => { listed = gesture ? deps.history?.(gesture.tabId, direction) : null; return listed?.rows?.length || 0; },
    emit: effect => {
      if (effect.type !== 'progress') try { deps.log?.({k: 'e', e: effect.type, direction: effect.direction, steps: effect.steps, index: effect.index, count: effect.count, on: effect.on}); } catch { /* ignored */ }
      if (!gesture && effect.type !== 'cancel') return;
      if (effect.type === 'start') {
        const page = deps.pageOf?.(gesture.tabId);
        if (!page) { tracker.abort(); return; }
        const mirrored = Boolean(deps.rtl?.());   // Windows / Linux, a right-to-left interface: Chromium swaps Back and Forward (gesture_nav_simple.cc); a Mac never gets deps.rtl
        gesture.page = page; gesture.side = (effect.direction === 'back') !== mirrored ? 'left' : 'right'; gesture.glyph = mirrored ? ((effect.direction === 'back') ? 'fwd' : 'back') : null;
        try { deps.follow?.(gesture.tabId, true); } catch { /* the page went away */ }   // Windows / Linux: the page's preload now also sends its vertical wheel events (the list's rows)
        if (!prepare('chip')) return;
        clear(exitTimer); exitTimer = null;
        const placed = swipePlacement({page: page.bounds, side: gesture.side, scale: scaleNow()});
        show('chip', placed.chip);
        send('chip', {type: 'show', side: gesture.side, ...(gesture.glyph ? {glyph: gesture.glyph} : {}), ...common()});
      } else if (effect.type === 'progress') send('chip', effect.velocity === undefined ? {type: 'progress', progress: effect.progress} : {type: 'progress', progress: effect.progress, velocity: effect.velocity});
      else if (effect.type === 'armed') send('chip', {type: 'armed', on: effect.on});
      else if (effect.type === 'warm') { if (deps.history?.(gesture.tabId, tracker.direction)?.rows?.length >= 2) prepare('list'); }
      else if (effect.type === 'list') {
        if (!effect.open) { send('list', {type: 'leave', leave: 'cancel', ...common()}); after(() => hideView('list'), deps.motion?.() === 'off' ? 0 : EXIT_MS); return; }
        const slot = prepare('list');
        if (!slot || !listed?.rows?.length) return;
        const rows = listed.rows.slice(0, effect.count).map(row => ({...row}));
        const icons = deps.icons?.(rows, gesture.tabId) || {};
        for (const row of rows) { try { row.icon = icons[new URL(row.url).hostname.replace(/^www\./, '').toLowerCase()] || ''; } catch { row.icon = ''; } }
        const placed = swipePlacement({page: gesture.page.bounds, side: gesture.side, rows: rows.length, scale: scaleNow()});
        show('list', placed.list);
        send('list', {type: 'list', side: gesture.side, rows: rows.map(({title, address, icon}) => ({title, address, icon})), selected: 0, ...common()});
      } else if (effect.type === 'select') send('list', {type: 'select', index: effect.index});
      else if (effect.type === 'commit') {
        const tab = gesture.tabId, row = effect.steps > 1 ? listed?.rows?.[effect.steps - 1] || null : null;
        finish('commit');
        try { deps.navigate?.(tab, effect.direction, row); } catch { /* the tab went away */ }
      } else if (effect.type === 'cancel') finish('cancel');
    },
  });

  // Over the sidebar's body instead of a page (Arc, Zen): a sideways swipe goes to the previous (back) or next (forward) workspace, once per
  // gesture, with the same threshold, the same natural direction and the same rule that up-and-down is the list's own scroll. Nothing is drawn:
  // the workspace switch has its own motion. Which part of the window is under the pointer is asked of the interface (deps.sidebar.zoneAt) when
  // the fingers land; the gesture waits for the answer the way a page swipe waits for the page's scroll facts.
  let side = null;
  if (deps.sidebar) {
    let zone = null, asked = 0;
    // 14.11 prototype (the team, 17 Dec: the sidebar follows the fingers): with `deps.sidebar.follow` the interface is told the swipe as it goes, so the
    // workspace's title and tab list move with the fingers, the next or previous workspace's beside them like pages, and at the first or last workspace
    // they stretch on a rubber band (the tracker then runs there too, and its end only springs back: nothing past the ends, as before). Distances go in
    // the interface's own pixels; `sign` is the way the content moves on screen (1: to the right), `step` the workspace it goes to (-1 the one before).
    const pager = deps.sidebarFollow || deps.sidebar, follow = typeof pager.follow === 'function';   // main hands the follower over beside `sidebar` (deps.sidebarFollow)
    let base = 0, speedPx = 0;
    const say = message => { try { pager.follow(message); } catch { /* the interface is going */ } };
    const px = value => (Number(value) || 0) / (Number(pager.scale?.()) || 1);
    side = createSwipeTracker({
      now, after, clear, config: deps.config, moves: follow,
      enabled: () => Boolean(deps.enabled?.()) && !deps.blocked?.(),
      begin: sample => {
        if (deps.pageAt?.(sample.x, sample.y)) return false;
        zone = null; const mine = ++asked;
        const answer = value => { if (mine !== asked) return; zone = value === 'sidebar' ? 'sidebar' : 'other'; side.factsChanged(); };
        Promise.resolve().then(() => deps.sidebar.zoneAt(sample.x, sample.y)).then(answer, () => answer('other'));
        return true;
      },
      canGo: direction => Boolean(deps.sidebar.canStep?.(direction === 'back' ? -1 : 1)) || (follow && Number(pager.count?.()) > 1),
      verdict: () => (zone === null ? 'wait' : zone === 'sidebar' ? 'go' : 'blocked'),
      rows: () => 0,
      emit: effect => {
        if (follow) {
          if (effect.type === 'start') {
            const step = effect.direction === 'back' ? -1 : 1, sign = (effect.direction === 'back') !== Boolean(deps.rtl?.()) ? 1 : -1;
            base = Number(effect.along) || 0; speedPx = 0;
            say({phase: 'start', step, sign, neighbour: Boolean(deps.sidebar.canStep?.(step))});
          } else if (effect.type === 'move') { speedPx = px(effect.velocity); say({phase: 'move', distance: px(effect.along - base), velocity: speedPx}); }
          else if (effect.type === 'cancel') say({phase: 'cancel'});
        }
        if (effect.type === 'commit') {
          const step = effect.direction === 'back' ? -1 : 1, can = Boolean(deps.sidebar.canStep?.(step));
          if (follow) say(can ? {phase: 'commit', step, velocity: speedPx} : {phase: 'cancel'});   // told first: the switch that follows lands in the pager, not in its own motion
          if (!follow || can) { try { deps.sidebar.step(step); } catch { /* the window is closing */ } }
        }
      },
    });
  }

  // Windows and Linux: the wheel events of a page (or of the sidebar's interface view) and the lift markers go through one rebuilt-phases module each
  // (touchpad-phases.cjs) and feed the same trackers. Nothing here runs on a Mac, whose samples come from the native monitor.
  const adapters = new Map();
  let flingSeen = false;   // Linux: a fling start has been heard in this window, so there is a touchpad (only one makes it: touchpad-phases.cjs). Until then nothing is drawn.
  const adapterFor = (source, key) => {
    const id = source + ':' + key;
    let adapter = adapters.get(id);
    if (adapter) return adapter;
    const target = source === 'page' ? tracker : source === 'interface' ? side : null;
    if (!target) return null;
    adapter = createTouchpadPhases({
      now, after, clear, coastDetect: deps.platform === 'win32', flingVelocity: TOUCHPAD_FLING,
      // Real touchpads only (touchpad-phases.cjs): Windows reads Chromium's precision-touchpad signature in each wheel event; Linux takes only a fling start as a lift, and waits for the first one.
      signature: deps.platform === 'win32', legacy: deps.platform === 'win32', flingOnly: deps.platform === 'linux', notchQuantum: deps.platform === 'linux' ? LINUX_NOTCH : undefined, touchpadSeen: deps.platform === 'linux' ? () => flingSeen : undefined,
      rtl: () => Boolean(deps.rtl?.()),
      emit: sample => {
        const out = source === 'page' ? {...sample, tabId: key} : {...sample};
        if (out.phase === 'began') out.tune = touchpadTune(deps.displaySize?.(), out.road === 'wheel-message');
        target.feed(out);
      },
      snapshot: () => target.snapshot,
      alive: () => target.state !== 'idle' && target.state !== 'off',
    });
    adapters.set(id, adapter);
    return adapter;
  };
  const webReady = () => Boolean(deps.enabled?.()) && !deps.blocked?.();
  const logWheel = (source, wheel) => { try { deps.log?.({k: 'w', s: source === 'page' ? 'p' : 'i', dx: wheel?.dx, dy: wheel?.dy, m: wheel?.mods ? 1 : 0, d: wheel?.mode, wd: wheel?.wheelDeltaX ?? undefined, z: wheel?.zoom ?? undefined}); } catch { /* a log never breaks the swipe */ } };
  /** One wheel event of a page ('page', key = the tab's id) or of the interface ('interface'): {t, dx, dy, x, y, mods, mode}. */
  const webWheel = (source, key, wheel) => {
    try {
      logWheel(source, wheel);                                                           // only when ACIRA_TOUCHPAD_LOG=1 gave main a log: numbers, never page data
      const adapter = adapterFor(source, String(key));
      if (!adapter) return;
      if (!webReady()) { adapter.abort(); return; }
      adapter.wheel(wheel);
    } catch { /* a bad message never breaks scrolling: it is only read */ }
  };
  /** The type of an input event Chromium reported for that page or the interface (`input-event` in main). */
  const webMarker = (source, key, type) => {
    if (type !== 'gestureFlingStart' && type !== 'gestureFlingCancel' && type !== 'gestureScrollEnd') return;   // the only types that matter; every mouse move passes through here
    try { deps.log?.({k: 'm', s: source === 'page' ? 'p' : 'i', type}); } catch { /* ignored */ }
    if (!webReady()) return;                                                            // the setting is off: nothing is learned or acted on
    if (type === 'gestureFlingStart') flingSeen = true;
    try { adapterFor(source, String(key))?.marker(type); } catch { /* ignored */ }   // made on the first marker too: an ordinary touchpad scroll teaches the machine that it sends lift markers
  };

  return {
    webWheel, webMarker,
    /** One native scroll sample (see decodeSample): a page's history, or over the sidebar the workspaces. */
    sample: raw => { try { tracker.feed(raw); } catch { tracker.abort(); } if (side) try { side.feed(raw); } catch { side.abort(); } },
    /** The page's scroll snapshot for the wheel it just saw: {toward, prevented, chain} from the page of `tabId`. */
    facts: (tabId, payload) => {
      if (!payload || typeof payload !== 'object' || (payload.toward !== -1 && payload.toward !== 1) || !Array.isArray(payload.chain) || payload.chain.length > 32) return;
      facts = {tabId, at: now(), toward: payload.toward, prevented: payload.prevented === true, chain: payload.chain.map(node => ({scrolls: node?.scrolls === true, left: Number(node?.left) || 0, max: Number(node?.max) || 0, rtl: node?.rtl === true, behavior: ['auto', 'contain', 'none'].includes(node?.behavior) ? node.behavior : 'auto'}))};
      tracker.factsChanged();
    },
    /** After every committed action: another tab in front, or this one gone, ends the gesture. */
    onState: (previous, next) => {
      for (const id of [...adapters.keys()]) if (id.startsWith('page:') && !next.tabs.some(tab => tab.id === id.slice(5))) { adapters.get(id)?.abort(); adapters.delete(id); }
      if (!gesture) return;
      if ((previous && previous.activeTabId !== next.activeTabId) || !next.tabs.some(tab => tab.id === gesture.tabId)) tracker.abort();
      if (views.chip && scaleNow() !== scale) destroy();
    },
    /** The window's layout changed: the views stay above the page, or the gesture ends if a menu took the space. */
    relayout: () => {
      if (!visible.chip && !visible.list) return;
      if (deps.blocked?.()) { tracker.abort(); side?.abort(); return; }
      const win = getWindow();
      for (const role of ['chip', 'list']) if (visible[role] && live(role)) try { win.contentView.addChildView(views[role].view); } catch { /* gone */ }
    },
    abort: () => { tracker.abort(); side?.abort(); for (const adapter of adapters.values()) adapter.abort(); },
    dispose: destroy,
    get active() { return tracker.state !== 'idle' && tracker.state !== 'off'; },
    get tracker() { return tracker; },
    get sidebarTracker() { return side; },
    get views() { return {chip: live('chip')?.view.webContents || null, list: live('list')?.view.webContents || null}; },
  };
}

module.exports = {
  createSwipeTracker, createSwipeNav, pageCanScroll, swipeEnabled, webSwipeEnabled, touchpadTune, TOUCHPAD_START, TOUCHPAD_COMPLETE, TOUCHPAD_COMPLETE_MAX, TOUCHPAD_RATIO, TOUCHPAD_FLING, decodeSample, phaseName, swipePlacement, historyRows, rowAddress,
  COMMIT, ENGAGE, HOLD_MS, WARM_MS, ROW_STEP, FACTS_MS, FACTS_FRESH_MS, COAST_MS, NOISE, MAX_ROWS, VELOCITY_MS, LIFT_VELOCITY_MS, LIFT_SAMPLES, LIFT_SPAN_MS, RESTING_MS, FLING, COAST_SLOW, COAST_SLOW_REACH, STRIP, CHIP, SHADOW, REST, LIST_GAP, LIST_WIDTH, ROW,
};
