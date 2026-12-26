'use strict';
// R3-68 Seamless: when does the toolbar (top edge) or the sidebar (left edge, or the right one when the sidebar stands there) show, and when does it go away again?
// The page is a native view stacked above the interface, so the interface never sees the pointer at the window's edge;
// main watches the cursor instead. All of the rules live here, in one pure state machine with no Electron imports and an
// injected clock, so every rule has a test (tests/edge-reveal.test.cjs). The poller at the bottom feeds it.
// Numbers: docs/launch/research/SEAMLESS_MODE_SPEC.md §4.2 to §4.4 (Zen's compact mode, measured, plus the fixes its users
// ask for: a dwell before it shows, holds, a grace that is never restarted by jitter, tolerance outside the window).

// R4-24 (founder: "the hot zone is too thin, I have to really edge my mouse, especially with multiple monitors"): the zones are
// wider inside the window, a pointer arriving fast or pushing against the edge needs less dwell, and a push that carries the
// pointer out across the left or top edge (onto a neighbouring monitor) still reveals when it stops just past the edge.
const EDGE = { top: 8, side: 6 };           // the zone inside the window along each edge, in DIPs (Zen keeps an 8px sliver)
// 14.9 (tester on Windows, 11 Dec, the founder: "critical": "the detection zone is too large to the point it is leaking into the web page"): the side's zone is the SLIM STRIP at the
// window's very edge, 6 DIPs (it was 10): exactly the frame Acira draws beside the page card, so no page content lies under it (6 / 7.5 / 9 physical px at 100 / 125 / 150 %). Where a
// page does reach the window's edge (`pageUnder`: full screen, a layout with no frame), only the last two columns are the zone (PUSH), never the page beyond them. The reach the
// founder asked for in R4-24 ("I have to really edge my mouse, especially with multiple monitors") is kept where it is needed, outside the window: the wall (a window at the desktop's
// edge shows on its last column at once) and, at an edge with another display beyond it, the push out and the bounce back (EXIT, BOUNCE). A window that floats on its display (the
// desktop beside it) has neither: going out to the desktop and coming back into the page to click something is not a request for the sidebar (`beyond`, below).
// 14.2 (D144): the side's plain waits are Fast's floors at every speed (Premium was 90 / 40); the pass simulation runs at Premium too. The top keeps 90 / 40.
const DWELL = { top: 90, side: 60 };        // resting in the zone this long shows the edge
const DWELL_PUSH = { top: 40, side: 30 };   // pressing against the edge (within 1px) or arriving fast means it
const PUSH = 1;
const APPROACH = 0.6;              // px/ms toward the edge on the way in: intent, so the shorter dwell applies
// (The poller's own look keeps measuring from the old 10-DIP reach: it looks every frame a little before the zone, and its arithmetic at CALM is written for it.)
const LOOK_SIDE = 10;
const INWARD = 3;                  // 14.9: DIPs of travel into the window during a side dwell: leaving the strip, not resting in it (the dwell starts again)
const SWEEP = 24;                  // px along the edge since the dwell began: a pass (scrolling, heading elsewhere), not a rest; the dwell restarts
const EXIT = { top: 100, side: 160 };       // a push out across the edge: how far past it the pointer may stop and still reveal
const EXIT_DWELL = 50;             // ... how long it must stay there (going on to the other monitor never reveals)
const EXIT_WINDOW = 700;           // ... and within how long of crossing
const EXIT_FROM = 120;             // the crossing counts when the last sample inside was this close to that edge
// R5 (founder, again: "I can't open the sidebar in Seamless", maximized, a second monitor on the left): a real flick to the edge
// overshoots far onto the neighbour, sees nothing, and comes straight back. Coming back in this close to the edge it left by,
// this soon after leaving, is the same intent as stopping at a wall: it reveals at once.
const BOUNCE = { top: 96, side: 96 };
const BOUNCE_WINDOW = 1200;
const GRACE = { top: 300, side: 200 };      // after leaving the revealed chrome (+ LEEWAY), before it hides
const KEY_GRACE = 400;             // after a keyboard reveal (Ctrl+L, a pin) lets go
const MIN_VISIBLE = 400;           // no show-then-vanish
const LOCKOUT = 250;               // no re-reveal right after a hide (a jittery pointer cannot make a flicker loop)
const LEEWAY = 8;                  // around the revealed chrome that still counts as on it
const OUTSIDE = 200;               // the pointer may wander this far outside the window it left (Zen: 200 sideways), ...
const OUTSIDE_CAP = 2500;          // ... for at most this long
// R8 (founder: "I come to the side to repeat the video and the sidebar opens, the YouTube controls get cooked"): the edge is also
// where pages put things to use (a seek bar, a slider, a link, text to select). When the page says the pointer is over one of
// them (`engaged`), a rest in the zone is not yet a request for the sidebar: it takes this long, or less when the pointer is
// pressed against the very edge (nothing a page draws is there, so that is the person asking). Over empty page it stays 90/40.
// Why 650: a click on a control that was just reached lands 150 to 450 ms after arriving, and a reveal covers the page
// (the pointer leaves it, a press goes to the sidebar), so the dwell has to outlast the click, not race it.
// 14.2 (D144): the side waits 500 at Premium (hover delays against accidental opening: 300-500 ms; report in the design notes). Top 650.
// 14.9 (tester on Windows, 10 Dec: "is there a still a coded delay in the pop up of the sidebar to prevent miss touches?"; the team: cut to the least that still stops
// accidental opens): the side waits 300 at Premium as at Fast and None, the floor the slow passes down a menu of links along the edge keep (tests/edge-reveal.test.cjs).
const ENGAGED_DWELL = { top: 650, side: 300 };
// 14.1 (tester, 21 Nov: "the sidebar doesn't show fast"; decided by the release team, P2): pressed against the very edge over a control the person is
// asking (nothing a page draws is at the window's last pixel), so that wait is 120 ms (was 260). A pointer sliding down a menu of links along the very edge is
// not a rest: while engaged and pressed, the wait restarts after ENGAGED_PUSH_SWEEP px of travel along the edge (SWEEP elsewhere), so no slide adds up to it.
const ENGAGED_PUSH = { top: 120, side: 90 };   // 14.9: the side 90 (was 120)
const ENGAGED_PUSH_SWEEP = 4;   // 4 px: a slide along the very edge at 100 px/s restarts the wait every 40 ms (below 90 and 120); a hand resting there does not drift 4 px in 90 ms

// Animation speed (Settings > Appearance): the waits between the pointer and the bar are about intent, not motion, but "Fast" and "None" ask for a bar
// that does not make you wait (founder, 6 Nov: Briski's "it takes 1 second to appear": the 650ms engaged wait below was most of it, whatever the speed).
// PREMIUM is the numbers above, untouched (the same objects). FAST serves Fast and None (Off / Reduce motion): the motion differs, the waits do not.
// Floors, from simulating the controller against passing pointers (tests/edge-reveal.test.cjs "Fast waits"): 60/30ms is the shortest rest/arrival pair that
// keeps every crossing of the zone, every slide along it faster than 0.4px/ms and every touch of 30ms or less a pass (30ms is also two samples of the 16ms
// poller); below it touches of 20 to 30ms and slides up to 0.5px/ms reveal. The engaged waits (a control under the pointer) keep most of R8's reason, a click
// on a control just reached lands 150 to 450ms after arriving: 400 / 180ms give the click most of that window; Premium keeps 650 / 260 (now 300 / 90; Premium 650 / 120, 500 at the side).
const PREMIUM = { dwell: DWELL, push: DWELL_PUSH, engaged: ENGAGED_DWELL, engagedPush: ENGAGED_PUSH, grace: GRACE, keyGrace: KEY_GRACE, minVisible: MIN_VISIBLE, lockout: LOCKOUT };
// 14.1 (P1, P2): Fast and None's engaged waits 300 (was 400) and pressed 90 (was 180); the plain waits keep their floors (60 / 30).
// 14.9: pressed against the edge over a control at the side, 60 (was 90): the presses down a menu of links still pass (4 px at 0.1 px/ms is 40 ms).
const FAST = { dwell: { top: 60, side: 60 }, push: { top: 30, side: 30 }, engaged: { top: 300, side: 300 }, engagedPush: { top: 90, side: 60 }, grace: { top: 180, side: 120 }, keyGrace: 250, minVisible: 250, lockout: 150 };
/** The waits for each speed the interface reports (`input.speed`: 'premium' | 'fast' | 'off'); anything else is Premium. */
const WAITS = { premium: PREMIUM, fast: FAST, off: FAST };
const waitsFor = speed => (typeof speed === 'string' && Object.hasOwn(WAITS, speed) ? WAITS[speed] : PREMIUM);

