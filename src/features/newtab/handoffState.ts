// SPDX-License-Identifier: AGPL-3.0-only
/* R101 W-GLIDE (founder W15: "the search bars and things are fading two times away and then coming back, overlapping"): the hand-off from the New Tab box to the chat page has ONE owner and ONE
 * entry. This is its state machine, pure (tests/handoff-state.test.ts); boxGlide.ts is the only thing that moves it.
 *
 *   idle      nothing in flight
 *   gliding   the layer is on screen (the box's twin glides to the composer's place, the page's own content fades, the message and the live line are drawn). Entered ONCE per Enter: a second
 *             `start` while it is in flight is refused (a second box, a second set of animations, is exactly the doubling this removes), and the layer is never moved or rebuilt while it is here
 *             (the New Tab page being swapped for the chat ground does not touch it: it lives in the page pane, not in the page).
 *   swapped   the agent view has drawn the chat and the glide has landed: the layer is cut in that frame (not faded: the agent view is drawn over it with the same composer, message and live line,
 *             at the same pixels). Then idle again.
 *   failed    the start did not work: the layer says so in place, with "Try again". Leaves for idle only by `reset`.
 */
export type HandoffPhase = 'idle' | 'gliding' | 'swapped' | 'failed';
export type HandoffEvent = 'start' | 'done' | 'fail' | 'reset';

export function nextHandoff(phase: HandoffPhase, event: HandoffEvent): HandoffPhase {
  if (event === 'reset') return 'idle';
  if (phase === 'idle') return event === 'start' ? 'gliding' : 'idle';
  if (phase === 'gliding') return event === 'done' ? 'swapped' : event === 'fail' ? 'failed' : 'gliding'; // start: refused
  return phase; // swapped / failed hold until reset: nothing starts over them
}

/** Can a new hand-off begin? Only from idle. */
export const canStart = (phase: HandoffPhase): boolean => phase === 'idle';

/** When the layer may be cut: when the agent view says it has drawn the chat, but never in the middle of the glide (the twin lands first). Milliseconds from now. */
export function cutIn(elapsedMs: number, glideMs: number): number {
  return Math.max(0, glideMs - Math.max(0, elapsedMs));
}
