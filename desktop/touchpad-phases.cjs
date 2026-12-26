'use strict';
// The two-finger swipe on Windows and Linux: begin / changed / ended rebuilt from what Electron lets JavaScript see.
//
// macOS tells the swipe when the fingers land, move and lift (NSEvent phases, read by a native monitor). Electron 45 shows JavaScript no phase, no
// momentum and no "precise" flag for a touchpad scroll on the other two systems, and Chromium's own history swipe is switched off in Electron
// (CanOverscrollContent() is false). What is visible:
//   - the page's DOM `wheel` events: the deltas, small and frequent for a touchpad (page preload, in DIP);
//   - the types of the input events Chromium reports for the page (`input-event` in main): `gestureFlingStart` is the fingers lifting on Linux (X11
//     scroll with zero offsets, Wayland axis_stop; the fling controller filters it, but observers are still told), `gestureScrollEnd` is the end of
//     a scroll: on Windows (Direct Manipulation) the lift without inertia, and after the inertia the end of the coast.
// This module turns those into the same samples the Mac monitor makes, for the same tracker (createSwipeTracker in swipe-nav.cjs). It is made to
// be safe by construction: it acts only on a sequence it fully recognises and does NOTHING otherwise, so the worst case is "no swipe", never a
// wrong navigation, a double step or a broken scroll (it never touches the page's own scrolling at all):
//   1. A swipe is recognised only from a smooth touchpad-like stream: PROBE_EVENTS plain wheel events close together, none notch-sized, one
//      direction, not all the same size. A mouse wheel, a tilt wheel (about 100 px a click), a slow wheel, Shift/Ctrl/Alt/Meta + wheel and a
//      touchscreen pan (no wheel events at all) never start one.
//      Windows (14.11): a probe with a step that only a precision touchpad makes (signatureProof, below) needs only the one direction, whatever its
//      sizes: Direct Manipulation reports once per display frame, so on a 60 Hz screen an ordinary swipe's steps are notch-sized.
//   2. It commits only on a lift it can see: a lift marker, or (Windows only, whose inertia has no marker until the coast ends) a coast that
//      is clearly the fingers' deceleration once the swipe is worth completing.
//   3. With the arrow showing and no lift seen after a quiet gap it CANCELS. The hold-for-list only waits when this machine has shown that it
//      sends lift markers.
//   4. One step: after a commit or a cancel everything is ignored until the wheel has been quiet for a moment (the coast), so there is no step from
//      inertia and no double step.
//
// REAL TOUCHPADS ONLY (beta 14.7, when the setting went on by default). The shape of a stream cannot tell a touchpad from a mouse with a high-resolution horizontal wheel (a thumb wheel), which
// scrolls in small, uneven steps. Electron drops Chromium's "precise" flag (its input-event for a wheel is {type, modifiers}), so each system gets a test that follows from how Chromium
// 156.0.8078.75 builds the events, and each fails CLOSED (no swipe):
//   Windows (`signature`): a precision touchpad arrives through Direct Manipulation as a ui::ScrollEvent in whole DIP, whose wheel ticks are delta / 120 (ui/events/blink/web_input_event.cc), so the
//     page sees wheelDeltaX == deltaX, cut to a whole number (blink wheel_event.cc: ticks * 120), and deltaX * page zoom a whole number. Every mouse wheel, tilt wheel, thumb wheel and non-precision
//     touchpad arrives as WM_MOUSEHWHEEL (web_input_event_builders_win.cc): ticks = delta / 120 but deltaX = ticks * characters-per-notch * 100 / 3, so wheelDeltaX is 3.6 / characters times deltaX
//     (1.2 times at Windows' default of 3), never equal. That test refuses an ordinary wheel at once. What PROVES a touchpad is arithmetic: a wheel's step is raw * characters * 5 / 18 DIP, so whenever it
//     is a whole number it is a multiple of 5 (18 shares no factor with 5), whatever the raw step, the setting or the zoom. A swipe completes only if one of its steps was a whole number of DIP that is
//     NOT a multiple of 5: no mouse wheel can make one. tests/touchpad-real-only.test.cjs runs every raw wheel step Chromium can build, at every setting, zoom and scale, through this.
//     14.9: a stream this refuses (a touchpad without the precision driver sends wheel messages) may still drive the swipe by the wheel-message road, by stricter
//     rules and at a named price (LEGACY_* below).
//   Linux (`flingOnly`, `touchpadSeen`): only a touchpad-class device makes gestureFlingStart (X11: only an XInput touchpad's scroll becomes kScroll, whose zero-offset end is the fling start,
//     ui/events/x; Wayland: wl_pointer.axis_stop, which libinput compositors send for finger and continuous sources, never a wheel). A mouse wheel only ever ends with the gestureScrollEnd Chromium
//     makes up itself (MouseWheelPhaseHandler), so that is NOT a lift on Linux, and nothing is drawn at all until this window has heard a fling start: with only a mouse, never.
// Pure: time is injected, nothing here touches Electron.

