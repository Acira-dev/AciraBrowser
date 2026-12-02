// Linux (14.8): where the page card's top edge stands while the top bar comes or goes over a pictured page (styles/linux-top-reveal.css).
// The Mac does this in its window material (chromeEdge syncDesktopMaterial). Linux has none, so the page's picture stood at full height under a bar with no band of its own, and the card's edge
// jumped to the bar's foot in one frame when the transition ended. Arriving, the edge is at the bar's foot from the first frame, as the Mac's is; leaving, it travels up from there with the bar.
// It writes two values the transition's pictures read. Nothing here runs at rest: it is called from the float's own layout pass, and the rules that read the values live only while the transition does.
import { setEdgeVar } from './edgeVars';

/** How far the page card's top edge is lowered at the start and at the end of the slide, and what a later leave starts from. */
export function linuxPageCover(input: { shown: boolean; restTop: number; areaTop: number; last: number }): { from: number; to: number; last: number } {
  // Leaving: the layout is already the resting one, so the edge starts where the standing bar had it.
  if (!input.shown) return { from: input.last, to: 0, last: input.last };
  // Arriving or standing: the page area's top is the bar's foot. (It can be measured again a frame later, when the bar's height lands: the later pass wins.)
  const cover = Math.max(0, input.areaTop - input.restTop);
  return { from: cover, to: cover, last: cover };
}

let lastCover = 0;

export function syncLinuxPageCover(app: ParentNode, restTop: number | undefined, areaTop: number): void {
  if (document.documentElement.dataset.platform !== 'linux' || restTop === undefined) return;
  const next = linuxPageCover({ shown: !!app.querySelector('.browser-shell[data-seamless="shown"]'), restTop, areaTop, last: lastCover });
  lastCover = next.last;
  setEdgeVar('--linux-cover-from', `${next.from}px`);
  setEdgeVar('--linux-cover-to', `${next.to}px`);
}
