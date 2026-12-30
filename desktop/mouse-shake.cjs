'use strict';
// Shake the mouse to see all open tabs (15.1, Settings > Tabs, off until chosen). Told where the pointer goes by the mouse events the window's own views already report (main.cjs notePointer); nothing is
// asked of a page, nothing runs in one, and with the setting off nothing is kept.
//
// What a shake is: the hand going left and right, fast, on one spot. Read as strokes: a run in one direction, ended where the pointer turns back. STROKES of them in a row, each at least STROKE px long
// and none slower than PACE ms, all inside WINDOW ms, and mostly sideways (the way up and down is smaller than the way across). A quick move to a button is one stroke, an overshoot two, reading along
// with the pointer is slow, a circle is as high as it is wide: none of them opens anything. With a button held (a selection, a drawing, a drag) it never counts, and after one it rests REST ms.
const STROKES = 5, STROKE = 70, TURN = 14, PACE = 220, WINDOW = 1100, REST = 1500, FLAT = .4;

function createShake({ on = () => false, blocked = () => false, shaken = () => {}, now = Date.now } = {}) {
  let last = null, direction = 0, start = 0, far = 0, since = 0, farAt = 0, top = 0, bottom = 0, strokes = [], restUntil = 0;
  const forget = () => { last = null; direction = 0; strokes = []; };
  /** One pointer move, in window px. `held`: a mouse button is down. */
  function move(x, y, held = false) {
    if (!on()) { if (last) forget(); return false; }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const at = now();
    if (held || at < restUntil) { forget(); return false; }
    if (!last || at - last.at > PACE) { last = { x, y, at }; direction = 0; start = far = x; top = bottom = y; since = farAt = at; strokes = []; return false; }
    last = { x, y, at }; top = Math.min(top, y); bottom = Math.max(bottom, y);
    if (!direction) { if (Math.abs(x - start) >= TURN) { direction = Math.sign(x - start); far = x; farAt = at; } return false; }
    if ((x - far) * direction >= 0) { far = x; farAt = at; }
    else if (Math.abs(x - far) >= TURN) {   // it turned back: the stroke that ended at `far` is whole
      const stroke = { from: start, to: far, top, bottom, at: farAt, ms: farAt - since };
      strokes = Math.abs(far - start) >= STROKE && stroke.ms <= PACE ? [...strokes, stroke] : [];
      start = far; since = farAt; direction = -direction; far = x; farAt = at; top = bottom = y;
    }
    // the stroke under way counts as soon as it is long enough, so the panel comes with the hand, not after it
    const running = Math.abs(far - start) >= STROKE && farAt - since <= PACE ? [{ from: start, to: far, top, bottom, at: farAt }] : [];
    const recent = [...strokes, ...running].filter(stroke => at - stroke.at <= WINDOW).slice(-STROKES);
    if (recent.length < STROKES) return false;
    const xs = recent.flatMap(stroke => [stroke.from, stroke.to]), across = Math.max(...xs) - Math.min(...xs);
    // each stroke on its own is flat (a shake may wander over the screen; a circle's strokes are as high as they are wide)
    if (recent.some(stroke => stroke.bottom - stroke.top > Math.max(24, Math.abs(stroke.to - stroke.from) * FLAT))) return false;
    if (Math.max(...recent.map(stroke => stroke.bottom)) - Math.min(...recent.map(stroke => stroke.top)) > across * 1.5) return false;
    forget();
    if (blocked()) return false;
    restUntil = at + REST;
    shaken();
    return true;
  }
  return { move, forget };
}
module.exports = { createShake, STROKES, STROKE, WINDOW, PACE, REST };