// Beta 14 T (the hidden sidebar's handle): "Show the hidden sidebar when the mouse touches" is the whole edge (everything above, unchanged and the default), a handle only, or never. The handle is a short faint line
// on the sidebar's edge; only its hit area (16 x 72 DIPs, larger than the 3 x 48 line but no larger) reveals the sidebar, the rest of the edge does nothing, with the very same dwell, approach and grace as the edge's.
// Pointing within NEAR DIPs of the hit area brightens the line (the layer eases it, desktop/sidebar-handle.cjs). `handle` = { y, inset }: the hit area's centre from the window's top, and how far in from the
// sidebar's edge it starts (0 on the left; on the right it stays clear of the page's scrollbar, see handleGeometry). A tab, link or file being dragged (`carrying`) still reveals the sidebar at the whole edge in the
// edge and handle modes, whatever button is held: that is how things get dropped into it. Never turns the pointer reveal off (and the drag's).
// 14.9, Linux, the window-button strip (rule B', the team 4 Dec 21:40): the strip is also the window's title bar, so it is KEPT while the pointer is ON THE STRIP, anywhere in its width and height (drag and double-click work on all
// of it; at most 2 px of leeway below), and at the top edge. There is no band below it and no travel allowance. It is gone 150 ms after the pointer has LEFT it (shown at least 250 ms; Fast and None 100 / 180: caption-notch.cjs LEAVE,
// the same numbers) and asked only from inside the window (`strip` above). main's edge item gives the strip's box at the interface's scale (`stripKeep`); the numbers below are for a window with nothing to say.
const STRIP_KEEP = { width: 100000, height: 38, travel: 0 };
const STRIP_LEAVE = { premium: { grace: 150, minVisible: 250 }, fast: { grace: 100, minVisible: 180 } };
const stripLeaveFor = speed => (speed === 'fast' || speed === 'off' ? STRIP_LEAVE.fast : STRIP_LEAVE.premium);
const HANDLE = { hitW: 16, hitH: 72, lineW: 3, lineH: 48, near: 40, right: 20, top: 56, bottom: 56, rows: 24 };
const REVEAL_MODES = ['edge', 'handle', 'never'];
const revealOf = input => (REVEAL_MODES.includes(input?.reveal) ? input.reveal : 'edge');
/** The handle's box in DIPs for the interface scale `input.handle.scale` (1 = 100 %): the hit area's centre, its inset from the sidebar's edge, its size, how near counts, the rows of slack the monitor-overshoot reveal has. */
function handleBox(handle, height) {
  const sc = Number.isFinite(handle?.scale) && handle.scale > 0 ? handle.scale : 1;
  return { y: Number.isFinite(handle?.y) ? handle.y : (Number(height) || 0) / 2, inset: Number(handle?.inset) || 0, w: HANDLE.hitW * sc, h: HANDLE.hitH * sc, near: HANDLE.near * sc, rows: HANDLE.rows * sc, scale: sc };
}
/** Where the handle's hit area is for a window `height` DIPs tall, from the remembered fraction of the height (0.5 = the middle): its centre line and its inset from the sidebar's edge.
 * The centre keeps the whole hit area clear of the window's top (the Mac's traffic lights, the Windows caption buttons) and bottom (the resize grip), and on the right of the page's scrollbar column. */
function handleGeometry({ height, fraction, side, scale = 1 }) {
  const sc = Number.isFinite(scale) && scale > 0 ? scale : 1, f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0.5, h = Math.max(0, Number(height) || 0);
  const low = (HANDLE.top + HANDLE.hitH / 2) * sc, high = Math.max(low, h - (HANDLE.bottom + HANDLE.hitH / 2) * sc);
  return { y: Math.round(Math.min(high, Math.max(low, f * h))), inset: side === 'right' ? Math.round(HANDLE.right * sc) : 0, scale: sc };
}
/** The fraction of the height a handle dragged to centre `y` is remembered as (the reverse of handleGeometry, inside the same limits). */
function handleFraction({ height, y, scale = 1 }) {
  const sc = Number.isFinite(scale) && scale > 0 ? scale : 1, h = Math.max(1, Number(height) || 1), low = (HANDLE.top + HANDLE.hitH / 2) * sc, high = Math.max(low, h - (HANDLE.bottom + HANDLE.hitH / 2) * sc);
  return Math.round(Math.min(1, Math.max(0, Math.min(high, Math.max(low, y)) / h)) * 10000) / 10000;
}

// 13.10 (Discord, "still kinda slow, responsive"): the reveal over a website waits for the page's picture (capture, JPEG, decode, paint, park: 100 to 250 ms) AFTER the dwell has run out.
// A rest that is going to reveal now says so ahead of time (`prime`): from the first sample at which the pointer is resting or pressed against the edge, once the wait is within
// PRIME_LEAD ms of its end, so the interface takes the picture while the dwell runs and the reveal finds it ready. A pointer going through the zone (fast, or sliding along it) never primes.
const PRIME_LEAD = 140;
const PRIME_SPEED = 0.6;           // px/ms: slower than this on the sample, or pressed against the edge, it is a rest; the quick arrivals (APPROACH) still prime once they have slowed
// 14.8 (tester, 1 Dec: "when i want the sidebar i just flick the cursor to the edge and wait for the sidebar to pop out ... when i go press a button i already take the cursor in a
// controlled manner"): the WALL. Where the window's side edge is the edge of the whole desktop, the pointer on its last pixel column is pinned there: it cannot be passing through to
// anywhere, so that side shows at the first look that sees it, with no wait (`wall` in sample(); desktopWall below says when it is one). Only the wait goes. A held button, a drag that
// carries something, a page's control under the pointer, the lock-out after a hide and a zone not yet left all keep today's rules, and so does everything off that last column.
// The one thing a pinned pointer can still be doing is TRAVELLING ALONG the edge (to a corner, the Dock's end, the menu bar): while it does, it is not a rest, and nothing shows, on
// the last column nor on the one beside it (both count as pressed to the edge, PUSH, whose 30 ms such a slide would otherwise run out). It is
// read from the look before: more than `travel` px a ms along the edge (and more than `jitter` px, a hand's tremble), over a step of `minStep` to `maxStep` ms; a step outside that
// says nothing, and the wait is today's (pressed to the edge, 30 ms). 0.35 is under the pass battery's slide bound, 0.4 px/ms, by more than a rounded pixel at any step from 13 ms.
// Today's pressed wait let a slide down this very column at 0.4 to 0.7 px/ms reveal mid-way (it covers less than SWEEP px in 30 ms): on a wall it no longer does.
// `reach`: another display touching the edge this close above or below the pointer counts as "beyond it" too.
// `ahead`: with no wait there is no wait to get the page's picture in (PRIME_LEAD below: the interface holds the reveal for the strip of the page under the sidebar, 10 to 15 ms). So a
// pointer flying at a wall (at APPROACH or faster) that would be on it within `ahead` ms says `prime` while it is still on its way; nothing shows for it, and one that stops short costs
// that one strip.
const WALL = { minStep: 12, maxStep: 100, jitter: 2, travel: 0.35, reach: SWEEP, ahead: 48 };
const holdsPoint = (r, x, y) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
/** Is the window's `side` edge the DESKTOP's at height `y` (screen DIPs): the window's edge is its display's edge, and no display lies beyond it there? */
function wallEdge({ y, bounds, side, displays, platform }) {
  const list = displays?.();
  if (!Array.isArray(list) || !list.length) return false;
  if (platform === 'win32' && new Set(list.map(d => d.scaleFactor)).size !== 1) return false;
  const right = side === 'right', last = right ? bounds.x + bounds.width - 1 : bounds.x;
  const own = list.find(d => d?.bounds && holdsPoint(d.bounds, last, y))?.bounds;
  if (!own || (right ? bounds.x + bounds.width !== own.x + own.width : bounds.x !== own.x)) return false;
  const beyond = right ? own.x + own.width : own.x - 1;
  return !list.some(d => d?.bounds && beyond >= d.bounds.x && beyond < d.bounds.x + d.bounds.width && d.bounds.y <= y + WALL.reach && d.bounds.y + d.bounds.height > y - WALL.reach);
}
/** 14.9: what lies beyond the window's `side` edge at height `y` (screen DIPs), for the push out and the bounce back (sample(): `beyond`). 'floating': the window's edge is more than
 * FLOAT_GAP DIPs inside its display (the desktop is beside it: the pointer going out there is going to the desktop); 'wall': the display's edge with no display beyond; 'neighbour':
 * another display beyond it. Unknown (undefined): no displays to ask, or, at a display's edge on Windows with displays of different scales (Chromium lays each out in its own DIPs,
 * so whether two touch cannot be read there); the window's own display is read the same way on every platform. A window past its display's edge (Windows' maximised frames reach
 * a few DIPs beyond it) counts as at the edge. */
const FLOAT_GAP = 2;
function sideBeyond({ y, bounds, side, displays, platform }) {
  const list = displays?.();
  if (!Array.isArray(list) || !list.length || !bounds) return undefined;
  const right = side === 'right', inner = right ? bounds.x + bounds.width - 1 - 8 : bounds.x + 8;
  const yy = Math.min(Math.max(y, bounds.y), bounds.y + bounds.height - 1);
  const own = list.find(d => d?.bounds && holdsPoint(d.bounds, inner, yy))?.bounds;
  if (!own) return undefined;
  const gap = right ? own.x + own.width - (bounds.x + bounds.width) : bounds.x - own.x;
  if (gap > FLOAT_GAP) return 'floating';
  if (platform === 'win32' && new Set(list.map(d => d.scaleFactor)).size !== 1) return undefined;
  return wallEdge({ y: yy, bounds: right ? { ...bounds, width: own.x + own.width - bounds.x } : { ...bounds, x: own.x, width: bounds.width - (own.x - bounds.x) }, side, displays: () => list, platform }) ? 'wall' : 'neighbour';
}
/** Is `point` (the screen's own answer, DIPs) pressed to the window's `side` edge (its last pixel column or the one beside it, PUSH), AND is that edge the desktop's: the window's edge is its display's edge, and no display
 * lies beyond it at the pointer's height? `displays()` is Electron's screen.getAllDisplays (asked only for a pointer on the column). Windows with different scale factors on its
 * displays: no (Chromium lays each display out in its own DIPs there, so what the numbers say about two edges touching cannot be relied on). Anything unknown: no, which is today's rule. */
function desktopWall({ point, bounds, side, displays, platform }) {
  if (!point || !bounds || (point.x === 0 && point.y === 0)) return false;
  const inward = side === 'right' ? bounds.x + bounds.width - 1 - point.x : point.x - bounds.x;
  return inward >= 0 && inward <= PUSH && wallEdge({ y: point.y, bounds, side, displays, platform });
}

