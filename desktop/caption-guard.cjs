'use strict';
// Windows: the caption overlay's buttons (minimise, maximise, close) while they are transparent. A transparent button is still a native hit region, so while
// the caption is hidden (Seamless's hidden caption, Hide the toolbar, the Sidebar-mode notch between reveals) minimise and maximise are switched off and a click on
// them does nothing; close is refused in main's 'close' handler. This module owns ONLY the order of those calls against the overlay's colours, and keeps them true.
//
// One step (13.2): Windows draws the caption buttons itself, and a window that cannot be minimised has no minimise button, so the box they sit on is two buttons
// wide. beta.13.1 put the colours on at once and switched minimise and maximise back on 200 ms later from a timer: every reveal was a narrow box, then a wider one.
// The rule now, both ways: the buttons are only switched on or off while the overlay is transparent, and all of it happens in one tick.
//   showing: minimise and maximise come back first (nothing is visible yet), then the colours go on, so the first visible frame is the full box;
//   hiding:  the colours go transparent first, then the buttons are switched off, then the same transparent colours once more (so the overlay is
//            re-applied after the buttons' own re-layout), so no frame ever shows a box that changed width.
//
// Level, not edge (13.2, "the buttons vanished"): `apply` is called with the state that is WANTED and makes the window match it, whatever happened before. It no longer
// trusts a `flipped` flag: a missed flip, a window that was not there at the time, or flags that something else reset would leave the buttons off under a visible
// overlay for ever. Visible: both flags are on (read back, and set if they are not). Hidden: both are off and what to give back is remembered once.

/** D187 (Windows, 14.4) meant a hidden overlay to be 2 DIP tall, so that the transparent buttons' hit regions would leave the page's corner. They did not: Electron uses an overlay height only when it is ABOVE
 * Windows' own caption height (45.2.1, shell/browser/ui/views/win_frame_view.cc TitlebarHeight: `if (custom_height > TitlebarMaximizedVisualHeight())`, SM_CYCAPTION, 23 DIP at Windows' own metrics) and otherwise
 * falls back to the default, which is TALLER (23 + the 8 DIP frame - 1 = 30 in a floating window). 14.9: the hidden overlay asks for the smallest height the engine honours, one above that 23. The buttons that
 * are in the row while hidden (win_caption_button_container.cc UpdateButtons: Close always; Restore while the window is maximised, because the guard below leaves a maximised window its maximise flag; minimise
 * and maximise are out while they are switched off) keep a hit region of that height whatever colour they are given, and under the pointer Close is painted solid red with no glyph (win_caption_button.cc
 * OnPaintBackground). `hiddenHitRegions` says where they are, so the corner can show the buttons the moment the pointer is on one (caption-notch.cjs): there is never an unseen button under the pointer. */
const CAPTION_SYSTEM_HEIGHT = 23, HIDDEN_OVERLAY_HEIGHT = CAPTION_SYSTEM_HEIGHT + 1, CAPTION_BUTTON_WIDTH = 46;
/** Windows' own caption height on this PC (caption-metrics.cjs: 23 unless the title bar or the text size was made larger), and the slim row: one above it, the smallest overlay height the engine honours
 * here. The row of a hidden overlay and of buttons that stand alone over the page (main.cjs setCaption). */
const systemHeight = () => Math.max(CAPTION_SYSTEM_HEIGHT, require('./caption-metrics.cjs').systemCaptionHeight());
const slimRow = () => systemHeight() + 1;
function hiddenOverlayHeight({ platform = process.platform, hidden, height }) {
  return platform === 'win32' && hidden ? slimRow() : height;
}
/** The rectangles Windows answers as a caption button while the overlay is hidden, measured from the window's top-right corner: { width (from the right edge), top, height }. One box: Close (46 wide) in a
 * floating window, Restore and Close (92) in a maximised one. Its height is what the engine makes of `overlayHeight` (above the system's 23: that height; otherwise the default, 31 down from the top of a floating window). */
function hiddenHitRegions({ maximized = false, overlayHeight = slimRow() } = {}) {
  const system = systemHeight(), height = overlayHeight > system ? overlayHeight : maximized ? system : system + 8;
  return [{ width: CAPTION_BUTTON_WIDTH * (maximized ? 2 : 1), top: 0, height }];
}

function createCaptionGuard({ platform = process.platform, window }) {
  let held = null;
  const live = () => { const w = window(); return w && !w.isDestroyed() ? w : null; };

  /** Hidden: minimise and maximise off, remembering what to give back the first time. A maximised window keeps its maximise flag (the restore button needs it). Already
   * held: only what has come back on since (nothing, normally) is switched off again. Returns whether it changed a flag. */
  function hold(w) {
    let changed = false;
    if (!held) held = { min: w.isMinimizable(), max: w.isMaximized() ? null : w.isMaximizable() };
    if (w.isMinimizable()) { w.setMinimizable(false); changed = true; }
    if (held.max !== null && w.isMaximizable()) { w.setMaximizable(false); changed = true; }
    return changed;
  }

  /** Visible: both on, now. Whatever was remembered is given back, and anything still off is switched on (the main window is never created without them). Returns whether
   * it changed a flag. */
  function release(w) {
    let changed = false;
    held = null;
    if (!w.isMinimizable()) { w.setMinimizable(true); changed = true; }
    if (!w.isMaximizable()) { w.setMaximizable(true); changed = true; }
    return changed;
  }

  return {
    /** The one place the caption changes. `hidden`: what is wanted. `paint()`: puts the overlay's colours on (or takes them off) for this state; called exactly once
     * per call (twice when hiding and a button had to change: the second call, `paint(true)`, re-applies the overlay after the buttons' own re-layout, bypassing main's
     * "already applied" check), the buttons are changed on the transparent side of it. */
    apply({ hidden, paint }) {
      const w = platform === 'win32' ? live() : null;
      if (!w) { paint(false); return; }
      // A fullscreen or minimised window has no caption on screen and Windows rewrites its style bits around it: the buttons are put right when it is back (main re-sends on 'restore'
      // and 'leave-full-screen'), not while it is away.
      let away = false;
      try { away = w.isFullScreen() || w.isMinimized(); } catch {}
      if (away) { paint(false); return; }
      if (hidden) { paint(false); if (hold(w)) paint(true); }
      else paint(release(w));
    },
    /** Are minimise and maximise switched off at the moment (tests, diagnostics, the guard rig). */
    held: () => held !== null,
  };
}

module.exports = { createCaptionGuard, hiddenOverlayHeight, hiddenHitRegions, slimRow, HIDDEN_OVERLAY_HEIGHT, CAPTION_SYSTEM_HEIGHT };
