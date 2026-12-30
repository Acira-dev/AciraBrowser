/** 15.1, Site color on Rich: the names on the tabs while the open tab's plate changes tone and slides (ui/siteBar.ts). A white name on a black plate is white only while the plate is under it, a name the
 *  plate passes on its way too: each switches in one step as the plate comes and goes, none fades through the ground's own tone. The plate moves on a spring that is known beforehand
 *  (BrowserTabsHorizontal, `movement`: critically damped, 19 a second), so the moments are worked out once, at the start; nothing listens to it and nothing is left running after it. */

/** Milliseconds until the plate has gone `share` of its way. */
const slid = (share: number, speed: number): number => { let u = 0; while (u < 9 && (1 + u) * Math.exp(-u) > 1 - share) u += .05; return u / (19 * speed) * 1000; };

/** From when to when the plate, `width` wide and on its way from `from` to `to` (its left edge), is under a name whose middle is at `mid`. */
export function underPlate(mid: number, width: number, from: number, to: number, speed: number): [number, number] | undefined {
  const way = to - from;
  if (Math.abs(way) < 1) return mid >= to && mid <= to + width ? [0, Infinity] : undefined;
  const [first, last] = [(mid - from) / way, (mid - width - from) / way].sort((a, b) => a - b) as [number, number];
  return last <= 0 || first >= 1 ? undefined : [first <= 0 ? 0 : slid(first, speed), last >= 1 ? Infinity : slid(last, speed)];
}

/** `at`: when the letters on the plate turn (ms). `was`, `now`: their ink before and after it, each only where it is not of the strip's own tone. */
export type PlateInk = { at: number; was?: string; now?: string };
/** What a name wears besides its own ink, and from when to when. `open`: the tab the plate comes to, whose own ink is the plate's from the start: until then it keeps the strip's. */
export function nameInks(under: [number, number] | undefined, open: boolean, { at, was, now }: PlateInk, strip: string): [number, number, string][] {
  const [comes, goes] = under ?? [Infinity, Infinity], spans: [number, number, string][] = [];
  if (open && now) spans.push([0, was ? comes : Math.max(comes, at), strip]);
  if (was) spans.push([comes, Math.min(goes, at), was]);
  if (now && !open) spans.push([Math.max(comes, at), goes, now]);
  return spans.filter(([start, end]) => end - start > 4);
}

/** Runs it on the tabs of `shell`. `jumps`: a tab came or went in the same change, the plate is at its place at once (useTabSelectionMotion). Returns what stops it. */
export function turnNames(shell: Element, ink: PlateInk, jumps: boolean, ms: number, speed: number): () => void {
  const tabs = [...shell.querySelectorAll<HTMLElement>('.tab-strip-container .browser-tab:not([data-leaving])')], open = tabs.find(tab => tab.classList.contains('selected'));
  const plate = shell.querySelector('.tab-strip-container .tab-strip-selection')?.getBoundingClientRect(), goal = open?.getBoundingClientRect(), other = tabs.find(tab => tab !== open)?.querySelector('.tab-title-text');
  if (!open || !plate || !goal) return () => {};
  const strip = other ? getComputedStyle(other).color : '', running: Animation[] = [];
  for (const tab of tabs) {
    const name = tab.querySelector('.tab-title-text'), box = (name ?? tab).getBoundingClientRect(), own = tab === open;
    const under = jumps ? own ? [0, Infinity] as [number, number] : undefined : underPlate(box.left + box.width / 2, goal.width, plate.left, goal.left, speed);
    for (const [start, end, color] of nameInks(under, own, ink, strip)) if (color) for (const part of [name, tab.querySelector('.site-identity-icon')])
      if (part) running.push(part.animate({ color: [color, color] }, { delay: start, duration: Math.min(end, ms * 3) - start }));
  }
  return () => running.forEach(animation => animation.cancel());
}