const ZONES = ['top', 'side'];
const TRACE = !!process.env.ACIRA_EDGE_TRACE;   // timestamps of every change, on stdout, for the QA rig
const fresh = () => ({ phase: 'hidden', since: 0, shownAt: 0, leaveAt: 0, lockUntil: 0, blocked: false, outsideAt: 0, pinned: false, held: false, keyed: false, returnWait: false, via: '', prime: false, wayAt: 0 });

/** Which edges this window may reveal at all. Seamless: its two switches (the side one only with tabs in the sidebar). Other
 * views: never the top (the toolbar is there); the side is the closed sidebar's, when there is one, it is not open for good,
 * and that view's "Show the closed sidebar at the left edge" switch is on (R5: Full off, Compact and Focus on by default;
 * `peek` is {full, compact, focus} from main, and a view it does not name shows, as before).
 * `topAuto` (Settings > Appearance > Layout > Hide the toolbar: tabs in a sidebar, the toolbar hides like Seamless's in Full, Compact or Focus): the top
 * edge is always there (the toolbar has no other way back) and so is a closed sidebar's (its button is in the hidden toolbar), whatever those switches say. */
function enabledEdges(input) {
  const seamless = input.view === 'seamless', edges = input.edges || { top: true, side: true }, peek = input.peek || {}, auto = !!input.topAuto && !seamless, reveal = revealOf(input);
  return {
    top: !!((seamless && edges.top) || auto || input.strip),
    // Beta 14 T: the whole edge is today's rule, whatever the views' switches say. A handle is there for any hidden sidebar (the switches belong to the whole edge). Never is no pointer reveal at all: Seamless keeps its zone for what
    // a key or the pin (Ctrl+Shift+E) asks, the other views' shortcut docks the sidebar and needs none.
    // "Docked" is the window's own "sidebar open" preference. Seamless never shows a docked sidebar (it is hidden until the edge or the pin brings it out, whatever that preference says: it
    // stays true when the view is switched to Seamless from a Full one), so there it does not count; in the other views a docked sidebar is already there and needs no handle.
    // Beta 14 AJ: a closed sidebar that is a Mini rail has no edge reveal at all (that is Hidden's): the rail's own intent lives in the interface (src/ui/miniRail.ts) and main only raises the float it asks for.
    // 14.1 (tester, 21 Nov): Seamless's "Show the sidebar at the left edge" switched off took Ctrl+Shift+E with it: the side was disabled, and a disabled zone
    // is reset on every sample, pin included, so the shortcut did nothing. The switch is about the POINTER (sidePointer below); keys and the pin still reach the side, as with Never.
    side: !!input.miniRail ? false : reveal === 'never' ? !!(input.vertical && seamless) : reveal === 'handle' ? !!(input.vertical && (seamless || !input.docked)) : !!(input.vertical && (seamless ? true : !input.docked && (auto || peek[input.view] !== false))),
  };
}

const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const distanceOutside = (point, b) => {
  const dx = Math.max(b.x - point.x, 0, point.x - (b.x + b.width - 1)), dy = Math.max(b.y - point.y, 0, point.y - (b.y + b.height - 1));
  return Math.hypot(dx, dy);
};

/** One controller per window. `sample()` is called every tick with what main can see and returns which edges are shown.
 * Input: point (global cursor, DIPs, or null), bounds (the window's content bounds, DIPs), focused, suspended (minimized, HTML
 * fullscreen, setup), view ('seamless' or another), vertical (tabs in the sidebar), docked (the sidebar is open for good),
 * edges {top, side} (the Seamless switches), topAuto (the toolbar is hidden outside Seamless, enabledEdges), peek {full, compact, focus} (the closed sidebar's switch per view), keys {top, side} (a key press asked for the edge: Ctrl+L, F10, a new tab), holds {top, side}
 * (what keeps a showing edge open: a popup, a drag, focus in the chrome), sidebarSide ('left' or 'right': the edge the sidebar comes from;
 * the right one is the left one seen in a mirror, so the pointer is mirrored across the window before any rule looks at it), size {topHeight, sideWidth} (how big the revealed chrome
 * is, DIPs), pressed (a button held in any frame, an in-page drag, a native menu or dialog: nothing reveals), engaged (the page
 * reports something to use under the pointer: a longer rest is needed, see ENGAGED_DWELL), band (DIPs of screen above the window that the system keeps for itself
 * while it is fullscreen: the menu bar's band on a notched display, 0 elsewhere), speed ('premium', 'fast' or 'off': which waits apply, see WAITS),
 * cornerOnly (Windows' caption corner watch, caption-notch.cjs: only the `caption` corner shows the top), wall (the side edge is the desktop's edge, the pointer is pressed to it and no
 * page is under it: WALL above), wallAhead (a function: is that edge the desktop's at the pointer's height, for a pointer on its way there; asked only of one flying at it),
 * readAt (when `point` was read; this look's time if not given).
 * Pins (Ctrl+Shift+E) are set with pin(). */
