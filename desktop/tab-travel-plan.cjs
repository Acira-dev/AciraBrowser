'use strict';
// What moves when the tab on screen changes (15.1, Settings > Appearance > Size and motion > "Move between tabs"). Pure: the state before and after an action in, one movement or none out.
// desktop/tab-travel.cjs carries it out.
//
//   change   another open tab: it comes from the side its tab is on (below or above in a vertical list, after or before in the strip, mirrored in a right-to-left interface)
//   new      a New Tab, or a link that opens in front: from the side the tab list stands on
//   close    the tab on screen was closed: it gets smaller and goes back to its row, out under the edge of the tab list, the next page already under it
//   pick     a picture chosen in All open tabs: the picture grows into the page
//
// A change and a New Tab move the live pages themselves (slideWay), like cards in a pile: the arriving page slides in over the one being left from an edge of the window, or the one being left slides off over the
// arriving one. A web page's view cannot be clipped, so a page only ever crosses an edge that has nothing beside it: never the toolbar, a sidebar or a panel.
//
// None (null) means a clean cut, exactly as before 15.1: a split on either side, another workspace, profile or kind of tab (a private one), a page that is asleep, in error or locked, a page in full screen, a window that is not in front, and a change that follows the last one within BURST_MS (stepping through tabs is never slowed down or queued: the last tab asked for is simply there).
const BURST_MS = 350;
/** Spring durations in seconds at Premium and Fast (the spatial class of src/ui/motionTokens.ts: ×1.7 and ×.6); no bounce: a page arrives and stops. A close is the opening played back, a little shorter. */
const SPRINGS = { change: { premium: .30, fast: .16 }, new: { premium: .32, fast: .17 }, pick: { premium: .30, fast: .16 }, close: { premium: .28, fast: .15 } };
/** How far a page travels: a short way, so that it can be read from its first frame. */
const TRAVEL = { share: .06, min: 28, max: 56 };
/** How small a closing page is when it reaches its row. */
const CLOSE_SCALE = .16;
/** How dark the page being left gets under the arriving one. */
const VEIL = .14;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const tabOf = (state, id) => state?.tabs?.find(tab => tab.id === id) || null;
const sameKind = (a, b) => a.browserProfileId === b.browserProfileId && (a.privacy || '') === (b.privacy || '');

/** `order`: the ids of the tabs as the list shows them now. `vertical`: the tabs stand in a sidebar. `side`: which side that sidebar is on ('left' | 'right'). `rtl`: the strip runs right to left. `origin`: the picture chosen in All open tabs ({ rect }). */
function planTravel({ previous, state, order, vertical, side = 'left', rtl = false, now = 0, lastAt = -Infinity, origin = null }) {
  if (!previous || !state) return null;
  const from = previous.activeTabId, to = state.activeTabId;
  if (!from || !to || from === to) return null;
  if (previous.activeWorkspaceId !== state.activeWorkspaceId || previous.activeBrowserProfileId !== state.activeBrowserProfileId) return null;
  if (previous.windowUi?.split || state.windowUi?.split) return null;
  const left = tabOf(previous, from), here = tabOf(state, to);
  if (!left || !here || !sameKind(left, here)) return null;
  if (left.privacy && left.privacy !== 'private') return null;            // a secured tab and a Tor tab have gates of their own
  if (now - lastAt < BURST_MS) return null;
  const closed = !tabOf(state, from), born = !tabOf(previous, to);
  if (closed) return { kind: 'close', from, to, ...listSide(vertical, side) };
  if (!born && (here.sleeping || here.error || left.error)) return null;
  if (left.contentKind !== 'web' && here.contentKind !== 'web') return null; // the interface draws both: there is no page of its own to move
  if (origin && left.contentKind === 'web') return { kind: 'pick', from, to, rect: origin.rect };   // over a page the interface draws nothing can grow: that one is covered the moment the next page is there
  if (born) return { kind: 'new', from, to, ...listSide(vertical, side) };
  const a = order.indexOf(from), b = order.indexOf(to);
  if (a < 0 || b < 0) return null;
  const after = b > a ? 1 : -1;
  return { kind: 'change', from, to, axis: vertical ? 'y' : 'x', sign: vertical ? after : rtl ? -after : after };
}
/** The side the tab list stands on, as an axis and a sign (-1: left or above). */
function listSide(vertical, side) { return vertical ? { axis: 'x', sign: side === 'right' ? 1 : -1 } : { axis: 'y', sign: -1 }; }

