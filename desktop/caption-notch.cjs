'use strict';
// Windows, Sidebar mode: the page goes to the top of the window and the three caption buttons (minimise, maximise, close) sit in a small notch at its top-right
// corner. The notch is the window's own caption overlay (platform.cjs titleBarOverlay: native buttons, so dragging, double-click to maximise and Windows' snap
// layouts on the maximise button keep working), drawn in the frame's colour over the page. It shows ONLY while the pointer is along the top of the window and is
// transparent the rest of the time (founder, 7 Nov 2026).
//
// The page is a native view stacked above the interface, so the interface never sees the pointer at the window's top edge: main watches the cursor, as it does for
// Seamless's edges. The rules are Seamless's top edge, unchanged (edge-reveal.cjs: rest in the top 8 px for 90 ms, a fast arrival or a push against the edge for 40 ms, a
// pass along the edge is not a rest, a grace before it goes, a lock-out against flicker, nothing while a button is held, the corner where the buttons are shows at once
// so they are back under the pointer before a click can land where they were). Only what they act on differs: here the controller's "top" is the caption overlay, not a
// toolbar, and nothing in the interface changes, so there is no layout move, view transition or repaint to get wrong.
//
// A hidden notch is a dead corner (the overlay is native and takes the pointer), which is why the corner itself shows it: a page's own top-right control can never be
// clicked "through" an invisible button. While it is hidden, minimise and maximise are switched off and close is refused (caption-guard.cjs, main.cjs's 'close'
// handler). The buttons are switched on or off only while the overlay is transparent and in the same tick as its colours, so the notch appears and goes as ONE
// piece (a 200 ms delayed switch-on made every reveal a narrow box with two buttons, then a wider one with three: founder's recording of beta.13).

const { createEdgeController } = require('./edge-reveal.cjs');

/** The notch: three 46 px buttons wide, 34 px tall. The interface's NOTCH_HEIGHT (src/ui/addressInSidebar.ts) is the same number: it is the caption overlay's height. */
const NOTCH = { width: 138, height: 24 };
/** The corner that shows a hidden notch at once (a little wider and taller than the buttons: the pointer is never over an invisible button). */
const CORNER = { width: 144, height: 36 };
/** D187 (Windows, 14.4): the corner shows a hidden notch only from its top STRIP, this many DIPs from the window's top edge (Seamless's own top zone, edge-reveal.cjs EDGE.top), not from the
 * whole 144 x 36 box: a pointer going to a page's control under the corner (a PDF viewer's three dots) used to bring the buttons over it. */
const CORNER_STRIP = 8;
/** 14.9 (the same tester's report, studied again): three more things kept the buttons over a page's control.
 *  1. The strip showed them AT ONCE: a hand that overshot a control a little (the top 8 DIP are 26 DIP above a PDF viewer's dots) brought them down on it. The strip now asks as the rest of the top edge does (`rest`: a
 *     rest, a push or a fast arrival; edge-reveal.cjs), and at once only where a button really is under the pointer: the hit regions Windows keeps for the hidden buttons (`now`, caption-guard.cjs
 *     hiddenHitRegions; the throw into the corner of a maximised window lands in one).
 *  2. Once shown they stayed while the pointer was anywhere in a 42 DIP band across the whole window: on the control itself. They are kept by the pointer ON them (KEEP), by one still asking at the top edge, and for
 *     TRAVEL ms by one on its way to them along the band.
 *  3. They left 300 to 400 ms after the pointer did, later than the click on the control they covered. LEAVE is their own, shorter, grace. */