function createEdgeController({ now = Date.now } = {}) {
  const zones = { top: fresh(), side: fresh() };
  let lastBounds = null, prev = null, lastInside = null, exit = null, crossed = null, lastSide = null, T = PREMIUM;
  // 14.9: the approach speed at the look BEFORE this one, so a pointer that slows down and stops just inside the slim strip still counts as arriving fast (in the old 10-DIP zone the look
  // that saw it still moving was usually inside the zone already).
  let lastToward = { top: 0, side: 0 };

  const geometryChanged = () => { for (const zone of ZONES) { const z = zones[zone]; if (z.phase === 'dwelling') { z.phase = 'hidden'; z.since = 0; } z.blocked = true; } exit = null; crossed = null; };

  function sample(input) {
    T = waitsFor(input.speed);
    const t = now(), b = input.bounds, rawPoint = input.point, side = input.sidebarSide === 'right' ? 'right' : 'left';
    // The sidebar on the right is the left sidebar in a mirror: across the window's width, so its edge zone, its approach, its push out
    // across the edge and its keep-open rectangle are the left ones, rule for rule. The caption corner (Windows) stays where it is.
    const point = side === 'right' && rawPoint && b ? { x: 2 * b.x + b.width - 1 - rawPoint.x, y: rawPoint.y } : rawPoint;
    // The window moved or resized (grabbing its border must not pop the sidebar): block both zones until the pointer leaves them.
    if (lastBounds && b && !same(lastBounds, b)) geometryChanged();
    if (side !== lastSide) { if (lastSide) { prev = null; lastInside = null; geometryChanged(); } lastSide = side; }
    lastBounds = b ? { ...b } : null;
    // Pointer velocity (px/ms) from the previous sample: arriving fast at an edge is intent; sliding along it is a pass.
    const dt = prev && point ? t - prev.t : 0;
    // 14.8, the wall: how far along the side edge the pointer has gone since the look before, where a step of that length can say it. The step is timed by when each position was READ
    // (`readAt`), not by when it is judged: the look does other work in between, and a busy moment there made a sliding pointer look slow (3 of 30 slides along the edge showed the
    // sidebar in the app).
    const readAt = Number.isFinite(input.readAt) ? input.readAt : t, stepMs = prev && point ? readAt - prev.at : 0;
    const stepJudged = stepMs >= WALL.minStep && stepMs <= WALL.maxStep, travelling = stepJudged && Math.abs(point.y - prev.y) > Math.max(WALL.jitter, Math.floor(WALL.travel * stepMs));
    const v = dt > 0 && dt <= 100 ? { x: (point.x - prev.x) / dt, y: (point.y - prev.y) / dt } : { x: 0, y: 0 };
    prev = point ? { x: point.x, y: point.y, t, at: readAt } : null;
    const holds = input.holds || { top: false, side: false }, size = input.size || { topHeight: 0, sideWidth: 0 };
    const enabled = enabledEdges(input);
    const why = { top: '', side: '' }, prime = { top: false, side: false };
    const inside = !!(point && b && point.x >= b.x && point.x < b.x + b.width && point.y >= b.y && point.y < b.y + b.height);
    const rel = inside ? { x: point.x - b.x, y: point.y - b.y } : null;
    // The zones belong to the window in use: an unfocused window never starts a reveal.
    const live = input.focused !== false;
    // Windows: the caption buttons' corner (top right, hidden with the toolbar) shows the top at once, so the buttons are back
    // under the pointer before it can click where they are.
    // D187 (Windows): a caption with a `strip` shows the top only from the top `strip` DIPs of the corner, not from the whole box: below it the pointer is on the PAGE's controls (the hidden buttons' hit region is
    // shrunk to the same strip, main.cjs setCaption). Without `strip` (the Mac and Linux never have a caption here) the whole box, as before.
    const strip = input.caption && Number.isFinite(input.caption.strip) ? input.caption.strip : null;
    const captionZone = input.caption && rawPoint && inside ? rawPoint.x - b.x >= b.width - input.caption.width && (strip !== null ? rel.y <= strip : rel.y < input.caption.height) : false;
    // 14.9 (Windows, the tester's "the buttons get in the way" again): a caption that says `rest` (caption-notch.cjs corner()) is shown from its strip by the top edge's own rules (a rest, a push, a fast arrival: a hand
    // that only grazes the edge above a page's control brings nothing), and AT ONCE only where a button really is under the pointer: inside `now`, the rectangles Windows keeps as hit regions for the hidden buttons
    // whatever we ask (measured from the window's right edge: { width, top, height }; the throw into the corner of a maximised window lands in one). Without `rest`: the whole zone at once, as before.
    const fromRight = rawPoint && b ? b.x + b.width - 1 - rawPoint.x : Infinity;
    const captionButton = !!(input.caption && rawPoint && inside && Array.isArray(input.caption.now) && input.caption.now.some(r => fromRight < r.width && rel.y >= r.top && rel.y < r.top + r.height));
    const caption = captionZone || captionButton, captionNow = captionButton || (captionZone && !input.caption.rest);
    // macOS fullscreen on a notched display: the window sits below the camera housing and the menu bar comes down in the band above it, so
    // the pointer that goes to "the top" ends in that band, outside the window. It is at the top edge of the screen, which is what the zone
    // stands for: it counts as pressing against the window's top edge, and keeps the bar open while it stays there.
    const inBand = !!(point && b && input.band > 0 && point.x >= b.x && point.x < b.x + b.width && point.y < b.y && point.y >= b.y - input.band);
    // `cornerOnly` (Windows, caption-notch.cjs createCaptionCorner): the top is the caption buttons alone and only their corner shows them; no edge strip, push-out or bounce.
    const cornerOnly = !!input.cornerOnly;
    // 14.9 Linux, the window-button strip (windowView.ts linuxStripOn): a bar that holds nothing but Acira's own buttons. Its window may float among other windows (the panel, a window above it), so only a pointer
    // INSIDE the window asks for it: no push-out across the top edge, no bounce back, no tolerance for a pointer that wandered outside (those rules are for a neighbouring monitor).
    const barStrip = !!input.strip && !cornerOnly;
    // Beta 14 T: with a handle only the handle's hit area is the side zone (a tab, link or file being dragged makes the whole edge the zone again, as it is in the edge mode).
    const reveal = revealOf(input), handled = reveal === 'handle';
    // Whether the pointer may reveal the side at all: not with Never, nor in Seamless with its side switch off (the zone stays for keys and the pin: enabledEdges).
    const sidePointer = reveal !== 'never' && !(input.view === 'seamless' && !handled && (input.edges || {}).side === false);
    const carrying = !!input.carrying && sidePointer;
    const hit = handleBox(input.handle, b ? b.height : 0);
    const onHandle = !!(rel && rel.x >= hit.inset && rel.x < hit.inset + hit.w && Math.abs(rel.y - hit.y) <= hit.h / 2);
    // 14.9: over a page (`pageUnder`) only the last two columns (a page that reaches the window's edge); everywhere else the slim strip (EDGE.side).
    const wholeEdge = !!(rel && (input.pageUnder ? rel.x <= PUSH : rel.x < EDGE.side) && rel.y > EDGE.top && rel.y < b.height - EDGE.top);
    const trigger = {
      // (`own`, caption-notch.cjs barCorner: the corner is the buttons' own, it asks nothing of this controller's top)
      top: !!(live && (rel && (input.caption?.own && captionZone ? false : (!cornerOnly && rel.y <= EDGE.top) || caption) || (!cornerOnly && inBand))),
      // (The caption buttons' corner belongs to the top: with the sidebar on the right it shares its upper end with the side zone.)
      side: !!(live && !caption && sidePointer && (handled ? onHandle || (carrying && wholeEdge) : wholeEdge)),
    };
    // How near the pointer is to the handle's hit area (the layer brightens the line within HANDLE.near DIPs): one number for the layer, only while this window is the one in use.
    const handleRead = (() => {
      if (!handled || !enabled.side || !point || !b || !live) return { near: false, over: false };
      const dx = Math.max(hit.inset - (point.x - b.x), 0, (point.x - b.x) - (hit.inset + hit.w)), dy = Math.max(Math.abs(point.y - b.y - hit.y) - hit.h / 2, 0);
      return { near: Math.hypot(dx, dy) <= hit.near, over: onHandle };
    })();
    // A push out across the left or top edge (the founder's two monitors: the window's edge is not the screen's, so the pointer
    // slips past it): remember where it crossed; if it stops close past that edge, that is a reveal, not a trip to the neighbour.
    // Back in, close to the edge it left by, soon after leaving: the overshoot came back (BOUNCE).
    const bounced = { top: false, side: false };
    // 14.9: the push out and the bounce back at the side are for an edge with ANOTHER DISPLAY beyond it (the founder's R4-24 and R5). `beyond` (the poller, sideBeyond, read while the pointer is outside the window): 'floating' (the
    // window's edge is not its display's edge: the desktop is beside it), 'wall' (the display's edge with nothing beyond: the pointer cannot go out), 'neighbour', or unknown (no
    // displays to ask, Wayland's events, displays of different scales on Windows): unknown keeps the rules, as before.
    const sideOut = input.beyond !== 'floating' && input.beyond !== 'wall';
    if (inside && crossed) {
      if (live && t - crossed.at <= BOUNCE_WINDOW) {
        if (crossed.zone === 'side') bounced.side = sideOut && rel.x <= BOUNCE.side && rel.y > EDGE.top && rel.y < b.height - EDGE.top && (!handled || Math.abs(rel.y - hit.y) <= hit.h / 2 + hit.rows);
        else bounced.top = !cornerOnly && !barStrip && rel.y <= BOUNCE.top;
      }
      crossed = null;
    }
    if (inside) { lastInside = { rel, t }; exit = null; }
    else if (point && b && live && !exit && lastInside && t - lastInside.t <= 100) {
      const crossedSide = sideOut && point.x < b.x && lastInside.rel.x <= EXIT_FROM && point.y >= b.y + EDGE.top && point.y < b.y + b.height - EDGE.top && (!handled || Math.abs(point.y - b.y - hit.y) <= hit.h / 2 + hit.rows);
      const crossedTop = point.y < b.y && lastInside.rel.y <= EXIT_FROM && point.x >= b.x && point.x < b.x + b.width;
      exit = crossedTop ? { zone: 'top', at: t, still: 0 } : crossedSide ? { zone: 'side', at: t, still: 0 } : { zone: '', at: t, still: 0 };
      crossed = exit.zone ? { zone: exit.zone, at: t } : null;
    }
    if (exit?.zone && point && b && !inside) {
      const past = exit.zone === 'side' ? b.x - point.x : b.y - point.y;
      const across = exit.zone === 'side' ? point.y >= b.y && point.y < b.y + b.height && (!handled || Math.abs(point.y - b.y - hit.y) <= hit.h / 2 + hit.rows) : point.x >= b.x && point.x < b.x + b.width;
      if (past > EXIT[exit.zone] || !across || t - exit.at > EXIT_WINDOW) exit.zone = '';
      else if (Math.hypot(v.x, v.y) < 0.25) { if (!exit.still) exit.still = t; } else exit.still = 0;
    }
    const exited = { top: !barStrip && (bounced.top || (!cornerOnly && exit?.zone === 'top' && !!exit.still && t - exit.still >= EXIT_DWELL)), side: sidePointer && (bounced.side || (exit?.zone === 'side' && !!exit.still && t - exit.still >= EXIT_DWELL)) };
    const toward = { top: -v.y, side: -v.x }, along = { top: point ? point.x : 0, side: point ? point.y : 0 };
    const approach = { top: Math.max(toward.top, lastToward.top), side: Math.max(toward.side, lastToward.side) };
    lastToward = { top: toward.top, side: toward.side };
    const pushing = { top: !!(rel && rel.y <= PUSH) || inBand, side: handled ? !!(onHandle && rel.x <= hit.inset + PUSH) : !!(rel && rel.x <= PUSH) };
    const onChrome = {
      // 14.9: `keepTop` (the caption notch and the corner watch, caption-notch.cjs): the shown buttons are kept by the pointer ON them ({ width } from the window's right edge, { height } tall) or still asking at the
      // top edge, not by a pointer anywhere in a band across the window: a page's own controls are in that band (a site's menu row, a PDF viewer's buttons). See `travel` below for the way to the buttons.
      top: inBand || !!(inside && (input.keepTop ? (fromRight < input.keepTop.width && rel.y < input.keepTop.height) || (!cornerOnly && rel.y <= EDGE.top) : rel.y <= size.topHeight + LEEWAY)),
      // Full/Compact/Focus keep one connected frame: crossing into its toolbar is not leaving for the page (with the toolbar hidden there is no such frame: Seamless's rule).
      side: !!(inside && (rel.x <= size.sideWidth + LEEWAY || input.view !== 'seamless' && !input.topAuto && rel.y <= size.topHeight + LEEWAY)),
    };

    for (const zone of ZONES) {
      const z = zones[zone];
      // 14.8, the wall: a pointer flying at it asks for the page's picture before it gets there (WALL.ahead).
      if (zone === 'side' && z.phase === 'hidden' && !z.blocked && !trigger.side && rel && toward.side >= APPROACH && rel.x <= toward.side * WALL.ahead && rel.y > EDGE.top && rel.y < b.height - EDGE.top
        && enabled.side && !input.suspended && !input.pressed && live && sidePointer && !handled && t >= z.lockUntil && input.wallAhead?.()) prime.side = true;
      const suspended = !!input.suspended || !enabled[zone];
      if (suspended) { if (z.phase !== 'hidden') why[zone] = input.suspended ? 'suspended' : 'disabled'; Object.assign(z, fresh(), { lockUntil: z.lockUntil, blocked: trigger[zone] }); continue; }
      if (z.blocked && !trigger[zone]) z.blocked = false;
      // A key press (Ctrl+L, F10, a new tab) or a pin asks for the edge and shows it; a menu, a drag or focus in the chrome only
      // keeps what is already showing (a right-click in the page must never pop the toolbar).
      const asked = !!(input.keys && input.keys[zone]) || z.pinned, held = asked || !!holds[zone];
      // Outside the window: the pointer may roam OUTSIDE px for OUTSIDE_CAP ms after it left; both limits end the tolerance.
      let near = false;
      if (point && b && !inside) {
        if (!z.outsideAt) z.outsideAt = t;
        near = distanceOutside(point, b) <= OUTSIDE && t - z.outsideAt <= OUTSIDE_CAP;
      } else if (inside) z.outsideAt = 0;
      // 14.9, with `keepTop`: on its way from the top edge to the buttons the pointer crosses the band they hang in. It keeps them for `travel` ms from the moment it left the edge (long enough to cross a wide window),
      // then counts as gone: a pointer that settles on a page's control in that band gets the control back.
      let onWay = false;
      if (zone === 'top' && input.keepTop && inside && !onChrome.top && rel.y < input.keepTop.height && (z.phase === 'shown' || z.phase === 'leaving')) { if (!z.wayAt) z.wayAt = t; onWay = t - z.wayAt < (input.keepTop.travel || 0); }
      else if (zone === 'top' && onChrome.top) z.wayAt = 0;
      const keeps = onChrome[zone] || (near && !(barStrip && zone === 'top')) || onWay;   // 14.9: the strip takes no tolerance for a pointer outside the window (barStrip), the Windows lane's travel allowance (onWay) stays

      if (z.phase === 'hidden' || z.phase === 'dwelling') {
        // Something holds the edge open that the pointer did not ask for (Ctrl+L, a page prompt, a pin): it shows, and when the
        // hold ends it leaves with the keyboard's longer grace.
        if (asked) { z.phase = 'shown'; z.shownAt = t; z.leaveAt = 0; z.held = true; z.keyed = true; z.via = 'key'; why[zone] = z.pinned ? 'pinned' : 'key'; continue; }
        // A held button (a seek bar, a slider, text being selected, a drawing, a drag; in any frame), an in-page drag or a native
        // menu or dialog is not a rest at the edge: nothing comes up under it, and nothing after it either until the pointer has
        // left the edge and come back (founder, 30 Oct; R8: this also holds for the overshoot-and-return reveals above and below).
        if (input.pressed && !(zone === 'side' && carrying)) { z.phase = 'hidden'; z.since = 0; z.blocked = z.blocked || !!trigger[zone]; why[zone] = 'pressed'; continue; }
        if (exited[zone] && !z.blocked && t >= z.lockUntil) { z.phase = 'shown'; z.shownAt = t; z.leaveAt = 0; z.held = false; z.keyed = false; z.via = 'exit'; z.outsideAt = t; why[zone] = 'exit'; exit = null; continue; }
        if (!trigger[zone] || z.blocked) { z.phase = 'hidden'; z.since = 0; continue; }
        // (The caption buttons' own corner in `cornerOnly`: the hidden buttons are under the pointer, so they come back at once, lock-out or not.)
        if (t < z.lockUntil && !(cornerOnly && captionNow)) { z.phase = 'hidden'; z.since = 0; continue; }
        const engaged = !!input.engaged && !caption && !(zone === 'side' && carrying);
        if (z.phase === 'hidden') { z.phase = 'dwelling'; z.since = t; z.fast = approach[zone] >= APPROACH; z.anchor = along[zone]; z.out = zone === 'side' && rel ? rel.x : 0; }
        // 14.9: a pointer that moves INTO the window across the strip (back from the desktop, on its way to a page control near the edge) is leaving it, not resting in it:
        // INWARD DIPs away from the furthest-out point of this dwell, the dwell starts again (a resting hand does not travel that far).
        else if (zone === 'side' && rel && rel.x - z.out >= INWARD) { z.since = t; z.fast = false; z.anchor = along[zone]; z.out = rel.x; }
        // Sliding along the edge (a pass on the way somewhere, a scroll with the pointer parked near the edge) is not a rest: the
        // dwell counts only while the pointer stays within SWEEP px along the edge (sampling-rate independent); ENGAGED_PUSH_SWEEP over a control pressed to the edge.
        else if (Math.abs(along[zone] - z.anchor) > (engaged && pushing[zone] ? ENGAGED_PUSH_SWEEP : SWEEP) && !captionNow) { z.since = t; z.fast = false; z.anchor = along[zone]; }
        if (zone === 'side' && rel && rel.x < z.out) z.out = rel.x;
        // 14.8, the wall (WALL above): pressed to the desktop's edge. Travelling along it is not a rest; stopped on its last column (or arriving straight at it) it shows now.
        const walled = zone === 'side' && !!input.wall && pushing.side && !handled && !carrying && !engaged;
        if (walled && travelling) { z.since = t; z.fast = false; z.anchor = along[zone]; }
        const need = zone === 'top' && captionNow ? 0 : walled && stepJudged && !travelling && rel.x < PUSH ? 0 : engaged ? (pushing[zone] ? T.engagedPush[zone] : T.engaged[zone]) : pushing[zone] || z.fast ? T.push[zone] : T.dwell[zone];
        if (t - z.since >= need) { z.phase = 'shown'; z.shownAt = t; z.leaveAt = 0; z.held = false; z.keyed = false; z.via = caption && zone === 'top' ? 'caption' : 'pointer'; why[zone] = z.via; }
        else if (!caption && t - z.since >= need - PRIME_LEAD && (pushing[zone] || Math.hypot(v.x, v.y) < PRIME_SPEED)) prime[zone] = true;
        continue;
      }

      // shown or leaving
      // Window deactivation (main's blur, not the interface's) hides at once, unless something holds the edge open.
      if (!input.focused && !held) { Object.assign(z, fresh(), { lockUntil: t + T.lockout, blocked: trigger[zone] }); why[zone] = 'blur'; continue; }
      const wasHeld = z.held; z.held = held;
      if (held) { z.phase = 'shown'; z.leaveAt = 0; z.returnWait = false; why[zone] = z.pinned ? 'pinned' : 'hold'; continue; }
      // A hold just ended with the pointer outside the window (a menu closed): wait until it is back, then grace.
      if (wasHeld && !inside) z.returnWait = true;
      if (z.returnWait) { if (inside) z.returnWait = false; else { z.phase = 'shown'; z.leaveAt = 0; why[zone] = 'return'; continue; } }
      if (keeps) { z.phase = 'shown'; z.leaveAt = 0; if (onChrome[zone]) z.keyed = false; why[zone] = near && !onChrome[zone] ? 'outside' : 'pointer'; continue; }
      // Not on the chrome, nothing holds it: the grace runs. A timer that is running is never restarted by jitter.
      if (z.phase === 'shown') { z.phase = 'leaving'; z.leaveAt = t; }
      // 14.9: `leave` (the caption notch): the buttons go sooner than a bar does once the pointer has left them (a click on the page's control they covered lands 150 to 450 ms after the pointer arrives)
      const own = zone === 'top' && input.leave ? input.leave : null;
      const partner = zones[zone === 'top' ? 'side' : 'top'];
      if (t - z.leaveAt >= (z.keyed ? T.keyGrace : own ? own.grace : T.grace[zone]) && t - z.shownAt >= (own ? own.minVisible : T.minVisible)
        // Seamless (trial 38, his note: "the address fades later than the sidebar"): the other edge the pointer has also left may not go yet (shown under MIN_VISIBLE). Going alone, this one left
        // first and the other followed as a second hide, played after the first had finished. It waits for the other, and the two leave in one sample (below). Keys keep theirs.
        && !(input.view === 'seamless' && !z.keyed && !own && partner.phase === 'leaving' && !partner.keyed && t - partner.shownAt < T.minVisible)) {
        Object.assign(z, fresh(), { lockUntil: t + T.lockout, blocked: trigger[zone] }); why[zone] = 'left';
      } else why[zone] = t - z.leaveAt >= (z.keyed ? T.keyGrace : own ? own.grace : T.grace[zone]) && t - z.shownAt >= (own ? own.minVisible : T.minVisible) ? 'together' : 'grace';
    }
    // Seamless (founder, 16 Nov: "the search URL is disappearing later than the sidebar"): with the pointer gone from both, the sidebar's shorter grace ran out first and the
    // toolbar's ran out 100 ms (Fast 60) later as a second hide, which the interface could only play after the first had finished: the address field left after the sidebar
    // was gone. A pointer-revealed edge still only waiting out its grace now leaves with the other, in the same sample (one hide, on one clock). Keys, holds and pins keep theirs.
    if (input.view === 'seamless') for (const zone of ZONES) {
      const other = zones[zone === 'top' ? 'side' : 'top'], name = zone === 'top' ? 'side' : 'top';
      if (why[zone] === 'left' && other.phase === 'leaving' && !other.keyed && t - other.shownAt >= T.minVisible) { Object.assign(other, fresh(), { lockUntil: t + T.lockout, blocked: trigger[name] }); why[name] = 'left'; }
    }
    const sideShown = zones.side.phase === 'shown' || zones.side.phase === 'leaving';
    // Beta 14 T: the handle is there while the sidebar is hidden and the window can use it; it goes while the sidebar is out and returns with the sidebar's going.
    return { top: zones.top.phase === 'shown' || zones.top.phase === 'leaving', side: sideShown, why, prime, handle: { on: handled && !!enabled.side && !input.suspended, near: handleRead.near, over: handleRead.over, sideShown } };
  }

  /** Pin an edge open (Ctrl+Shift+E in Seamless) or let it go; letting go starts the normal grace. */
  function pin(zone, on) { if (!zones[zone]) return; zones[zone].pinned = !!on; }
  /** Esc, or a click in the page: hide the edge now. It stays hidden until the pointer has left its zone and the lockout is over. */
  function dismiss(zone) { const z = zones[zone]; if (!z) return; Object.assign(z, fresh(), { lockUntil: now() + T.lockout, blocked: true }); }
  const pinned = zone => !!zones[zone]?.pinned;
  const phase = zone => zones[zone].phase;
  /** Is anything shown or about to be (the poller keeps its fast cadence while so). */
  const active = () => ZONES.some(zone => zones[zone].phase !== 'hidden' || zones[zone].pinned);
  return { sample, geometryChanged, pin, dismiss, pinned, phase, active, constants: { EDGE, DWELL, DWELL_PUSH, APPROACH, SWEEP, EXIT, EXIT_DWELL, EXIT_WINDOW, GRACE, MIN_VISIBLE, LOCKOUT, LEEWAY, OUTSIDE, OUTSIDE_CAP } };
}

