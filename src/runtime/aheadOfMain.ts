import type { BrowserSnapshot } from './types';

/**
 * What a window has drawn ahead of main (a tab pressed, opened or closed, a workspace, a theme), and when main's own state may take its place.
 *
 * 15.1: every change in main counts the revision up by one, a page's new title too. The window used to take the first state that was as many revisions on as it had
 * actions out, so while other pages were loading it took a state from BEFORE its own action: the tab just pressed went back to the last one for a moment, then came
 * again (11 presses in 60 with two pages changing their titles ten times a second, 42 in 60 with sixty). Main now answers an action with the revision that has it,
 * and nothing older is drawn. A tab that is closing goes once main says it is gone, which is after its page agreed: until then the states that still hold it wait.
 */
export interface Ahead {
  /** The revision on screen when the first of these actions was drawn, and how many were drawn since. */
  base: number; count: number;
  /** How many main has not answered yet, and the newest revision it answered with. */
  open: number; reached: number;
  /** Tabs drawn as closed. */
  gone: Set<string>;
  /** The newest state that came too early to be drawn. */
  early: BrowserSnapshot | null;
}

/** One more action drawn ahead of main: `from` is the state it was drawn over, `to` what it made of it. */
export function drawnAhead(ahead: Ahead | null, from: BrowserSnapshot, to: BrowserSnapshot, closing?: string): Ahead {
  const next = ahead ?? { base: from.revision, count: 0, open: 0, reached: 0, gone: new Set<string>(), early: null };
  next.count += 1; next.open += 1;
  if (closing && !to.tabs.some(tab => tab.id === closing)) next.gone.add(closing);
  return next;
}

/** Main answered one of them. An older main, or a refusal, answers without a revision: the count alone decides then, as it always did. */
export function answered(ahead: Ahead, revision: unknown): void {
  ahead.open = Math.max(0, ahead.open - 1);
  if (typeof revision === 'number' && revision > ahead.reached) ahead.reached = revision;
}

/** True while `state` is older than what the window already shows. */
export const isEarly = (ahead: Ahead | null, state: BrowserSnapshot): boolean => !!ahead
  && (ahead.open > 0 || state.revision < Math.max(ahead.base + ahead.count, ahead.reached) || (ahead.gone.size > 0 && state.tabs.some(tab => ahead.gone.has(tab.id))));

/** Kept until main has answered; a state is only ever replaced by a newer one. */
export function keepEarly(ahead: Ahead, state: BrowserSnapshot): void {
  if (!ahead.early || state.revision >= ahead.early.revision) ahead.early = state;
}