const KEEP_LEEWAY = 8, TRAVEL = 700;
const LEAVE = { premium: { grace: 150, minVisible: 250 }, fast: { grace: 100, minVisible: 180 } };
const leaveFor = speed => (speed === 'fast' || speed === 'off' ? LEAVE.fast : LEAVE.premium);
const corner = (height, maximized = false) => cornerOf({ width: CORNER.width, height: Math.max(CORNER.height, Math.round(height || 0)), strip: CORNER_STRIP }, maximized);
/** A hidden caption's corner box with the rest rule and the buttons' own hit regions (main's box for the top bar's controller goes through here too: edge-reveal.cjs's poller). */
function cornerOf(box, maximized = false) { return { ...box, rest: true, now: require('./caption-guard.cjs').hiddenHitRegions({ maximized: !!maximized }) }; }
/** The same corner for the controller of a hidden top BAR (Seamless, Hide the toolbar): `own`, the corner is the buttons' own and asks nothing of the bar. Until 14.9 the corner brought the whole bar down with the
 * buttons, over the page's controls; the buttons alone come from the corner now (the corner watch below), the bar from a rest or a push at the top edge anywhere left of it. */
const barCorner = box => ({ ...box, rest: true, own: true, now: [] });
/** The row the alone-standing buttons of a window have right now (main's setCaption says: the slim NOTCH.height, or the top bar's height when the bar was already on its way), 0 when they are hidden or on a toolbar. */
const rows = new WeakMap();
const noteRow = (window, height) => { if (window) rows.set(window, Math.max(0, Math.round(height || 0))); };
const rowOf = window => (window && rows.get(window)) || 0;
/** What keeps shown buttons: the pointer on their row (`height` tall, the three buttons and the box's margin wide, with a little leeway to their left). */
const keepFor = (height, travel = TRAVEL) => ({ width: CORNER.width + KEEP_LEEWAY, height: Math.max(slimRow(), Math.round(height || 0)), travel });
/** The slim row on this PC: NOTCH.height (24) unless Windows' own caption height here is larger (caption-guard.cjs slimRow, caption-metrics.cjs). */
function slimRow() { return require('./caption-guard.cjs').slimRow(); }

/** One per window. `sample()` is called every poll with what main can see and returns whether the notch shows.
 * Input: point (global cursor, DIPs, or null), bounds (the window's content bounds), focused, suspended (minimised, fullscreen, an HTML-fullscreen page), active (this
 * window is in Sidebar mode on Windows), hidden (the notch is hidden now: the corner shows it), speed ('premium' | 'fast' | 'off'), pressed (a button is held). */
function createCaptionNotch({ now = Date.now } = {}) {
  const edge = createEdgeController({ now });
  let beside = 0;
  return {
    sample({ point, bounds, focused, suspended, active, hidden, speed, pressed, maximized, height }) {
      const row = slimRow();
      // 14.9: only a pointer INSIDE the window asks for the notch or keeps it (a window among other windows: a hand that overshot the top edge and came back down on a page's control brought the buttons with it,
      // by the rules made for a neighbouring monitor). One exception, so an overshoot past the buttons themselves does not lose them: a pointer just outside the window beside the SHOWN buttons (above or right of
      // them, 200 DIP at most, 2.5 s at most) still counts as on them.
      let seen = point;
      if (point && bounds) {
        const inside = point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;
        if (inside) beside = 0;
        else {
          const right = bounds.x + bounds.width, near = !hidden && point.x >= right - CORNER.width - KEEP_LEEWAY && point.x < right + 200 && point.y >= bounds.y - 200 && point.y < bounds.y + row;
          if (near && !beside) beside = now();
          seen = near && now() - beside <= 2500 ? { x: Math.min(right - 1, point.x), y: Math.max(bounds.y, point.y) } : null;
        }
      }
      return edge.sample({
        point: seen, bounds, band: 0, focused, speed, pressed: !!pressed,
        suspended: !active || !!suspended,
        // The controller's Seamless top edge with the side edge off: the notch is the only thing it reveals.
        view: 'seamless', vertical: true, docked: true, edges: { top: true, side: false }, peek: {},
        keys: { top: false, side: false }, holds: { top: false, side: false }, engaged: false,
        size: { topHeight: row, sideWidth: 0 },
        // Keeping it open: the pointer on the buttons themselves (or still at the top edge, or on its way to them), and their own leave.
        keepTop: keepFor(row), leave: leaveFor(speed),
        caption: hidden ? corner(0, maximized) : null,
      }).top;
    },
    /** Hide now (Esc is not needed: the pointer leaving does it); it stays hidden until the pointer has left the zone. */
    dismiss() { edge.dismiss('top'); },
    /** Is the notch showing or about to (the poller keeps its fast cadence while so). */
    active: () => edge.active(),
  };
}