/** Windows' caption corner watch (13.7): with a caption hidden over the page, the next look comes before a pointer moving CORNER_REACH DIPs per ms (a fast flick) could reach
 * its corner: 16 ms near it, the idle 250 ms from 2500 DIPs away. One cursor read per look. */
const CORNER_REACH = 10;
const cornerLook = distance => Math.max(16, Math.min(250, Math.round(distance / CORNER_REACH)));
/** How far the pointer is, in DIPs, from where an enabled edge of the window could start to react to it (its zone, widened by the push-out margin the controller also watches): the
 * sparse look of a window that does not hold the keyboard sets its next look from it (cornerLook). `side` is where the sidebar's edge is ('left' or 'right'). */
function edgeDistance(point, b, enabled, side) {
  if (!point || !b) return Infinity;
  const outside = (low, high, v, slack) => (v < low - slack ? low - slack - v : v > high + slack ? v - high - slack : 0);
  let d = Infinity;
  if (enabled.side) { const inward = side === 'right' ? b.x + b.width - 1 - point.x : point.x - b.x; d = Math.min(d, Math.hypot(Math.max(0, Math.abs(inward) - LOOK_SIDE - 2), outside(b.y, b.y + b.height, point.y, EXIT.side))); }
  if (enabled.top) d = Math.min(d, Math.hypot(Math.max(0, Math.abs(point.y - b.y) - EDGE.top - 2), outside(b.x, b.x + b.width, point.x, EXIT.top)));
  return d;
}

