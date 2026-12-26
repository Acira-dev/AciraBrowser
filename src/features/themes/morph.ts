import { motionSpeed } from '../../ui/sharedMotion';
import '../transfer/receive.css';
import './morph.css';

/**
 * Choosing a theme: the motion (the art lead's MORPH.md, from the founder's "premium as hell like our cards"). Acira's own reveal (features/transfer/reveal.ts, the setup
 * finale's pattern): `document.startViewTransition`, the new look put in inside its callback, then uncovered by a circle from the button that was pressed.
 *
 *  1. The look is complete before the motion: the theme's sheet is made ready first (`prepare`, capped; past the cap the theme goes on with no motion), then the callback
 *     turns it on and waits for the frame that has it (`done`), with Acira's colour transitions held for that frame (data-theme-settle, as the transfer reveal does).
 *  2. Forward: the new look grows from the button, 440 ms at Premium and 260 ms at Fast, Acira's --motion-ease-expo; the radius and the front's softness (14 % of the
 *     radius) both start at zero (a mask on ::view-transition-new(root) with two registered lengths). The old look stays still under it. No light of our own: the
 *     theme's frame light and plates arrive as the front passes.
 *  3. Back (Remove, or None): the theme's look closes into the button, 400 ms (236 at Fast), on the same expo ease (fast first, settling into the button).
 *  4. Animation speed None (Acira's Reduce motion: one switch, the transfer reveal's rule) or no view transitions: no motion. In Light a theme shows too (its Light sheet), and reveals the same way.
 * Every name under .app is lifted for the transition's length by the transfer reveal's own rule (receive.css), so the window is one picture.
 */
export type MorphDirection = 'in' | 'out';
export interface MorphOrigin { x: number; y: number }
type Transition = { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> };
const DONE_CAP_MS = 600, EXPO = 'cubic-bezier(.16, 1, .3, 1)';
export const MORPH_MS = { in: { premium: 440, fast: 260 }, out: { premium: 400, fast: 236 } } as const;
/** The front's feather: 14 % of the radius, so it grows from nothing with it. */
export const FEATHER = 0.14;

let running = false;
const wait = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
async function until(done: () => boolean, capMs: number): Promise<void> {
  const end = performance.now() + capMs;
  while (!done() && performance.now() < end) await wait(16);
}
/** Acira is in its Light appearance (the theme's Light sheet is the one to make ready). */
export const lightPage = () => document.querySelector('.app')?.getAttribute('data-theme') !== 'dark';
export const farCorner = (o: MorphOrigin, w: number, h: number) => Math.hypot(Math.max(o.x, w - o.x), Math.max(o.y, h - o.y));

/** Turns a theme on (`in`) or off (`out`) with the reveal; `apply` sends the settings change, `done` says when the interface shows its result. */
export async function themeMorph({ apply, done, origin, direction, prepare }: { apply: () => void; done: () => boolean; origin: MorphOrigin | null; direction: MorphDirection; prepare?: () => Promise<boolean> }): Promise<void> {
  const root = document.documentElement, app = document.querySelector('.app');
  const start = (document as Document & { startViewTransition?: (update: () => Promise<void>) => Transition }).startViewTransition;
  const speed = motionSpeed();
  if (running || speed === 'off' || !start || document.visibilityState !== 'visible' || !app || root.hasAttribute('data-mode-switch')) { apply(); return; }
  if (direction === 'in' && prepare && !(await prepare())) { apply(); return; }
  running = true;
  const at = origin ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 }, radius = farCorner(at, window.innerWidth, window.innerHeight), ms = MORPH_MS[direction][speed];
  root.style.setProperty('--tm-x', `${at.x}px`); root.style.setProperty('--tm-y', `${at.y}px`);
  root.dataset.modeSwitch = 'reveal'; root.dataset.transferReveal = ''; root.dataset.themeSettle = ''; root.dataset.themeMorph = direction;
  const unmark = () => {
    if (root.dataset.modeSwitch === 'reveal') delete root.dataset.modeSwitch;
    delete root.dataset.transferReveal; delete root.dataset.themeSettle; delete root.dataset.themeMorph;
    root.style.removeProperty('--tm-x'); root.style.removeProperty('--tm-y'); running = false;
  };
  let transition: Transition;
  try { transition = start.call(document, async () => { apply(); await until(done, DONE_CAP_MS); }); } catch { unmark(); apply(); return; }
  void transition.ready.then(() => {
    const frames = direction === 'in' ? [{ '--tm-r': '0px', '--tm-f': '0px' }, { '--tm-r': `${radius}px`, '--tm-f': `${radius * FEATHER}px` }] : [{ '--tm-r': `${radius}px`, '--tm-f': `${radius * FEATHER}px` }, { '--tm-r': '0px', '--tm-f': '0px' }];
    const ease = getComputedStyle(root).getPropertyValue('--motion-ease-expo').trim() || EXPO;
    // both ways on Acira's expo ease (fast first): a closing on the mirrored ease spent its first half outside the window (art lead, M4)
    root.animate(frames as unknown as Keyframe[], { duration: ms, easing: ease, fill: 'both', pseudoElement: direction === 'in' ? '::view-transition-new(root)' : '::view-transition-old(root)' });
  }, () => undefined);
  await transition.finished.then(() => undefined, () => undefined);
  unmark();
}

/**
 * The one entry point for anything else that turns a theme on or off from a pressed control (the Settings Theme row's tiles: the shop's themes, None; colour-editor's
 * ThemeSwatches). `patch` is the settings change the control sends, `apply` sends it (the control's own onChange). A patch that turns a theme on reveals it from the
 * control; one that takes the theme in use off (template '') closes it into the control; anything else is applied as it is. `done` may say when the interface shows
 * the result of a patch this file cannot read (a look of your own); without it the reveal waits for the theme's mark.
 */
export function revealTheme(origin: MorphOrigin | null, patch: { template?: string } & Record<string, unknown>, apply: () => void, done?: () => boolean, direction?: MorphDirection): Promise<void> {
  const root = document.documentElement, name = typeof patch.template === 'string' ? patch.template : undefined;
  // a caller that says when its look is there (a look of your own) decides the way itself: its patch may carry template: '' and still be no closing of a shop theme
  if (done) return themeMorph({ apply, origin, direction: direction ?? 'in', done });
  if (name) return import('../../templates/TemplateRoot').then(({ prepareTemplate }) => themeMorph({ apply, origin, direction: 'in', done: () => root.dataset.template === name, prepare: () => prepareTemplate(name, 600, lightPage()) }));
  if (name === '' && root.hasAttribute('data-template')) return themeMorph({ apply, origin, direction: 'out', done: () => !root.hasAttribute('data-template') });
  apply(); return Promise.resolve();
}
