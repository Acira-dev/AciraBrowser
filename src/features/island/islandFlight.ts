import { springFor, type SpeedName } from '../../ui/motionTokens';
import { captionWidthPx } from '../../ui/windowCaption';

/** The island's motion (15.1), pure so it can be tested. One shape with one progress p: -1 tucked away (a slim line at the edge), 0 the pill, 1 the card. Its box, its corner, the artwork, the name, the end,
 * the rows and the glow are all read off the same p on the same frame, so nothing can run ahead of anything else; closing is the opening played back, a little shorter; turning round goes on from
 * where it is with the speed it has (a spring, not a new animation). */
export interface Box { x: number; y: number; width: number; height: number }
export type Rest = -1 | 0 | 1;
export const PILL = { height: 28, radius: 14, most: 220 } as const;
export const CARD = { width: 300, least: 264, radius: 20, gap: 8 } as const;
export const LINE = { width: 44, height: 3, radius: 1.5 } as const;
/** How far under the top edge the pill stands over a page. */
export const EDGE_GAP = 6;

export const mix = (from: number, to: number, p: number): number => from + (to - from) * p;
const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value));
/** 0 until `from`, 1 from `to` on, softly in between. */
export const ramp = (p: number, from: number, to: number): number => { const k = clamp((p - from) / Math.max(1e-6, to - from)); return k * k * (3 - 2 * k); };
const mixBox = (a: Box, b: Box, p: number): Box => ({ x: mix(a.x, b.x, p), y: mix(a.y, b.y, p), width: mix(a.width, b.width, p), height: mix(a.height, b.height, p) });

export interface Places { line: Box; pill: Box; card: Box; /** It hangs from the screen's top edge around the notch: square at the top, round below, and at no point smaller than the notch. */ notch?: boolean }
/** The shape at p. */
export function shapeAt(places: Places, p: number): Box & { radius: number } {
  if (places.notch) { const box = p < 0 ? mixBox(places.pill, places.line, clamp(-p)) : mixBox(places.pill, places.card, Math.max(0, p)); return { ...box, radius: Math.min(p < 0 ? 10 : mix(10, 22, clamp(p)), box.height / 2) }; }
  if (p < 0) { const k = clamp(-p); return { ...mixBox(places.pill, places.line, k), radius: mix(PILL.radius, LINE.radius, k) }; }
  const box = mixBox(places.pill, places.card, Math.max(0, p));
  return { ...box, radius: Math.min(mix(PILL.radius, CARD.radius, clamp(p)), box.height / 2) };
}
/** How wide the pill in the bar may be, of what it and the address field have together (`total`, px): the address keeps `ADDRESS` before the pill gets a long name; where not even a short name fits (0) the pill is
 * its picture and what moves in it. */
const ADDRESS = 240, NAMED = 118;
export function pillMost(total: number): number { const most = Math.floor(total) - 8 - ADDRESS; return most >= PILL.most ? PILL.most : most >= NAMED ? most : 0; }
/** What of its two faces is seen at p: the pill's own parts only while tucking away, its name (`words`) once there is room for every letter; the card's rows from the moment nothing cuts or touches them (`clear`, p: clearFrom below). The line's color goes over to the
 * pill's ground along the whole way, so no single frame turns it. */
export function looksAt(p: number, clear: number) {
  const tuck = clamp(-p), rows = ramp(p, clear, Math.min(1, clear + Math.max(.1, (1 - clear) * .6)));
  return { words: 1 - ramp(tuck, .004, .07), face: 1 - ramp(tuck, .02, .5), faceBlur: 4 * ramp(tuck, 0, .5), line: ramp(tuck, .02, .98), rows, rowsBlur: 3 * (1 - rows), glow: mix(.24, 1, clamp(p)), light: mix(.6, 1, clamp(p)) };
}
/** The p from which a part of the card stands free: inside the shape with all of it, and on none of the others on their own ways (their boxes at p, px from the shape's corner). What touches at rest touches on purpose.
 * Never later than `LATE`, so that everything has come by the time the card stands. */
const LATE = .9, STEPS = 50;
const touch = (a: Box, b: Box, gap: number) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height && b.y < a.y + a.height;
export function clearFrom(part: (p: number) => Box, others: readonly ((p: number) => Box)[], shape: (p: number) => { width: number; height: number }, gap = 3): number {
  const those = others.filter(other => !touch(part(1), other(1), gap)); let from = 0;
  for (let k = 0; k <= STEPS; k++) {
    const p = k / STEPS, box = part(p), all = shape(p);
    if (box.x < -.5 || box.y < -.5 || box.x + box.width > all.width + .5 || box.y + box.height > all.height + .5 || those.some(other => touch(box, other(p), gap))) from = (k + 1) / STEPS;
  }
  return Math.min(LATE, from);
}

