'use strict';
// Windows only. A maximized window with an auto-hide taskbar: Windows (and Chromium, hwnd_message_handler.cc, "so the window isn't treated as a fullscreen app")
// keeps the window's client area 2 px short of the screen edge the taskbar hides at, so the pointer can still reach the taskbar and bring it up. Those 2 px belong
// to the window but not to anything Acira draws, so the window's backdrop (acrylic, Mica) shows through them: a thin light line (16 Dec report). The strip itself
// must stay (it is what lets the taskbar slide up); while it is there the window is drawn solid, as every window without a backdrop is, so the 2 px are the frame's
// own colour and not the desktop's.
const THIN_MIN_PX = 1, THIN_MAX_PX = 4;   // the strip is 2 px; a rounded scale (125 %, 175 %) may report 1 to 3

/** The screen edges at which a window's content ends a hair short of the display: ['bottom'] for a bottom taskbar that hides. Both rectangles are in DIP
 *  (Electron's getContentBounds and display.bounds); `scale` is the display's scale factor. A taskbar that stays shows as a far larger gap and is not a strip. */
function autoHideStripEdges({ content, display, scale = 1 } = {}) {
  const ok = rect => rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
  if (!ok(content) || !ok(display) || !(scale > 0)) return [];
  const gaps = {
    left: content.x - display.x,
    top: content.y - display.y,
    right: display.x + display.width - (content.x + content.width),
    bottom: display.y + display.height - (content.y + content.height),
  };
  return Object.keys(gaps).filter(edge => {
    const px = Math.round(gaps[edge] * scale);
    return px >= THIN_MIN_PX && px <= THIN_MAX_PX;
  });
}

/** Whether the window should be drawn solid right now: maximized (not fullscreen) with a strip at one of its edges. */
const needsSolidFinish = ({ maximized, fullscreen, content, display, scale }) =>
  !!maximized && !fullscreen && autoHideStripEdges({ content, display, scale }).length > 0;

/** What a look at the window decides. `settled` is false for a look straight from an event (Windows reports the old client height inside maximize and resize events: a 2 px gap
 *  that is gone a moment later), true for the look after the frame has settled. An event may only take the window back to glass; going solid is the settled look's alone. */
const nextStripState = ({ current, wanted, settled }) => (wanted === current || (wanted && !settled) ? current : wanted);

module.exports = { autoHideStripEdges, needsSolidFinish, nextStripState };
