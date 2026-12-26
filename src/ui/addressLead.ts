/** Beta 14 K, Shelf collapse recorded frame by frame (14 Nov): the address field's shown text is centred in its field, and the field is much wider in the closed layout than beside a docked sidebar (the new toolbar's field is 1000px where the old one was 444).
 * The field is a named element of the layout switch, shown as its NEW picture anchored at the box's left edge, so in the first frame the text stood where the new, wider field centres it (a hundred pixels or more to the right of where it was), and then
 * glided with the box. The new picture starts pulled back by that difference and settles to 0 on the box's own curve (view-morph.css `sb-addr-settle`). */
export const ADDRESS_BAR = '.browser-shell > .acira-persistent-toolbar .address-bar';
/** Where the shown text of the address field starts, from the field's left edge, in px; null when no text is drawn (a focused field, the new tab page). */
export const addressLeadOf = (root: ParentNode = document): number | null => {
  const bar = root.querySelector(ADDRESS_BAR), shown = bar?.querySelector('.address-display');
  if (!bar || !shown || !shown.getClientRects().length) return null;
  const range = document.createRange();
  range.selectNodeContents(shown);
  const text = range.getBoundingClientRect();
  return text.width > 0 ? text.left - bar.getBoundingClientRect().left : null;
};
/** How far along the new text stands from where the old one did (a pixel of slack for rounding); 0 when either is not drawn. */
export const addressStartOffset = (before: number | null, after: number | null): number =>
  before === null || after === null || Math.abs(after - before) < 1 ? 0 : after - before;
/** How much of its way an animation on a CSS `linear(…)` curve has come at the time fraction `at` (0 to 1): the house spring's form, as written or as the engine reads it back (each stop with its percentage).
 * Any other easing answers `at` itself. */
export const easedFraction = (easing: string | undefined, at: number): number => {
  const x = Math.min(1, Math.max(0, at)), list = /^linear\((.+)\)$/.exec((easing || '').trim())?.[1].split(',');
  if (!list || list.length < 2) return x;
  const stops = list.map((stop, i) => { const [value, place] = stop.trim().split(/\s+/); return { value: Number(value), place: place ? parseFloat(place) / 100 : i / (list.length - 1) }; });
  if (stops.some(stop => !Number.isFinite(stop.value) || !Number.isFinite(stop.place))) return x;
  const next = stops.findIndex(stop => stop.place >= x);
  if (next <= 0) return next === 0 ? stops[0].value : stops[stops.length - 1].value;
  const a = stops[next - 1], b = stops[next];
  return b.place > a.place ? a.value + (b.value - a.value) * (x - a.place) / (b.place - a.place) : b.value;
};
/** Where the settle starts, so that with `done` of its way behind it the text stands where it stood before (`shift` px back from its new place): from * (1 - done) = -shift. */
export const addressSettleFrom = (shift: number, done: number): number => shift ? -shift / (1 - Math.min(.9, Math.max(0, done))) : 0;
/** The settle's two keyframes from `from` px to rest, ON THE CURVE THE ANIMATION ALREADY HAS. A CSS animation's timing function lives in its keyframes: replaced without it, the text crept at a steady pace while its box
 * sprang into place, and was still sliding after the bar had stopped (14.8, camera off: with the box 82 % of the way the text had come 33 %). */
export const addressSettleKeyframes = (current: readonly { easing?: unknown }[], from: number): Keyframe[] =>
  [{ objectPosition: `calc(0% + ${from}px) center`, easing: typeof current[0]?.easing === 'string' ? current[0].easing : 'linear' }, { objectPosition: '0% center' }];
