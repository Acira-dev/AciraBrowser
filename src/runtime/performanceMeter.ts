import type { Settings } from './types';

/** 15.1 (a member, 27 Dec: "like a big meter ... to set performance to maximum or balanced or minimal"). The meter keeps nothing of its own: a step IS the tab settings under it (when unused tabs
 *  unload, which tabs load at start), so those rows always say what the meter did, and changing one of them by hand is "your own mix" (null).
 *  What costs time on the way back to a tab was measured first (27 Dec, the real app, a page of 2,500 rows): a tab at rest, one whose picture was let go and one that was frozen are all back in
 *  about 35-40 ms; an unloaded one takes 340 ms and a real site its whole load. So the steps differ in unloading and loading ahead, and freezing stays on at every step: it costs nothing on the
 *  way back and leaves the processor to the page in front. */
export type PerformanceStep = 'minimal' | 'balanced' | 'maximum';
export const PERFORMANCE_STEPS: readonly PerformanceStep[] = ['minimal', 'balanced', 'maximum'];
type Kept = Pick<Settings, 'memorySaver' | 'memorySaverChosen' | 'loadAhead'>;

/** Minutes until an unused tab unloads. Maximum: the longest time there is; before that only when the computer is really short of memory (desktop/tab-sleep.cjs). Balanced: no time chosen, as Acira comes. */
export const STEP_MINUTES: Record<PerformanceStep, number> = { minimal: 2, balanced: 15, maximum: 720 };

/** What a step sets. The sites that never sleep are the person's own list and stay. */
export function performancePatch(step: PerformanceStep, settings: Kept): Kept {
  return {
    memorySaver: { enabled: true, idleMinutes: STEP_MINUTES[step], neverSleep: settings.memorySaver?.neverSleep ?? [] },
    memorySaverChosen: step !== 'balanced',
    loadAhead: step === 'maximum' ? 'recent' : 'off',
  };
}

/** The step the settings stand at, or null: the person's own mix. */
export function performanceStep(settings: Kept): PerformanceStep | null {
  const saver = settings.memorySaver, minutes = saver?.idleMinutes ?? STEP_MINUTES.balanced, ahead = settings.loadAhead ?? 'off';
  if (saver && saver.enabled === false) return null;
  const chosen = settings.memorySaverChosen === true || minutes !== STEP_MINUTES.balanced;
  return PERFORMANCE_STEPS.find(step => (chosen === (step !== 'balanced')) && minutes === STEP_MINUTES[step] && ahead === (step === 'maximum' ? 'recent' : 'off')) ?? null;
}

/** Where the handle stands for the person's own mix: the step it is closest to. */
export function nearestStep(settings: Kept): PerformanceStep {
  const own = performanceStep(settings); if (own) return own;
  const saver = settings.memorySaver, minutes = saver?.idleMinutes ?? STEP_MINUTES.balanced;
  if (saver?.enabled === false || minutes >= 120) return 'maximum';
  return minutes < 5 && (settings.loadAhead ?? 'off') === 'off' ? 'minimal' : 'balanced';
}