/** A smooth stream: this many plain wheel events, each at most GAP_MS after the one before, within SPAN_MS of the first. */
const PROBE_EVENTS = 4, GAP_MS = 40, SPAN_MS = 160;
/** Windows: a probe with no step that proves a touchpad (signatureProof) may wait up to this many events for one (14.11). */
const PROBE_MAX = 8;
/** A single wheel event this large (DIP) is a notch of a mouse wheel or a tilt wheel (about 100 px), not a touchpad; identical events this large too. */
const NOTCH = 40, SAME_SIZE = 20;
/**
 * Linux (`notchQuantum`, 14.10, a Linux tester: "swipe gestures do not work"): the 40 DIP rule above refused nearly every real swipe there. On Wayland the engine hands
 * the page a finger scroll 12 times the compositor's value (a libinput step of 3 arrives as 36, of 5 as 60: measured on sway, 15 Dec), so an ordinary swipe's
 * first steps are over 40 and the whole gesture was taken for a wheel. A wheel on Linux is told apart by its size instead: every notch arrives as exactly 120 DIP
 * (X11 buttons 6 and 7, and Wayland's wheel source, measured the same day), so a probe whose steps are ALL whole multiples of LINUX_NOTCH is a wheel. A finger's
 * steps are multiples of 12 and almost never all multiples of 120. Nothing here can complete a swipe on Linux: only a fling start (fingers lifting) does.
 */
const LINUX_NOTCH = 120, NOTCH_SLACK = .02;
const wholeNotches = (dx, quantum) => { const n = Math.abs(dx) / quantum; return n >= 1 - NOTCH_SLACK && Math.abs(n - Math.round(n)) <= NOTCH_SLACK; };
/** Quiet this long with no event and no lift seen: the swipe is cancelled, or (armed, lift markers known) the fingers are resting for the list. */
const QUIET_MS = 250;
/** After a lift or a cancel the stream (inertia) is ignored until this quiet. */
const COAST_QUIET_MS = 150;
/** A lift marker waits this long for the last wheel events (a different process sends them) to land first. A lift read from the coast itself (Windows,
 * below) has no marker to race: once the swipe is proven a precision touchpad's it lifts at once (14.11), as it would 30 ms later. */
const LIFT_DELAY_MS = 30;
/** The list may stay open this long without a lift being seen; then it is let go (never committed). */
const HOLD_CAP_MS = 8000;
/** A `gestureScrollEnd` this soon after a wheel event of a recognised swipe counts as the machine's lift marker. */
const LEARN_MS = 400;
/** Windows signature: the float noise allowed (it is well under 1/18, the closest a mouse wheel's step that is not whole can come to a whole DIP), and the quantum every whole mouse step is a multiple of. */
const SIGNATURE_SLACK = .02, MOUSE_QUANTUM = 5;
/** Windows coast: this many wheel events in a row that only shrink, the last at most this fraction of the strongest. */
const COAST_EVENTS = 5, COAST_RATIO = .6, COAST_MIN_PEAK = 8;
/**
 * Windows, the speed at the lift (14.9, a laptop's recording: three quick forward swipes cancelled). Direct Manipulation plays the inertia as more
 * wheel events and reports gestureScrollEnd only once it has died out, so the speed of the last few events is the coast's last crawl (25 to 60 DIP/s
 * in that recording, for swipes of 1700 to 2300 DIP/s), and a quick short swipe never counted as a flick. The fingers' speed is instead the swipe's
 * fastest GLIDE_WINDOW_MS (its distance in that window over the window), taken only when a glide follows it: at least GLIDE_MIN_EVENTS events over at
 * least GLIDE_MIN_MS, one direction throughout (turning back is never a flick), no pause over GLIDE_GAP_MS (that recording ends one glide with a 97 ms one), and the last window slower than
 * GLIDE_SETTLE of the peak. Real inertia is not a clean decay (that recording has a bump and a 50 ms gap in it), hence the loose shape. A swipe
 * whose fingers rest on the pad before the lift has no such tail (the wheel goes quiet and the swipe is cancelled), and turning back cancels it.
 */
