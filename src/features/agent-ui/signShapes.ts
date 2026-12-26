// SPDX-License-Identifier: AGPL-3.0-only
/* The agent's one sign: a round field of dots, 7 across, that says what it is doing. One shape per state and no second symbol anywhere: rest (an even field), work (the light runs from the middle out), think (it runs
 * across, before it starts), ask (a question mark, in the accent), done (a tick), pause (two bars). Only work and think move. Drawn by DotMatrix, which fades from one shape to the next, dot by dot, about 12 times a second. */
export type SignState = 'rest' | 'work' | 'think' | 'ask' | 'done' | 'pause';
const MAP = {
  ask: '0011100010001000000100000110000010000000000001000',
  done: '0000000000000100000100000100010010000101000001000',
  pause: '0000000011011001101100110110011011001101100000000',
} as const;
/** How far a dot is from the middle; the field is round: a dot past 3.3 is not drawn (unless a shape needs it). */
const far = (r: number, c: number): number => Math.hypot(c - 3, r - 3);
/** The light of one dot over time: up in 45 % of the turn, down in the rest (1.35 s a turn), as drawn. */
const TURN = 1.35, LOW = .16;
const ease = (x: number): number => { const y = Math.min(1, Math.max(0, x)); return y * y * (3 - 2 * y); };
function wave(t: number, late: number): number { const at = (((t - late) / TURN) % 1 + 1) % 1; return LOW + (1 - LOW) * (at < .45 ? ease(at / .45) : 1 - ease((at - .45) / .55)); }
/** One dot of one frame: its opacity, or -1 where there is no dot. */
export function signValue(state: SignState, t: number, r: number, c: number): number {
  const i = r * 7 + c, d = far(r, c);
  if (state === 'ask' || state === 'done' || state === 'pause') { const ink = MAP[state][i] === '1'; return ink ? 1 : d > 3.3 ? -1 : .15; }
  if (d > 3.3) return -1;
  return state === 'rest' ? .86 : state === 'work' ? wave(t, d * .18) : wave(t, (r + c) * .072);
}
export const signMoves = (state: SignState): boolean => state === 'work' || state === 'think';