export interface Part { /** In its own face, px. */ left: number; top: number; width: number; height: number }
/** A part of the card at p, standing at p 0 exactly on the pill's own: its left edge there (`right`: its right edge), its middle, its size. `transform-origin` is 0 0. */
export function partAt(pill: Part, card: Part, size: number, p: number, anchor: 'left' | 'right' = 'left'): { x: number; y: number; scale: number } {
  const scale0 = size, x0 = anchor === 'right' ? pill.left + pill.width - card.width * scale0 : pill.left, y0 = pill.top + pill.height / 2 - card.height * scale0 / 2, k = clamp(p, 0, 1.2);
  return { x: mix(x0, card.left, k) - card.left, y: mix(y0, card.top, k) - card.top, scale: mix(scale0, 1, k) };
}

/** The motion itself: smooth in, smooth out (the founder, 29 Dec: "smooth in, smooth out, to make it so pure"). A spring alone starts with its full push, so its first frame is already a jump. Here the shape
 * follows a lead that is itself on a spring to the goal: speed AND push begin at nothing, rise together, and run out together, and turning round halfway bends the path instead of breaking it. Stepped with the
 * time between two frames of the screen, never with a clock read in between, so every step is as long as the frame that shows it. */
export interface Glide { p: number; v: number; q: number; w: number }
export interface GlideSpec { /** How fast the lead runs, and the shape after it (rad a second). */ lead: number; follow: number }
const LEAD = 3.4, STRETCH = 1.3, BACK = .88;
export const restingAt = (p: number): Glide => ({ p, v: 0, q: p, w: 0 });
/** The house's panel spring, stretched by what the soft start takes; the way back a little shorter. Null: motion is off, a cut. */
export function glideSpec(pace: SpeedName, back = false): GlideSpec | null {
  const spec = pace === 'off' ? null : springFor('panel.expand', pace); if (!spec) return null;
  const follow = Math.PI * 2 / (spec.duration * STRETCH * (back ? BACK : 1)); return { lead: follow * LEAD, follow };
}
/** `seconds` further towards `to`. True: it stands there. */
export function glideStep(g: Glide, to: number, spec: GlideSpec, seconds: number): boolean {
  let left = Math.min(.05, Math.max(0, seconds));   // a page that was held up goes on from where it was, it does not leap
  while (left > 0) {
    const h = Math.min(.001, left); left -= h;
    g.w += (spec.lead * spec.lead * (to - g.q) - 2 * spec.lead * g.w) * h; g.q += g.w * h;
    g.v += (spec.follow * spec.follow * (g.q - g.p) - 2 * spec.follow * g.v) * h; g.p += g.v * h;
  }
  if (Math.abs(g.p - to) > .0009 || Math.abs(g.v) > .02) return false;
  g.p = g.q = to; g.v = g.w = 0; return true;
}
/** The same movement for CSS: what stands beside the pill in the bar moves with it. */
export function glideCss(pace: SpeedName): { ms: number; ease: string } | null {
  const spec = glideSpec(pace); if (!spec) return null;
  const g = restingAt(0), all: number[] = [0]; while (all.length < 400 && !glideStep(g, 1, spec, .004)) all.push(g.p); all.push(1);
  const step = Math.max(1, Math.floor(all.length / 40)), some = all.filter((_, k) => k % step === 0); if (some[some.length - 1] !== 1) some.push(1);
  return { ms: Math.round((all.length - 1) * 4), ease: `linear(${some.map(n => Math.round(n * 1e4) / 1e4).join(',')})` };
}

/** Where the card stands for a pill. In a top bar the edge beside the address field stays put and the card grows away from the field, stopping before the window's own edge; over a page it grows from the
 * middle. Its top edge is the pill's in both, so the pill's place is always inside the card's and the view has to change size only once. */
export function cardBox(pill: Box, size: { width: number; height: number }, room: { left: number; right: number }, from: 'start' | 'end' | 'middle'): Box {
  const wish = from === 'start' ? pill.x : from === 'end' ? pill.x + pill.width - size.width : pill.x + pill.width / 2 - size.width / 2;
  const x = Math.floor(clamp(wish, room.left, Math.max(room.left, room.right - size.width)));
  return { x: Math.min(x, pill.x), y: pill.y, width: Math.max(size.width, pill.x + pill.width - Math.min(x, pill.x)), height: Math.max(size.height, pill.height) };
}
/** A card in the bar never lies on the address field. It is as wide as the room from the field's side of its pill to the window's edge gives it, not under `least`; what is missing even then the field gives (`push`). */
export function barCard(pill: Box, room: { left: number; right: number }, rtl: boolean): { width: number; push: number } {
  const free = Math.floor(rtl ? pill.x + pill.width - room.left : room.right - pill.x), width = Math.min(CARD.width, Math.max(CARD.least, free));
  return { width, push: Math.max(0, width - free) };
}
/** No room for the card in its bar: the field would have to give more than it can spare (`KEPT` px stay an address one can read), or cannot give at all (Compact's and Focus's stands in a column of its own). Then the
 * card hangs under the bar, right below its pill: over the page, never over the address. */