const GLIDE_MIN_EVENTS = 8, GLIDE_MIN_MS = 100, GLIDE_WINDOW_MS = 50, GLIDE_GAP_MS = 120, GLIDE_SETTLE = .5, TRAIL_MAX = 400;
/**
 * Windows, the WHEEL-MESSAGE road (14.9, a tester's ASUS laptop: "the swipe gestures dont work at all"). A touchpad without the Windows precision driver
 * (ASUS Smart Gesture, ELAN and Synaptics legacy drivers) sends its sideways scrolling as WM_MOUSEHWHEEL, in 120-unit notches or small steps, which
 * Chromium builds exactly like a mouse's sideways wheel, so the signature above refuses it. It drives the same swipe, by stricter rules:
 *   - a stream: LEGACY_EVENTS sideways events in one direction, each within LEGACY_LIFT_MS of the one before, horizontal only (any vertical scroll ends it);
 *   - a hand's, not a held key's: a run of identical steps at an even pace is a tilt wheel held down or a notch wheel spun steadily, and is refused;
 *   - it completes only past the swipe's whole distance, and only once the stream has ended (LEGACY_LIFT_MS with no event): no fling, no coast, no hold;
 *   - turning back, Shift/Ctrl/Alt/Meta, a line or page wheel, or a vertical scroll before the end cancels it. Chromium's own scroll-end markers are not
 *     used (it makes them up for every mouse wheel).
 * What it cannot tell apart: a mouse's sideways thumb wheel (or a free-spinning sideways wheel), turned in one go past the whole distance over a page that
 * cannot scroll sideways and then stopped, goes back a page too. Settings > Tabs turns the swipe off.
 */
const LEGACY_EVENTS = 5, LEGACY_LIFT_MS = 180, LEGACY_SAME_SIZE = 1.15, LEGACY_EVEN_PACE = 1.6, LEGACY_EVEN_MS = 15;

const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Windows: could this wheel event be a precision touchpad's (above)? `dx` is the page's deltaX in DIP, `zoom` the page's zoom factor, `wheelDeltaX` the DOM's own. A sideways event only. */
function touchpadSignature({dx, wheelDeltaX, zoom}) {
  const dip = num(dx), wd = num(wheelDeltaX), z = num(zoom);
  if (dip === null || wd === null || z === null || !(z > 0)) return false;
  if (Math.abs(dip - Math.round(dip)) > SIGNATURE_SLACK) return false;          // Direct Manipulation scrolls by whole DIP
  if (wd !== 0 && Math.sign(wd) === Math.sign(dip)) return false;               // the DOM's wheelDelta runs the other way from its delta
  const css = Math.abs(dip) / z, ticks = Math.abs(wd);
  return ticks <= css + SIGNATURE_SLACK && ticks >= css - 1 - SIGNATURE_SLACK;
}
/** A step (already past touchpadSignature, so a whole number of DIP) that no mouse wheel can make. */
const signatureProof = ({dx}) => Math.round(Math.abs(dx)) % MOUSE_QUANTUM !== 0;

/**
 * `opts`: now(), after(fn, ms), clear(timer) (time), emit(sample) (a tracker sample: {phase, momentum, dx, dy, x, y, natural, velocity?}),
 * snapshot() (the tracker's {armed, progress}, to know whether a swipe is worth completing), alive() (is the tracker still following this swipe),
 * coastDetect (Windows only), notchQuantum (Linux: a wheel's notch in DIP, LINUX_NOTCH above, in place of the NOTCH limit), signature (Windows: only a precision touchpad's events, above), legacy (Windows: the wheel-message road, LEGACY_* above), flingOnly (Linux: only a fling start is a lift), touchpadSeen() (Linux: has this window heard a
 * fling start; false = nothing starts). Wheel events: wheel({t, dx, dy, x, y, mods, mode, wheelDeltaX, zoom}) with the DOM deltas in DIP (positive dx = scroll right), `t` the
 * event's time in ms, `mods` true when Shift/Ctrl/Alt/Meta is down, `mode` the deltaMode; `wheelDeltaX` (the DOM's own, CSS px) and `zoom` are read only with `signature`.
 * Markers: marker(type) with an `input-event` type.
 */
