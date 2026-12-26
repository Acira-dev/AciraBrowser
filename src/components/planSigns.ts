// SPDX-License-Identifier: AGPL-3.0-only
// PLANS (24 Dec 2026): the agent's sign on the plan cards, the plan card and the Plus offer. Each card has its own pattern (weave, scan, pulse) and its own starting
// point, so a page of them never shows one frame printed several times. None of the three ever lights the whole square, moving or still (the loader does, for a
// moment, and a still of it read as a QR code): at most 1, 12 and 24 of 49 dots. The resting frame (Reduce motion, out of view) is a calm, readable moment of
// each: weave at .3 s (a short trail), scan at .9 s (one diagonal), pulse at 2.4 s (a small ring). The values are the browser's own DotMatrix presets, shifted in time.
import { presetValue, type MatrixShape } from './DotMatrix';

type Sign = 'weave' | 'scan' | 'pulse';
const REST: Record<Sign, number> = { weave: 0.3, scan: 0.9, pulse: 2.4 };
const made = new Map<string, MatrixShape>();
/** A working sign: `preset` started `offset` seconds in (offset at most its rest moment); still, it shows its own calm frame. One object per (preset, offset). */
export function planSign(preset: Sign, offset = 0): MatrixShape {
  const id = `plan-${preset}-${offset}`;
  let shape = made.get(id);
  if (!shape) {
    // the grid's size comes from DotMatrix (7 x 7 from 24 px, else 5 x 5); passed on, so each pattern is drawn for the grid it is on
    const value = (t: number, r: number, c: number, R?: number, C?: number, p?: number) => presetValue(preset, t + offset, r, c, R, C, p);
    shape = { id, value, steady: false, rest: Math.max(0, REST[preset] - offset) };
    made.set(id, shape);
  }
  return shape;
}
/** The sign of the n-th card or row on a page: its own pattern and start. */
export const PLAN_SIGNS = [planSign('weave', 0), planSign('scan', 0.4), planSign('pulse', 2.3)] as const;