/** 14.7 (battery): the focused window's own slow look. It used to be looked at every 16 ms wherever the pointer was (58 looks a second while reading, typing or watching a
 * video). Now, while its pointer has not moved for `still` ms AND is more than `near` DIPs from where any enabled edge starts to react AND nothing is shown, pending, held,
 * pressed, carried or asked for, the next look waits d / CORNER_REACH ms (the unfocused window's bound), `cap` ms at most. Anything else: `fast`, as ever.
 * What the page says is under the pointer (`engaged`: text, a link, a control) does not keep a far pointer on the fast look: the controller reads it only for a pointer inside an
 * edge's zone (the branch after `!trigger[zone]` in sample), where the looks are 16 ms and it is read as ever (tests/edge-calm-look.test.cjs holds the controller to that).
 * The arithmetic (the numbers are judged by tests/edge-calm-look.test.cjs):
 *  - d / 10 ms, rounded down: a hand slower than 10 DIPs a millisecond cannot reach a zone before the next look.
 *  - near = 240: past every reach of the controller's rules from an edge (OUTSIDE 200; EXIT 160, EXIT_FROM 120, BOUNCE 96). Starting from d > 240, a hand of up to 6 DIPs/ms
 *    (the pass battery's fastest is 3, the app rig's 3.5) is also seen moving, and looked at once more 16 ms later, before it reaches the zone: wait + 16 < d / 6. So the
 *    samples at the zone are 16 ms apart as before, which is what the speed of arrival, the dwell and the push out across the edge are judged on.
 *  - cap = 80: under the controller's 100 ms limit for a speed between two samples, with 20 ms of room for a late timer. So even a pointer that jumps to the edge
 *    between two looks still counts as arriving fast (it covered more than 240 DIPs in under 100 ms).
 *  - still = 2000: longer than every window in which the controller still follows a pointer that moved a moment ago (BOUNCE_WINDOW 1200, EXIT_WINDOW 700). */
const CALM = { fast: 16, near: 240, cap: 80, still: 2000 };
/** The wait before the next look at a focused window whose inputs are all quiet, from its pointer's distance to the nearest zone; 0 when it must be the fast look. With a handle the
 * zone can sit further in from the edge than the edge's own strip (handleBox), so the distance is shortened by that much. */
function calmWait(point, bounds, enabled, input) {
  let d = edgeDistance(point, bounds, enabled, input.sidebarSide);
  if (input.reveal === 'handle' && enabled.side) { const hit = handleBox(input.handle, bounds.height); d -= hit.inset + hit.w; }
  return d > CALM.near ? Math.min(CALM.cap, Math.floor(d / CORNER_REACH)) : 0;   // rounded down: never later than d / 10
}

/** The poller: one timer for the whole app, however many windows. 16ms while an Acira window that can use the edges is
 * focused with its pointer moving or near an edge (or an edge is showing); a slow look-around otherwise (CALM above for the focused window), so an idle browser does no
 * per-frame work.
 * `windows()` returns [{ window, state, emit(event), size(), holds(), suspended(), controller }] for every window. Optional: `pointerEvents()` (the window's own
 * pointer source, { point() } in content coordinates, when the system's answer cannot be trusted: Wayland, pointer-point.cjs; null otherwise) and `cursorRead(point)`
 * (every screen answer, so a constant (0, 0) is learned). */