const KEPT = 200, HANG = 4;
export const hangs = (push: number, field: number, gives: boolean): boolean => push > 0 && (!gives || field - push < KEPT);
export function hungCard(pill: Box, size: { width: number; height: number }, room: Room, rtl: boolean): Box {
  const x = rtl ? pill.x + pill.width - size.width : pill.x;
  return { x: Math.floor(clamp(x, room.left, Math.max(room.left, room.right - size.width))), y: pill.y + pill.height + HANG, width: size.width, height: size.height };
}
/** The pill over a page: `at` is the saved place along the edge (0 the start, 1 the end), never past the frame. */
export function edgePill(width: number, page: Box, at: number, room: Room = { left: -Infinity, right: Infinity }): Box {
  const free = Math.max(0, page.width - width - 24);
  return { x: Math.round(Math.max(room.left, Math.min(room.right - width, page.x + 12 + free * clamp(at)))), y: page.y + EDGE_GAP, width, height: PILL.height };
}
/** What the window's own buttons leave of its top row, interface px: Windows' at the right keep their size at every interface scale, Linux's are the interface's own and grow with it, the Mac's lights stand at the left. */
export interface Room { left: number; right: number }
export function buttonsRoom(platform: string, scale: number, width: number): Room { const right = captionWidthPx(platform, scale); return right === null ? { left: 86 / (scale || 1), right: width } : { left: 0, right: width - right }; }
export const edgeAt = (x: number, width: number, page: Box): number => { const free = Math.max(1, page.width - width - 24); return Math.round(clamp((x - page.x - 12) / free) * 1000) / 1000; };
/** Tucked away: a slim line in the strip of frame above the page, or on the page's own edge where there is no strip. */
export function edgeLine(pill: Box, page: Box): Box { const y = page.y >= LINE.height + 2 ? page.y - LINE.height - 1.5 : page.y + 1; return { x: Math.round(pill.x + pill.width / 2 - LINE.width / 2), y, width: LINE.width, height: LINE.height }; }
/** In the notch (px of its screen): tucked away the shape IS the notch, so nothing is seen; the pill is the notch with a wing on either side; the card hangs from it, as high as its own face, which starts under the notch. */
export function notchPlaces(notch: { x: number; width: number; height: number; screen: number }, pillWidth: number, card: { width: number; height: number }): Places {
  const middle = notch.x + notch.width / 2, wide = Math.max(pillWidth, notch.width), big = Math.max(card.width, wide), at = (width: number) => Math.min(notch.screen - width - 4, Math.max(4, middle - width / 2));
  return { notch: true, line: { x: notch.x, y: 0, width: notch.width, height: notch.height }, pill: { x: at(wide), y: 0, width: wide, height: notch.height }, card: { x: at(big), y: 0, width: big, height: Math.max(card.height, notch.height) } };
}
/** Below a round camera (px of its screen). macOS has an island of its own in that place, so ours never touches it: it is the pill that stands over a page, floating a little under the menu bar in the middle under the
 * camera, and its card grows down from there. `top`: where the menu bar and the camera's strip end. */
export function cameraPlaces(camera: { x: number; width: number; screen: number; top?: number }, pillWidth: number, card: { width: number; height: number }): Places {
  const middle = camera.x + camera.width / 2, top = Math.ceil(camera.top ?? 0), pill = { x: Math.round(middle - pillWidth / 2), y: top + EDGE_GAP, width: pillWidth, height: PILL.height };
  return { line: { x: Math.round(middle - LINE.width / 2), y: top + 1, width: LINE.width, height: LINE.height }, pill, card: cardBox(pill, card, { left: 8, right: camera.screen - 8 }, 'middle') };
}
/** Main tells a screen's own points; the island's page counts in interface px, which main scales. */
export function atScale<T extends { x: number; width: number; height: number; screen: number; top?: number }>(place: T, scale: number): T {
  return scale === 1 ? place : { ...place, x: place.x / scale, width: place.width / scale, height: place.height / scale, screen: place.screen / scale, ...(place.top === undefined ? {} : { top: place.top / scale }) };
}
/** The small curve where the shape leaves the screen's edge, px. */
export const EAR = 6;
/** The view's own rectangle for what is drawn: whole pixels, never cutting the shape. */
export function around(...boxes: Box[]): Box {
  const x = Math.floor(Math.min(...boxes.map(b => b.x))), y = Math.floor(Math.min(...boxes.map(b => b.y)));
  return { x, y, width: Math.ceil(Math.max(...boxes.map(b => b.x + b.width))) - x, height: Math.ceil(Math.max(...boxes.map(b => b.y + b.height))) - y };
}
