'use strict';
// How big the link preview is (15.1): Small, Medium or Large from Settings, or the size a person dragged it to. Medium is the size the preview always had, to the pixel (tests/peek.test.cjs holds it).
// An own size is kept as a share of the page area, so it follows the window: {w, h}, each 0 to 1. The card always sits in the middle of the page area, whatever its size; an edge that is dragged takes the
// opposite edge with it, so the edge stays under the pointer and nothing but a size has to be remembered. Pure: no Electron, no state.
const SHARES = Object.freeze({ small: Object.freeze({ w: .56, h: .62 }), medium: Object.freeze({ w: .78, h: .86 }) });
const SIZES = Object.freeze(['small', 'medium', 'large']);
/** Room Large, and the largest own size, leave round the card: the page behind stays in sight, there is somewhere to press to close it, and the edge can still be taken hold of. */
const EDGE = 24;
/** Small stays readable on a small window: never under this, as long as Medium is not smaller itself. */
const SMALL_MIN = Object.freeze({ width: 480, height: 360 });
/** The smallest an edge can be dragged to (a page area smaller than this allows less). */
const OWN_MIN = Object.freeze({ width: 360, height: 280 });
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const share = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1;
/** An own size worth keeping, or null. */
const ownSize = own => own && typeof own === 'object' && share(own.w) && share(own.h) ? { w: own.w, h: own.h } : null;
/** What the settings say: the own size while there is one, else the chosen one of the three. */
const sizeOf = settings => ownSize(settings?.linkPreviewOwn) || (SIZES.includes(settings?.linkPreviewSize) ? settings.linkPreviewSize : 'medium');

const medium = page => ({ width: Math.max(320, Math.min(page.width - 32, Math.round(page.width * SHARES.medium.w))), height: Math.max(240, Math.round(page.height * SHARES.medium.h)) });
/** The smallest and largest card an own size gives in this page area. */
function limits(page) {
  const most = { width: Math.max(320, page.width - EDGE * 2), height: Math.max(240, page.height - EDGE * 2) };
  return { most, least: { width: Math.min(OWN_MIN.width, most.width), height: Math.min(OWN_MIN.height, most.height) } };
}
/** The card's width and height in a page area. `size` is one of the three names or an own size. */
function cardSize(page, size = 'medium') {
  const own = ownSize(size), base = medium(page);
  if (own) { const { least, most } = limits(page); return { width: clamp(Math.round(page.width * own.w), least.width, most.width), height: clamp(Math.round(page.height * own.h), least.height, most.height) }; }
  if (size === 'large') { const { most } = limits(page); return { width: Math.max(base.width, most.width), height: Math.max(base.height, most.height) }; }
  if (size === 'small') return { width: Math.min(base.width, Math.max(SMALL_MIN.width, Math.round(page.width * SHARES.small.w))), height: Math.min(base.height, Math.max(SMALL_MIN.height, Math.round(page.height * SHARES.small.h))) };
  return base;
}
/** The card while an edge or a corner is dragged: `start` is its size at the press, `dx`/`dy` how far the pointer has gone since, `edge` any of n, s, e, w and their corners. */
function dragSize(page, start, edge, dx, dy) {
  const { least, most } = limits(page), x = edge.includes('e') ? 1 : edge.includes('w') ? -1 : 0, y = edge.includes('s') ? 1 : edge.includes('n') ? -1 : 0;
  return { width: x ? Math.round(clamp(start.width + 2 * x * dx, least.width, most.width)) : start.width, height: y ? Math.round(clamp(start.height + 2 * y * dy, least.height, most.height)) : start.height };
}
/** That card as the own size to remember (four decimals: a pixel in a page area of 5,000). */
const shareOf = (page, card) => ({ w: Math.min(1, Math.round(card.width / page.width * 1e4) / 1e4), h: Math.min(1, Math.round(card.height / page.height * 1e4) / 1e4) });
const EDGES = Object.freeze(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);

module.exports = { cardSize, dragSize, shareOf, sizeOf, ownSize, limits, SIZES, EDGES, EDGE, SMALL_MIN, OWN_MIN };