function createTouchpadPhases(opts = {}) {
  const now = opts.now || Date.now, after = opts.after || ((fn, ms) => setTimeout(fn, ms)), clear = opts.clear || (timer => clearTimeout(timer));
  const emit = sample => { try { opts.emit?.(sample); } catch { /* a sample that fails never breaks the stream */ } };
  const snapshot = () => { try { return opts.snapshot?.() || {}; } catch { return {}; } };
  const alive = () => { try { return opts.alive ? Boolean(opts.alive()) : true; } catch { return false; } };

  let state = 'idle';           // idle | probing | active | coast | refused | legacyProbe | legacy (the wheel-message road, Windows: LEGACY_* above)
  let probe = [], history = [], lastAt = null, lastX = 0, lastY = 0, peak = 0;
  let quiet = null, lift = null, cap = null, learned = false, holding = false, proven = false;   // proven (Windows): one step of this swipe was one no mouse wheel can make
  const touchpadKnown = () => { try { return opts.touchpadSeen ? Boolean(opts.touchpadSeen()) : true; } catch { return false; } };

  const timers = () => { clear(quiet); clear(lift); clear(cap); quiet = lift = cap = null; };
  const toState = next => { state = next; if (next !== 'active') { timers(); holding = false; } if (next === 'idle' || next === 'coast' || next === 'refused') { probe = []; history = []; trail = []; peak = 0; } };

  // Content direction: positive dx = the content moves right = the swipe toward Back. The DOM's deltaX is the opposite (positive = scroll right).
  // In a right-to-left interface Back and Forward swap (Chromium: gesture_nav_simple.cc), so the sideways sign flips; the speed (a fling's velocity) flips with it.
  let flip = 1;
  // `t` (14.11): the wheel event's own time goes with its sample, so the tracker measures the fingers' speed from when the events happened, not from when IPC brought them.
  const sampleOf = (phase, w, extra) => ({phase, momentum: 'none', dx: -(w?.dx || 0) * flip, dy: -(w?.dy || 0), x: w?.x ?? lastX, y: w?.y ?? lastY, natural: false, ...(Number.isFinite(w?.t) ? {t: w.t} : {}), ...extra});
  const dominant = w => w.dx !== 0 && Math.abs(w.dx) > Math.abs(w.dy);
  const smooth = events => {
    if (events.some(e => Math.sign(e.dx) !== Math.sign(events[0].dx))) return false;   // not one direction
    // Windows (14.11, a tester: "the swipe does nothing at all"): a probe with a step no mouse wheel can make (signatureProof) is a precision touchpad's
    // whatever its sizes. Direct Manipulation reports once per display frame, so on a 60 Hz screen an ordinary swipe's steps are 40 to 90 DIP (the 14.9
    // laptop, 165 Hz, made 15 to 25) and the wheel-size rules below refused nearly every one. A mouse never has such a step, so for a mouse nothing changes.
    if (opts.signature && events.some(e => e.proof)) return true;
    if (opts.notchQuantum ? events.every(e => wholeNotches(e.dx, opts.notchQuantum)) : events.some(e => Math.abs(e.dx) >= NOTCH)) return false;   // notches of a wheel
    const sizes = events.map(e => Math.abs(e.dx));
    if (sizes.every(size => size === sizes[0]) && sizes[0] >= SAME_SIZE) return false; // identical big steps: a wheel
    return true;
  };
  /** The signed speed of the content's sideways movement (DIP per second) over some events, the fling's velocity. */
  const velocityOf = events => {
    if (events.length < 2) return 0;
    const span = events[events.length - 1].t - events[0].t;
    if (!(span > 0)) return 0;
    return events.slice(1).reduce((sum, e) => sum - e.dx, 0) / span * 1000;
  };
  let liftSpeed = null;      // a coast's lift was found after the fact: the speed is the fingers' own, from before the coast began
  let trail = [];            // every event of the active swipe (history keeps only the last few): where a glide began
  /** The fingers' speed (content direction, DIP/s) at the peak of a swipe whose stream ends in a glide (GLIDE_* above), or null when it does not. */
  const glideSpeed = () => {
    const n = trail.length;
    if (n < 2) return null;
    const sign = Math.sign(trail[0].dx);
    if (!sign || trail.some(e => Math.sign(e.dx) === -sign)) return null;          // one direction throughout
    // Distance in the GLIDE_WINDOW_MS ending at each event; the peak window ends at `top`.
    const windowAt = i => { let sum = 0; for (let j = i; j >= 0 && trail[i].t - trail[j].t < GLIDE_WINDOW_MS; j--) sum += Math.abs(trail[j].dx); return sum; };
    let top = 0, best = 0;
    for (let i = 0; i < n; i++) { const d = windowAt(i); if (d > best) { best = d; top = i; } }
    const tail = trail.slice(top);
    if (tail.length < GLIDE_MIN_EVENTS || trail[n - 1].t - trail[top].t < GLIDE_MIN_MS) return null;
    for (let i = 1; i < tail.length; i++) if (tail[i].t - tail[i - 1].t > GLIDE_GAP_MS) return null;
    if (windowAt(n - 1) > best * GLIDE_SETTLE) return null;                        // still fast at the end: not a glide out
    return -sign * best / GLIDE_WINDOW_MS * 1000;
  };
  const speedAlong = () => {
    if (liftSpeed !== null) return liftSpeed;
    const glide = opts.coastDetect ? glideSpeed() : null;
    return glide !== null ? glide : velocityOf(history.slice(-4));
  };

  function armQuiet() {
    clear(quiet);
    quiet = after(() => {
      quiet = null;
      if (state !== 'active' || lift) return;
      const snap = snapshot();
      if (snap.armed && learned && !holding) {
        // The fingers rest on the pad past the threshold (the list opens after the hold); only a lift marker may complete it. It never waits for ever.
        holding = true;
        cap = after(() => { cap = null; if (state === 'active') cancelNow(); }, HOLD_CAP_MS);
        return;
      }
      if (!holding) cancelNow();
    }, QUIET_MS);
  }
  function cancelNow() {
    if (state !== 'active' && state !== 'legacy') return;
    emit(sampleOf('cancelled'));
    toState('coast');
  }
  function liftNow() {
    lift = null;
    if (state !== 'active') return;
    if (opts.signature && !proven) { liftSpeed = null; cancelNow(); return; }    // not enough to say touchpad: never a navigation
    emit(sampleOf('ended', null, {velocity: speedAlong() * flip}));
    liftSpeed = null;
    toState('coast');
  }
  function scheduleLift() {
    if (state !== 'active' || lift) return;
    clear(quiet); quiet = null;
    lift = after(liftNow, LIFT_DELAY_MS);
  }
  function startActive(events) {
    flip = (() => { try { return opts.rtl?.() ? -1 : 1; } catch { return 1; } })();
    toState('active');
    history = []; trail = []; peak = 0; liftSpeed = null; proven = false;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      history.push(e); trail.push(e); peak = Math.max(peak, Math.abs(e.dx)); if (e.proof) proven = true;
      emit(sampleOf(i === 0 ? 'began' : 'changed', e));
      if (!alive()) { toState('coast'); return; }
    }
    armQuiet();
  }
  // ---------------------------------------------------------------- Windows, the wheel-message road (LEGACY_* above)
  /** A hand's stream, not a held tilt wheel or a steadily spun notch wheel: identical steps at an even pace are refused. */
  const handLike = events => {
    const sizes = events.map(e => Math.abs(e.dx)), gaps = events.slice(1).map((e, i) => e.t - events[i].t);
    const same = Math.max(...sizes) / Math.max(1e-6, Math.min(...sizes)) < LEGACY_SAME_SIZE;
    const low = Math.min(...gaps), high = Math.max(...gaps);
    const even = high - low < LEGACY_EVEN_MS || high / Math.max(1e-6, low) < LEGACY_EVEN_PACE;
    return !(same && even);
  };
  /** LEGACY_LIFT_MS with no event ends the stream: a probe that never became a swipe is dropped, a swipe is lifted (it completes only if past the whole distance). */
  function armLegacyQuiet() {
    clear(quiet);
    quiet = after(() => {
      quiet = null;
      if (state === 'legacyProbe') { toState('idle'); return; }
      if (state !== 'legacy') return;
      emit(sampleOf('ended', null, {velocity: 0}));                // no speed: the tracker completes only when armed (the whole distance), else lets go
      toState('coast');
    }, LEGACY_LIFT_MS);
  }
  /** Turned back, a vertical scroll, a modifier: the swipe is cancelled (never completed) and the stream ignored until it is quiet. */
  function legacyStop() { if (state === 'legacy') cancelNow(); else toState('coast'); }
  function legacyWheel(e) {
    if (e.dy !== 0 || !dominant(e)) { legacyStop(); return; }    // horizontal only
    if (state === 'idle') { probe = [e]; state = 'legacyProbe'; armLegacyQuiet(); return; }
    const last = state === 'legacyProbe' ? probe[probe.length - 1] : history[history.length - 1];
    if (last && (Math.sign(e.dx) !== Math.sign(last.dx) || e.t < last.t || e.t - last.t > LEGACY_LIFT_MS)) { legacyStop(); return; }
    if (state === 'legacyProbe') {
      probe.push(e); armLegacyQuiet();
      if (probe.length < LEGACY_EVENTS) return;
      if (!handLike(probe)) { toState('refused'); return; }
      const events = probe;
      flip = (() => { try { return opts.rtl?.() ? -1 : 1; } catch { return 1; } })();
      toState('legacy');
      history = []; peak = 0; liftSpeed = null;
      for (let i = 0; i < events.length; i++) {
        history.push(events[i]);
        emit(sampleOf(i === 0 ? 'began' : 'changed', events[i], i === 0 ? {road: 'wheel-message'} : undefined));   // the tracker keeps the whole distance for this road (touchpadTune)
        if (!alive()) { toState('coast'); return; }
      }
      armLegacyQuiet();
      return;
    }
    history.push(e); if (history.length > 12) history.shift();
    emit(sampleOf('changed', e));
    if (!alive()) { toState('coast'); return; }
    armLegacyQuiet();
  }

  /** Windows: a coast with no marker. Only when the swipe is worth completing (armed, or fast enough), five events in a row that only shrink. */
  function coastLooksLikeLift() {
    if (!opts.coastDetect || history.length < COAST_EVENTS) return false;
    const recent = history.slice(-COAST_EVENTS);
    for (let i = 1; i < recent.length; i++) {
      if (recent[i].t - recent[i - 1].t > GAP_MS) return false;
      if (Math.abs(recent[i].dx) > Math.abs(recent[i - 1].dx)) return false;
    }
    if (!(peak >= COAST_MIN_PEAK) || Math.abs(recent[recent.length - 1].dx) > peak * COAST_RATIO) return false;
    // The fingers' own speed is what the events had before the coast began (the first of the shrinking run and the three before it), not the decayed speed now.
    const before = history.slice(-(COAST_EVENTS + 3), -(COAST_EVENTS - 1));
    const speed = velocityOf(before.length >= 2 ? before : history.slice(-4)), snap = snapshot();
    const worth = Boolean(snap.armed) || (Number(snap.progress) > 0 && Number(opts.flingVelocity) > 0 && speed >= opts.flingVelocity);
    if (worth) liftSpeed = speed;
    return worth;
  }

  function wheel(w) {
    const at = now();
    const gap = lastAt === null ? Infinity : at - lastAt;
    lastAt = at;
    const dx = num(w?.dx), dy = num(w?.dy), t = num(w?.t);
    if (dx === null || dy === null || t === null) { if (state === 'active' || state === 'legacy') cancelNow(); else toState('refused'); return; }
    lastX = num(w.x) ?? lastX; lastY = num(w.y) ?? lastY;
    if (w.mods || w.mode) {                                    // Shift / Ctrl / Alt / Meta + wheel, or a line/page wheel: never a swipe
      if (state === 'active' || state === 'legacy') cancelNow(); else if (state !== 'coast') toState('refused');
      return;
    }
    if (state === 'coast' || state === 'refused') { if (gap < COAST_QUIET_MS) return; toState('idle'); }
    if (dx === 0 && dy === 0) return;
    const e = {t, dx, dy, x: lastX, y: lastY};
    if (state === 'legacyProbe' || state === 'legacy') { legacyWheel(e); return; }   // a wheel-message stream keeps its road to its end
    // Windows: every sideways step has to be one only a precision touchpad makes; one that is not ends the swipe, and the stream is not looked at again until it is quiet.
    if (opts.signature && dominant(e)) {
      const facts = {dx, wheelDeltaX: w.wheelDeltaX, zoom: w.zoom};
      if (!touchpadSignature(facts)) {
        if (state === 'active') cancelNow();                     // a precision touchpad's swipe that a wheel event interrupts is dropped
        else if (opts.legacy && state === 'idle') legacyWheel(e);  // the wheel-message road (LEGACY_* above)
        else if (state !== 'coast') toState('refused');
        return;
      }
      e.proof = signatureProof(facts);
    }

    if (state === 'idle') {
      if (!dominant(e) || !touchpadKnown()) return;
      probe = [e]; state = 'probing';
      return;
    }
    if (state === 'probing') {
      const prev = probe[probe.length - 1];
      if (!dominant(e) || e.t - prev.t > GAP_MS || e.t - probe[0].t > SPAN_MS || e.t < prev.t) {
        if (probe.length >= PROBE_EVENTS) { toState('refused'); return; }   // a probe that waited for proof (below) and broke off: refused, never begun again mid-stream
        probe = []; state = 'idle';
        if (dominant(e)) { probe = [e]; state = 'probing'; }
        return;
      }
      probe.push(e);
      if (probe.length < PROBE_EVENTS) return;
      if (smooth(probe)) startActive(probe);
      // Windows (14.11): a precision touchpad's first steps are all multiples of 5 about once in 600 swipes (a 60 Hz screen: 50, 35, 30, 15), and big ones fail the wheel-size
      // rules; it waits a few more steps for one that proves it. A mouse never makes one, so its stream is refused as before, a few events later.
      else if (opts.signature && probe.length < PROBE_MAX && probe.every(p => Math.sign(p.dx) === Math.sign(probe[0].dx))) return;
      else toState('refused');
      return;
    }
    if (state === 'active') {
      if (e.proof) proven = true;
      history.push(e); if (history.length > 12) history.shift();
      trail.push(e); if (trail.length > TRAIL_MAX) trail.shift();
      peak = Math.max(peak, Math.abs(e.dx));
      holding = false; clear(cap); cap = null;
      emit(sampleOf('changed', e));                              // also while a lift is pending: the last events of the fingers' phase (another process sends them) still count
      if (!alive()) { toState('coast'); return; }
      if (lift) return;
      // The coast told the lift and it is worth completing: the swipe's outcome is already settled (armed stays armed as the coast only adds distance, a flick's
      // speed is the fingers' from before it), so it lifts now; a stream not yet proven a precision touchpad's keeps the wait, in which a later step may prove it.
      if (coastLooksLikeLift()) { if (!opts.signature || proven) liftNow(); else scheduleLift(); return; }
      armQuiet();
    }
  }

  function marker(type) {
    const at = now();
    if (type === 'gestureFlingStart') {
      learned = true;                                           // only a touchpad makes one: this machine sends lift markers
      if (state === 'active') scheduleLift();
      else if (state === 'probing') { probe = []; state = 'idle'; }
      return;
    }
    if (type === 'gestureFlingCancel') { if (state === 'coast' || state === 'refused') toState('idle'); return; }   // fingers down: the coast is over
    if (type === 'gestureScrollEnd') {
      if (opts.flingOnly) return;                               // Linux: Chromium makes this one up for a mouse wheel too (a timer, or the pointer moving): it says nothing about fingers
      if (state === 'active') { if (lastAt !== null && at - lastAt <= LEARN_MS) learned = true; scheduleLift(); }
      else if (state === 'probing') { probe = []; state = 'idle'; }
    }
  }
  /** Something else took the screen (a menu, another tab, the window closing). */
  function abort() { if (state === 'active' || state === 'legacy') cancelNow(); else toState('idle'); }

  return {
    wheel, marker, abort,
    get state() { return state; },
    get learned() { return learned; },
  };
}

module.exports = {createTouchpadPhases, touchpadSignature, signatureProof, PROBE_MAX, LEGACY_EVENTS, LEGACY_LIFT_MS, LEGACY_SAME_SIZE, LEGACY_EVEN_PACE, LEGACY_EVEN_MS, SIGNATURE_SLACK, MOUSE_QUANTUM, PROBE_EVENTS, GAP_MS, SPAN_MS, NOTCH, LINUX_NOTCH, SAME_SIZE, QUIET_MS, COAST_QUIET_MS, LIFT_DELAY_MS, HOLD_CAP_MS, LEARN_MS, COAST_EVENTS, COAST_RATIO, COAST_MIN_PEAK, GLIDE_MIN_EVENTS, GLIDE_MIN_MS, GLIDE_WINDOW_MS, GLIDE_GAP_MS, GLIDE_SETTLE};