/** Where the moving page starts and ends inside `area` ({width, height}), in area pixels. For a close `from` is the page's own box and `to` the small one at its row (`plan.row`, when the interface could say where that is). */
function boxes(plan, area) {
  const whole = { x: 0, y: 0, width: area.width, height: area.height };
  if (plan.kind === 'pick') {
    const r = plan.rect, width = clamp(r.width, 24, area.width), height = clamp(r.height, 16, area.height);
    return { from: { x: clamp(r.x, 0, area.width - width), y: clamp(r.y, 0, area.height - height), width, height }, to: whole };
  }
  if (plan.kind === 'close') {
    // small, at the height (or the place along the strip) of its row, and just outside the page area: it goes under the edge of the tab list and is never see-through
    const width = Math.round(area.width * CLOSE_SCALE), height = Math.round(area.height * CLOSE_SCALE), row = plan.row, out = (length, size) => (plan.sign < 0 ? -size : length);
    const beside = (middle, length, size) => Math.round(clamp(middle, 0, length) - size / 2);
    return { from: whole, to: plan.axis === 'x' ? { x: out(area.width, width), y: beside(row ? row.y + row.height / 2 : area.height / 2, area.height, height), width, height }
      : { x: beside(row ? row.x + row.width / 2 : area.width / 2, area.width, width), y: out(area.height, height), width, height } };
  }
  return { from: whole, to: whole };
}
/** How far the page area may be from the window's edge (the frame around the page card) for a page to cross it. */
const FREE = 24, SHARE = .35;
/** A change or a New Tab: which of the two live pages moves, along `axis`, from which offset to which. `room`: what lies between the page area and the window's edge on each side. `newMoves` / `oldMoves`: that page has a
 * view of its own (the interface draws the others). The arriving page comes from `sign`'s side: it slides in over the one being left from there, or the one being left slides off to the other side over it. In both the
 * arriving page is whole but for a strip from the first frame. Null: neither side is free. `beside`: the other page goes the same way over a part of it (SHARE), where the edge it crosses is free too. */
function slideWay({ axis, sign }, area, room, { newMoves = true, oldMoves = true } = {}) {
  const [near, far, length] = axis === 'y' ? ['top', 'bottom', area.height] : ['left', 'right', area.width], side = sign > 0 ? far : near, other = sign > 0 ? near : far, d = travelOf(length);
  const back = Math.round(d * SHARE), both = newMoves && oldMoves;
  const over = newMoves && room[side] <= FREE ? { move: 'new', axis, from: sign * d, to: 0, beside: both && room[other] <= FREE ? { from: 0, to: 0 - sign * back } : null } : null;
  const off = oldMoves && room[other] <= FREE ? { move: 'old', axis, from: -sign * (length - d), to: -sign * (length + Math.max(0, room[other])), beside: both && room[side] <= FREE ? { from: sign * back, to: 0 } : null } : null;
  return sign > 0 ? over || off : off || over;
}
const travelOf = length => Math.round(clamp(length * TRAVEL.share, TRAVEL.min, TRAVEL.max));

/** The largest way any edge goes, in pixels: what decides when the movement has visibly ended. */
const reachOf = ({ from, to }) => Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y), Math.abs(from.x + from.width - to.x - to.width), Math.abs(from.y + from.height - to.y - to.height), 1);

module.exports = { planTravel, boxes, slideWay, FREE, reachOf, travelOf, listSide, BURST_MS, SPRINGS, TRAVEL, VEIL };
