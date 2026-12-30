/**
 * Layout switches asked for while another one plays (the sidebar button pressed again while the sidebar still moves). They wait for it to land, as they always did, and then all of
 * them play as ONE switch, to where the last press leaves the window. 15.1: each used to play its own half second, one after the other: five quick presses kept the sidebar opening
 * and closing by itself for two seconds after the last one.
 */
export type SlideHint = () => 'out' | undefined;
export function createSwitchQueue(settled: () => Promise<void>, play: (update: () => void, hint?: SlideHint) => void) {
  let waiting: { update: () => void; hint?: SlideHint }[] = [];
  return {
    get busy() { return waiting.length > 0; },
    add(update: () => void, hint?: SlideHint) {
      waiting.push({ update, hint });
      if (waiting.length > 1) return;
      void settled().then(() => { const all = waiting; waiting = []; play(() => { for (const one of all) one.update(); }, all[all.length - 1].hint); });
    },
  };
}