function watchChromeEdges({ app, windows, screen, view, now = Date.now, schedule = setTimeout, cancel = clearTimeout, platform = process.platform }) {
  // `eased`: the armed timer waits longer than 16 ms only because a focused window is calm (CALM): wake() brings that look forward. `looking` / `again`: a wake from inside a look.
  let timer = null, stopped = false, asleep = false, eased = false, looking = false, again = false, lookedAt = -Infinity;
  const seen = new Map();
  const entryOf = item => { let entry = seen.get(item); if (!entry) { entry = { edge: createEdgeController({ now }), last: { top: false, side: false, pinned: { top: false, side: false } }, prime: { top: false, side: false }, listening: false }; seen.set(item, entry); } return entry; };
  // ACIRA_EDGE_TRACE (D144): the timer's real delay for a 16 ms look (the Windows timer), median and longest of 60.
  let lookAt = 0, looks = [];
  const step = () => {
    timer = null; eased = false; again = false; lookedAt = now();
    let eases = false;
    if (lookAt && looks.push(Date.now() - lookAt) > 59) { console.log('[edge-cadence]', looks.sort((x, y) => x - y)[30], looks[59]); looks = []; }
    let fast = false, soon = 250; const needy = new Set();   // 14.5: the windows that still need a look after this one
    for (const item of windows()) {
      const win = item.window;
      if (!win || win.isDestroyed?.()) { seen.delete(item); continue; }
      const entry = entryOf(item);
      // Windows: main's caption fallback (caption-watch.cjs) looks at the pointer on this tick whoever holds the keyboard; it can never break the poller.
      try { item.captionTick?.(); } catch {}
      if (!entry.listening) { entry.listening = true; const change = () => { entry.edge.geometryChanged(); wake(); }; for (const name of ['resize', 'move']) win.on?.(name, change); }
      // A fullscreen window is the only thing its display shows: another app holding the keyboard (the other monitor, Spotlight, a notification) must not stop
      // its edges, or the sidebar "would not reveal" until a click gave the window the keyboard back. `live()` is main's word for that (the window's Space is showing).
      const state = item.state, effective = view(state), focused = !!win.isFocused?.() || !!item.live?.(), peek = item.peek?.() || null;
      // Battery (b144): a window nobody can see (minimised or hidden) and that does not hold the keyboard can reveal nothing: no pointer can reach it. While nothing of it is
      // showing it costs no look at all; when no window needs a look the poller sleeps (no timer) and main wakes it (`wake()`) when a window is shown, restored or focused.
      // D198 (24 Nov, the founder's Mac): this used to skip a window whose INTERFACE page reads as hidden too (the interface's own page visibility, which main kept as `unseen`). In Seamless the
      // page view covers the whole window, so the interface reads as hidden while the window is plainly on screen: after one click in another app the poller slept and
      // nothing woke it, so the sidebar and the top bar never revealed. The interface's page visibility says nothing a pointer could use, so it no longer skips a window; only a
      // minimised or hidden one does (a window covered by another app is looked at, as before 14.4: the saving is the minimised / hidden / no-window cases).
      if (!focused && !entry.edge.active() && !entry.last.top && !entry.last.side && !entry.last.pinned.top && !entry.last.pinned.side && !entry.notchShown && !entry.cornerShown
        && (!!win.isMinimized?.() || win.isVisible?.() === false)) continue;
      needy.add(item);
      // Windows, Sidebar mode: the caption buttons' notch shows while the pointer is along the top (caption-notch.cjs; its own controller, the same rules as Seamless's top edge).
      // Nothing is sent to the interface: `item.notchShown(shown)` is main's caption overlay going visible or transparent.
      const notchInput = item.notch?.() || null;
      if (notchInput || entry.notchShown) {
        const notch = entry.notchWatch ??= require('./caption-notch.cjs').createCaptionNotch({ now });
        const shown = notch.sample({
          point: focused || notch.active() ? screen.getCursorScreenPoint() : null, bounds: win.getContentBounds(), focused,
          suspended: !!item.suspended?.() || !!win.isMinimized?.() || !!win.isFullScreen?.(), active: !!notchInput?.active, hidden: !!notchInput?.hidden,
          speed: item.speed?.() || 'premium', pressed: !!item.pressed?.(), maximized: !!win.isMaximized?.(), height: item.corner?.()?.height,
        });
        // Compared with what main's caption actually is, not with what this poller told it last: main resets its own state when the layout leaves the mode (a docked right sidebar,
        // full screen, a view switch), and a poller that remembers "shown" would never say so again, leaving the notch hidden under a pointer resting at the top.
        const current = item.notchIsShown ? !!item.notchIsShown() : !!entry.notchShown;
        if (shown !== current) item.notchShown?.(shown);
        entry.notchShown = shown;
        if ((notchInput?.active && focused) || notch.active()) fast = true;
      }
      // Windows, 13.7: the corner watch (caption-notch.cjs createCaptionCorner). A caption hidden over the page (Seamless, Hide the toolbar, the notch) shows its buttons the
      // moment the pointer is in their corner, whether or not this window has the keyboard. Told to main after the toolbar's own news below (`reportCorner`), so the overlay
      // is painted once, over the toolbar when one is coming or in its box when none is. While the corner is hidden and nothing else keeps the fast cadence, the poller looks
      // sooner the closer the pointer is to it, so the corner is seen within a tick of the pointer reaching it even in a window that is not in front.
      const cornerInput = item.corner?.() || null;
      let reportCorner = () => {};
      if (cornerInput || entry.cornerShown) {
        const watch = entry.cornerWatch ??= require('./caption-notch.cjs').createCaptionCorner({ now });
        const watching = !!cornerInput?.active, point = watching || watch.active() ? screen.getCursorScreenPoint() : null, box = win.getContentBounds();
        const shown = watch.sample({
          point, bounds: box, suspended: !!item.suspended?.() || !!win.isMinimized?.() || !!win.isFullScreen?.(), active: watching, hidden: !!cornerInput?.hidden,
          height: require('./caption-notch.cjs').rowOf(win) || require('./caption-notch.cjs').slimRow(), speed: item.speed?.() || 'premium', pressed: !!item.pressed?.(), maximized: !!win.isMaximized?.(),
        });
        if (watch.active()) fast = true;
        else if (watching && cornerInput.hidden) soon = Math.min(soon, cornerLook(require('./caption-notch.cjs').cornerDistance(point, box, cornerInput.height, true)));
        reportCorner = () => { const current = item.cornerIsShown ? !!item.cornerIsShown() : !!entry.cornerShown; if (shown !== current) item.cornerShown?.(shown); entry.cornerShown = shown; };
      }
      const input = { view: effective, vertical: !!(state?.settings?.verticalTabs || (state?.settings?.shelf && state?.settings?.verticalTabs !== true)), sidebarSide: state?.settings?.sidebarSide === 'right' ? 'right' : 'left', docked: !!item.docked?.(), edges: item.edges?.() || { top: true, side: true }, peek, topAuto: !!item.topAuto?.(), strip: !!item.strip?.(), speed: item.speed?.() || 'premium', miniRail: !!item.miniRail?.(), reveal: item.reveal?.() || 'edge', handle: item.handle?.() || null, carrying: !!item.carrying?.() };
      const enabled = enabledEdges(input);
      // Beta 14 T: the handle's layer is told what the poller knows (whether a handle is wanted, whether the pointer is near it or on it, whether the sidebar is out) on every look; it changes only what changed.
      const handleOn = input.reveal === 'handle' && enabled.side && !item.suspended?.() && !win.isMinimized?.();
      const tellHandle = (near = false, over = false, sideShown = false) => { try { item.handleLayer?.({ on: handleOn, near, over, sideShown }); } catch {} };
      // ACIRA_EDGE_TRACE: what the controller is told (view, layout, the switches) and what that allows, whenever it changes.
      if (TRACE) { const line = JSON.stringify({ ...input, enabled }); if (line !== entry.input) { entry.input = line; console.log('[edge-input]', Date.now(), line); } }
      // Nothing to watch in a view whose edges are all off (Full with a closed sidebar, by default): no per-frame work.
      const idle = !entry.edge.active() && !entry.last.top && !entry.last.side && !entry.last.pinned.top && !entry.last.pinned.side, edgesOn = enabled.top || enabled.side;
      // 13.10: a window that does not hold the keyboard is not necessarily one nobody is using (a second monitor, a snapped pair, after a popup, a toast, the taskbar): when the pointer
      // is demonstrably on it (the window's own views are getting it, `item.pointerOver`; a window another app covers gets nothing) its edges work as in the window in front. Looked at
      // sparsely while the pointer is far from them (the pointer's distance to an edge sets the next look, as for the caption's corner), every frame as it comes near.
      const content = win.getContentBounds(), events = item.pointerEvents?.() || null;
      const bounds = events ? { x: 0, y: 0, width: content.width, height: content.height } : content;
      let point = null, readAt = 0, usable = focused;
      if (!focused && item.pointerOver && edgesOn && !item.suspended?.() && !win.isMinimized?.() && win.isVisible?.() !== false) {
        point = events ? events.point() : screen.getCursorScreenPoint(); readAt = now();
        if (!events) item.cursorRead?.(point);
        const over = !!point && (events ? true : !!item.pointerOver(point, content)), at = now();
        if (over) entry.overAt = at;
        // A push out across the edge (onto the neighbouring monitor, where the pointer is no longer over this window) is still the window's pointer for as long as the controller
        // follows it (EXIT_WINDOW): the overshoot that stops just past the edge, or comes back, reveals as it does in the window in front.
        // 13.10 (laptop, 15 Nov: the unfocused top bar came down and hid itself ~0.75 s later with the pointer still on it, 5 of 5): once the toolbar is down the pointer rests on its blank
        // part, a window drag region, and Windows delivers no pointer events from a drag region, so the witness goes quiet while the pointer is plainly on the window. While this poller is
        // showing the toolbar, the pointer inside the toolbar's own box is still the window's (it was witnessed there when the reveal began, and the same gesture holds it). Leaving the box
        // lets the witness answer again (the page, the interface) or runs the EXIT_WINDOW out (off the window), as before.
        // 14.9 (tester, 14.8: the floating sidebar went away with the pointer still on it): the sidebar has such regions too (its top band, the Favorites band, its foot with the profile and
        // workspace controls, the address block of Sidebar + address). The interface says where they are while the sidebar is out (`sideDrags`: boxes in the window's content, DIPs;
        // src/ui/sidebarStays.ts), and a shown sidebar is held the same way while the pointer rests in one of them. Anywhere else on the sidebar the rule is as before: covered = gone.
        const bar = !over && !!point && !!entry.last.top ? (item.size?.()?.topHeight || 0) : 0;
        const onBar = bar > 0 && point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bar;
        const drags = !over && !!point && !!entry.last.side ? (item.sideDrags?.() || []) : [];
        const onSide = drags.some(r => point.x - bounds.x >= r.x && point.x - bounds.x < r.x + r.width && point.y - bounds.y >= r.y && point.y - bounds.y < r.y + r.height);
        if (over || onBar || onSide) entry.overAt = at;
        const recent = !over && !onBar && !onSide && !!entry.overAt && at - entry.overAt <= EXIT_WINDOW;
        if (idle) {
          const look = cornerLook(edgeDistance(point, bounds, enabled, input.sidebarSide));
          if ((!over && !recent) || look > 16) { soon = Math.min(soon, look); tellHandle(false, false, false); reportCorner(); continue; }
        }
        usable = over || recent || onBar || onSide;
        if (TRACE && usable !== entry.unfocusedOver) { entry.unfocusedOver = usable; console.log('[edge-unfocused]', Date.now(), JSON.stringify({ over: usable, point })); }
      }
      if (!(usable && edgesOn) && idle) {
        tellHandle(false, false, false); reportCorner();
        // 14.5 (battery): a window with every edge off (Full view by default: nothing reveals) and no caption notch or corner to watch has nothing a look could change; edge
        // enabling comes only from the window's state (settings, view, tabs), so main wakes the poller on each state change (`wake()`, main.cjs broadcast). Windows keeps its look
        // (`item.needsLook`): the caption fallback (caption-watch.cjs) rides this tick.
        if (!edgesOn && !notchInput && !entry.notchShown && !cornerInput && !entry.cornerShown && !item.needsLook?.()) needy.delete(item);
        continue;
      }
      if (TRACE) { const line = JSON.stringify({ pressed: !!item.pressed?.(), engaged: !!item.engaged?.(), ...item.why?.() }); if (line !== entry.intent) { entry.intent = line; console.log('[edge-intent]', Date.now(), line); } }
      // Wayland (pointer-point.cjs): the system never says where the pointer is (Electron answers {0,0}), so the window's own pointer events do. They are in the
      // window's content coordinates, so the box is the content's size at the origin: only the width and height of getContentBounds() are used, never its x and y (on Wayland
      // those are a made-up constant, and an event's globalX / globalY are its x and y plus that same made-up origin). Everywhere else: as it always was.
      const wanted = usable || entry.edge.active();
      if (!point && wanted) { point = events ? events.point() : screen.getCursorScreenPoint(); readAt = now(); if (!events) item.cursorRead?.(point); }
      if (TRACE) { const line = JSON.stringify({ mode: events ? 'events' : 'screen', point, bounds }); if (line !== entry.pointerLine && Date.now() - (entry.pointerAt || 0) >= 250) { entry.pointerLine = line; entry.pointerAt = Date.now(); console.log('[edge-point]', Date.now(), line); } }
      const told = {
        point,
        readAt: readAt || undefined,
        bounds,
        band: !events && win.isFullScreen?.() ? Math.max(0, bounds.y - (screen.getDisplayMatching?.(bounds)?.bounds.y ?? bounds.y)) : 0,
        focused: usable,
        suspended: !!item.suspended?.() || !!win.isMinimized?.(),
        ...input,
        keys: item.keys?.() || { top: false, side: false },
        holds: item.holds?.() || { top: false, side: false },
        size: item.size?.() || { topHeight: 0, sideWidth: 0 },
        // 14.9: for the top bar the caption's corner is the buttons' own (caption-notch.cjs barCorner): the corner watch above shows the buttons there, the bar comes when its edge is asked anywhere left of it. The corner
        // is theirs for as long as the caption is one that hides over the page, shown at the moment or not (main's own box is only there while they are hidden: a pointer resting on the shown buttons asked for the bar).
        caption: cornerInput?.active ? require('./caption-notch.cjs').barCorner(require('./caption-notch.cjs').corner(cornerInput.height)) : (item.caption?.() || null),
        pressed: !!item.pressed?.(),
        engaged: !!item.engaged?.(),
        ...(input.strip ? { keepTop: item.stripKeep?.() || STRIP_KEEP, leave: stripLeaveFor(input.speed) } : {}),
      };
      // 14.8, the wall: only where the system says where the pointer is (never from the window's own events: Wayland), only with the whole edge as the zone (not the handle, not Never), and
      // only with no page under the pointer. A page that reaches the window's edge (full screen) says what is under the pointer a moment AFTER the screen says where it is: a reveal
      // with no wait could come before its word that a control is there, so over a page the wait is today's.
      const displays = screen.getAllDisplays ? () => screen.getAllDisplays() : null, mayWall = !events && input.reveal === 'edge' && enabled.side && !!point;
      told.wall = mayWall && desktopWall({ point, bounds, side: input.sidebarSide, displays, platform }) && !item.pageUnder?.();
      if (mayWall) told.wallAhead = () => wallEdge({ y: point.y, bounds, side: input.sidebarSide, displays, platform });
      // 14.9: near the side edge the controller is told whether a page lies under the pointer (the zone over a page is only the last two columns) and what lies beyond the edge
      // (the push out and the bounce back only toward another display). Asked only for a pointer within reach of that edge, as the wall is.
      if (point && !events) {
        const inward = input.sidebarSide === 'right' ? bounds.x + bounds.width - 1 - point.x : point.x - bounds.x;
        if (inward >= 0 && inward < EDGE.side) told.pageUnder = !!item.pageUnder?.();
        if (inward < 0 && inward > -(EXIT.side + 8)) told.beyond = sideBeyond({ y: point.y, bounds, side: input.sidebarSide, displays, platform });   // read as it crosses out (a bounce back needs a crossing)
      } else if (point && events) {
        const inward = input.sidebarSide === 'right' ? bounds.width - 1 - point.x : point.x;
        if (inward >= 0 && inward < EDGE.side) told.pageUnder = !!item.pageUnder?.();
      }
      const result = entry.edge.sample(told);
      tellHandle(!!result.handle?.near, !!result.handle?.over, !!result.handle?.sideShown || entry.edge.pinned('side'));
      const pinned = { top: entry.edge.pinned('top'), side: entry.edge.pinned('side') };
      if (TRACE && (result.top !== entry.last.top || result.side !== entry.last.side)) console.log('[edge]', Date.now(), JSON.stringify({ top: result.top, side: result.side, why: result.why, focused, usable, view: effective }));
      // A page that covers the whole window leaves the interface with nothing to paint, and Chromium stops giving it frames (about
      // 3 a second): the first reveal would wait half a second for one. While the pointer dwells on an edge, the page gives up
      // one pixel, which wakes the interface; the reveal's own layout (or the pointer leaving) puts it back.
      const dwelling = ZONES.some(zone => entry.edge.phase(zone) === 'dwelling');
      if (dwelling && !entry.waking) { entry.waking = true; item.wake?.(true); }
      // The page gives its pixel back when nothing is dwelling AND nothing is showing: it stayed one short at the bottom when the dwell ended in a
      // reveal that left the page's bounds as they were (the reveal's own layout then has nothing to change), now that a fullscreen Seamless page covers the whole window.
      else if (entry.waking && !dwelling && !entry.edge.active()) { entry.waking = false; item.wake?.(false); }
      // 13.10: a rest that is about to reveal says so a little ahead (edge-reveal.cjs PRIME_LEAD): the interface takes the page's picture meanwhile, so the reveal finds it ready.
      // Only while the edge is not showing yet; told on change, so a rest that ends without a reveal tells it to let the picture go. Told BEFORE the reveal's own event (a reveal ends the prime in the same look): the last thing said at a reveal stays the chrome-edge.
      const prime = { top: !!result.prime?.top && !result.top, side: !!result.prime?.side && !result.side };
      if (prime.top !== entry.prime.top || prime.side !== entry.prime.side) { entry.prime = prime; item.emit({ type: 'chrome-edge-prime', prime }); }
      if (result.top !== entry.last.top || result.side !== entry.last.side || pinned.top !== entry.last.pinned.top || pinned.side !== entry.last.pinned.side) {
        entry.last = { top: result.top, side: result.side, pinned };
        item.emit({ type: 'chrome-edge', top: result.top, side: result.side, pinned });
      }
      reportCorner();
      // 14.7 (battery): may this window's next look wait (CALM)? Only for the window that holds the keyboard, on a system that says where the pointer is (never from the window's
      // own events: Wayland; and an answer of exactly 0, 0 counts as no answer, which also keeps a Linux session that only ever says so on the fast looks it is recognised by),
      // with no caption watch riding the look (all of Windows: needsLook, the notch, the corner). Everything else is the fast look, as before.
      const where = point ? `${point.x},${point.y},${bounds.x},${bounds.y},${bounds.width},${bounds.height}` : '', seenAt = now();
      if (where !== entry.where) { entry.where = where; entry.movedAt = seenAt; }
      let wait = 0;
      if (!!win.isFocused?.() && !events && point && !(point.x === 0 && point.y === 0) && seenAt - entry.movedAt >= CALM.still
        && !notchInput && !entry.notchShown && !cornerInput && !entry.cornerShown && !item.needsLook?.()
        && !entry.edge.active() && !result.top && !result.side && !prime.top && !prime.side && !entry.waking
        && !told.keys.top && !told.keys.side && !told.holds.top && !told.holds.side && !told.pressed && !told.carrying) wait = calmWait(point, bounds, enabled, input);
      if (wait > CALM.fast) { soon = Math.min(soon, wait); eases = true; } else fast = true;
    }
    lookAt = TRACE && fast ? Date.now() : 0;
    asleep = !fast && needy.size === 0;
    if (!stopped && !asleep) { eased = !fast && eases; timer = schedule(tick, fast ? 16 : soon); }
    timer?.unref?.();
  };
  // One window's trouble (a getter that throws mid-close, a bad cursor read) must never stop the poller for every window: it would end every edge reveal and the Windows
  // caption's fallback with it, with no sign. The next look comes 250 ms later; the first line of each distinct trouble is written down.
  let lastTrouble = '';
  const tick = () => {
    looking = true;
    try { step(); } catch (error) {
      const text = String(error?.message || error).slice(0, 200);
      if (text !== lastTrouble) { lastTrouble = text; try { console.warn('The edge poller skipped a look:', text); } catch {} }
      if (!stopped && !timer) { timer = schedule(tick, 250); timer?.unref?.(); }
    } finally { looking = false; }
    // Something changed while this look was being taken (it may have been read already): the next one is not left to a slow timer, or to none. Never at once from here (a look
    // that made its own change would then run again without a pause): a fast look from now.
    if (again && !stopped) { again = false; if (timer) wake(); else { asleep = false; timer = schedule(tick, CALM.fast); timer?.unref?.(); } }
  };
  app.whenReady().then(() => { if (!stopped && !timer) { timer = schedule(tick, 250); timer?.unref?.(); } });
  app.on('will-quit', () => { stopped = true; if (timer) cancel(timer); });
  /** Battery (b144): a window may need looks again (shown, restored, focused, seen again, a new one), and 14.7: something the look reads changed (a key, a pin, a press, a popup,
   * the layout, the window's box: main calls this where it changes). A sleeping poller looks at once; a calm window's slow look is dropped and the look comes at once, never closer
   * than 16 ms after the one before it (so no burst of changes can make more looks than before). While the looks are 16 ms apart, or the slow one belongs to an unfocused window,
   * nothing happens, as before. */
  const wake = () => {
    if (stopped) return;
    if (looking) { again = true; return; }
    if (timer && !eased) return;
    const soonest = timer ? Math.max(0, CALM.fast - (now() - lookedAt)) : 0;
    if (timer) cancel(timer);
    eased = false; asleep = false; timer = schedule(tick, soonest); timer?.unref?.();
  };
  return { tick, wake, sleeping: () => asleep && !timer, pin: (item, zone, on) => { entryOf(item).edge.pin(zone, on); wake(); }, dismiss: (item, zone) => { entryOf(item).edge.dismiss(zone); wake(); }, pinned: (item, zone) => !!seen.get(item)?.edge.pinned(zone), entryFor: item => seen.get(item) };
}

module.exports = { STRIP_KEEP, STRIP_LEAVE, stripLeaveFor, WALL, desktopWall, wallEdge, CALM, calmWait, createEdgeController, watchChromeEdges, enabledEdges, handleGeometry, handleFraction, revealOf, HANDLE, REVEAL_MODES, cornerLook, edgeDistance, CORNER_REACH, PRIME_LEAD, PRIME_SPEED, WAITS, waitsFor, EDGE, DWELL, DWELL_PUSH, APPROACH, SWEEP, ENGAGED_PUSH_SWEEP, EXIT, EXIT_DWELL, EXIT_WINDOW, EXIT_FROM, BOUNCE, BOUNCE_WINDOW, GRACE, KEY_GRACE, MIN_VISIBLE, LOCKOUT, LEEWAY, OUTSIDE, OUTSIDE_CAP, ENGAGED_DWELL, ENGAGED_PUSH };
// 14.9 (the slim strip): what lies beyond the side edge, and the travel into the window that ends a side dwell.
Object.assign(module.exports, { sideBeyond, FLOAT_GAP, INWARD, LOOK_SIDE });
