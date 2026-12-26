/** Setup's capture prewarm (finale.ts `prewarmCapture`) waits until the person has been still for 700 ms and the page is idle: 1.4 s after the step shows, then again
 *  each time input came too recently. Returns the stop, which ends the loop for good: the idle callback is cancelled, and one that runs anyway does nothing.
 *  14.10: before this the idle callback outlived the effect's cleanup (Done, Skip, the next step) and called the loop again: a timer nobody cleared, then the page-wide
 *  snapshot transition started while the setup was leaving. Pure apart from what `env` gives it. */
export type QuietEnv = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  requestIdleCallback?: (run: () => void, options: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
  listen: (type: string, handler: () => void) => void;
  unlisten: (type: string, handler: () => void) => void;
};
const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
export function quietPrewarm(run: () => void, env: QuietEnv): () => void {
  let input = env.now(), timer = 0, idle = 0, live = true;
  const touched = () => { input = env.now(); };
  const attempt = () => {
    if (!live) return;
    const quiet = env.now() - input;
    if (quiet < 700) timer = env.setTimeout(attempt, 700 - quiet + 50);
    else if (env.requestIdleCallback) idle = env.requestIdleCallback(() => { if (!live) return; if (env.now() - input >= 700) run(); else attempt(); }, { timeout: 800 });
    else run();
  };
  for (const type of INPUT) env.listen(type, touched);
  timer = env.setTimeout(attempt, 1400);
  return () => {
    live = false;
    env.clearTimeout(timer);
    if (idle) env.cancelIdleCallback?.(idle);
    for (const type of INPUT) env.unlisten(type, touched);
  };
}
/** The page's own clock, timers and idle callbacks; input is watched in the capture phase, passively. */
export const pageQuietEnv = (): QuietEnv => ({
  now: () => performance.now(),
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: id => window.clearTimeout(id),
  ...(typeof requestIdleCallback === 'function' ? { requestIdleCallback: (run: () => void, options: { timeout: number }) => requestIdleCallback(run, options), cancelIdleCallback: (id: number) => cancelIdleCallback(id) } : {}),
  listen: (type, handler) => addEventListener(type, handler, { capture: true, passive: true }),
  unlisten: (type, handler) => removeEventListener(type, handler, { capture: true }),
});
