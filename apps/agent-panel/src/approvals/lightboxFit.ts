// SPDX-License-Identifier: AGPL-3.0-only
// 14.11: the size a screenshot is drawn at in its large view. The whole picture fits inside the room, keeps its proportions and is never enlarged beyond its own pixels.
// The large view's wrapper takes exactly this size, so the highlight (placed in percent of the wrapper) lies on the same element as in the small picture.
// desktop/agent/lightbox.cjs draws the same view in the middle of the browser window with the same rule (tests/agent-shell/lightbox.test.cjs holds the two equal).
export function fitInside(natural: { w: number; h: number }, room: { w: number; h: number }): { w: number; h: number } | undefined {
  if (![natural.w, natural.h, room.w, room.h].every(Number.isFinite) || natural.w <= 0 || natural.h <= 0 || room.w <= 0 || room.h <= 0) return undefined
  const scale = Math.min(1, room.w / natural.w, room.h / natural.h)
  return { w: Math.round(natural.w * scale), h: Math.round(natural.h * scale) }
}

/** Room left in the panel for the large picture: the view less 40 px on every side (the close button sits in the corner). */
export const LIGHTBOX_MARGIN = 40
