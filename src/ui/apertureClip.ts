// The clip a pop-up opens out of and closes back into (components/SheetPopupSurface.tsx). Until 15.1 it was one rectangle that ran from a small seed at the pressed place to 104 px beyond the sheet. On the
// sides near the pressed place it was beyond the sheet's edge almost at once, so the corners where a moving edge met a standing one were the clip's straight cut: the sheet had one round corner and three
// square ones for most of the way. Now a side that reaches the sheet's edge waits there, with the sheet's own rounding, until all four have arrived: what one sees is a small sheet with four round corners
// growing into the large one. Only then does the clip go on outwards, evenly on every side, and lets the shadow come. The moving edges stand where they stood before in every frame: the same two ends, the
// same spring, the stops laid on the spring's own way (a keyframe's offset is a share of the way, not of the time).
export type Sides = readonly [top: number, right: number, bottom: number, left: number];

const px = (value: number) => `${Math.round(value * 100) / 100}px`;
export const insetOf = (sides: Sides, radius: number) => `inset(${sides.map(px).join(' ')} round ${px(radius)})`;

/** The four sides of a computed `inset(...)`; null for anything else. */
export function sidesOf(clip: string | null | undefined): Sides | null {
  const inner = /^inset\(([^)]*?)(?:\s+round\s[^)]*)?\)$/.exec(clip ?? '')?.[1]?.trim().split(/\s+/).map(parseFloat);
  if (!inner?.length || inner.length > 4 || inner.some(value => !Number.isFinite(value))) return null;
  const [top, right = top, bottom = top, left = right] = inner as [number, number?, number?, number?];
  return [top, right, bottom, left];
}

/** From these sides to `reach` px beyond the sheet. `edge` is where the sheet's own edge stands in the clipped box (its inset there), `radius` the sheet's rounding. */
export function openingFrames(from: Sides, edge: number, reach: number, radius: number): Keyframe[] {
  const end = edge - reach, all = (value: number): Sides => [value, value, value, value];
  if (from.every(side => side <= edge)) return [{ offset: 0, clipPath: insetOf(from, radius + Math.max(0, edge - Math.min(...from))) }, { offset: 1, clipPath: insetOf(all(end), radius + reach) }];
  const arrival = from.map(side => Math.max(0, (side - edge) / (side - end))), last = Math.max(...arrival), stops = [...new Set([0, ...arrival])].sort((a, b) => a - b);
  return [...stops.map(offset => ({ offset, clipPath: insetOf(from.map(side => Math.max(edge, side + (end - side) * offset)) as unknown as Sides, radius) })), ...(last < 1 ? [{ offset: 1, clipPath: insetOf(all(end), radius + reach) }] : [])];
}

/** Clip sides that reach beyond the sheet are drawn back to its edge: a closing starts on the sheet itself. */
export const onSheet = (sides: Sides, edge: number): Sides => sides.map(side => Math.max(edge, side)) as unknown as Sides;

/** The seed at a corner of the sheet, moved in along the diagonal until the sheet's own rounding no longer cuts it: a pop-up pressed at its very corner began as half a dot. `width` and `height` are the sheet's. */
export function insideCorner(sides: Sides, edge: number, width: number, height: number, radius: number): Sides {
  const wide = width + 2 * edge - sides[1] - sides[3], high = height + 2 * edge - sides[0] - sides[2], outer = Math.min(radius, width / 2, height / 2), own = Math.min(radius, wide / 2, high / 2), room = outer - own;
  if (room <= 0) return sides;
  const out = [...sides] as [number, number, number, number];
  for (const [y, x] of [[0, 3], [0, 1], [2, 3], [2, 1]] as const) {
    const down = room - (out[y] - edge), across = room - (out[x] - edge), far = Math.hypot(down, across);
    if (down <= 0 || across <= 0 || far <= room) continue;
    const stepY = down * (1 - room / far), stepX = across * (1 - room / far);
    out[y] += stepY; out[y ? 0 : 2] -= stepY; out[x] += stepX; out[x === 3 ? 1 : 3] -= stepX;
  }
  return out;
}