/** 13.7, the corner watch: every caption hidden over the page (Seamless and Hide the toolbar, whose hidden caption only the interface's toolbar brought back, and this
 * notch) shows its buttons the moment the pointer is in their corner, in that same poller tick, whether or not the window has the keyboard. A hidden caption's buttons are still
 * Windows' hit regions: under the pointer they were drawn as a hover colour with no glyph (an empty grey square, a red close) until the toolbar's round trip through the
 * interface brought them back (94 to 176 ms measured) or, in a window that is not in front (the edge rules ignore its pointer), the 1.2 s corner fallback did (caption-watch.cjs),
 * in its box. Windows' own buttons answer in a window that is not in front, so this one does too. The rules are the edge controller's top in `cornerOnly`: only the corner shows
 * it, it stays while the pointer is along the caption band, then the grace, nothing while a button is held. Main ORs it with the notch above, or with the interface's layout.
 * Input: point, bounds, suspended (minimised, full screen, an HTML-fullscreen page), active (the caption is over the page on Windows), hidden (it is hidden now: the corner
 * shows it), height (the caption overlay's height), speed, pressed. Returns whether the buttons show. */
function createCaptionCorner({ now = Date.now } = {}) {
  const edge = createEdgeController({ now });
  return {
    sample({ point, bounds, suspended, active, hidden, height, speed, pressed, maximized }) {
      const band = Math.max(slimRow(), Math.round(height || 0));   // the row the buttons really have: slim, or the top bar's when it was already coming (main.cjs setCaption, through the poller)
      return edge.sample({
        point, bounds, band: 0, focused: true, speed, pressed: !!pressed, cornerOnly: true,
        suspended: !active || !!suspended,
        view: 'seamless', vertical: true, docked: true, edges: { top: true, side: false }, peek: {},
        keys: { top: false, side: false }, holds: { top: false, side: false }, engaged: false,
        size: { topHeight: band, sideWidth: 0 },
        // (no travel allowance here: these buttons come from their own corner, the pointer is already on them)
        keepTop: keepFor(band, 0), leave: leaveFor(speed),
        caption: hidden ? corner(band, maximized) : null,
      }).top;
    },
    /** Is it showing or about to (the poller keeps its fast cadence while so). */
    active: () => edge.active(),
  };
}

/** How far the pointer is from a hidden caption's corner, in DIPs (0 inside): the poller looks more often the closer it is (edge-reveal.cjs). */
function cornerDistance(point, bounds, height, strip = false) {
  if (!point || !bounds) return Infinity;
  // D187: the reveal is the top strip of the corner only, so the pointer's distance is to that strip (the poller looks often only near what can reveal).
  const h = strip ? CORNER_STRIP : Math.max(CORNER.height, Math.round(height || 0)), x0 = bounds.x + bounds.width - CORNER.width, x1 = bounds.x + bounds.width, y0 = bounds.y, y1 = bounds.y + h;
  return Math.hypot(Math.max(x0 - point.x, 0, point.x - x1), Math.max(y0 - point.y, 0, point.y - y1));
}

module.exports = { createCaptionNotch, createCaptionCorner, cornerDistance, cornerOf, barCorner, noteRow, rowOf, slimRow, keepFor, leaveFor, NOTCH, CORNER, CORNER_STRIP, KEEP_LEEWAY, TRAVEL, LEAVE, corner };
