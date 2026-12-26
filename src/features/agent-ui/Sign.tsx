// SPDX-License-Identifier: AGPL-3.0-only
// The agent's sign is the browser's own classic dot matrix (the co-founder's notes, 22 Dec 2026: the round 7 x 7 sign read as "some random dot matrix"): the 5 x 5 square field of
// src/components/DotMatrix.tsx with its own presets. At rest: mark. Working: loader. Reading: scan. Needs you: needsYou. Paused or ended: off (steady). Done: check.
// The round 7 x 7 shapes (signShapes.ts) are retired from the screen; the states and their names stay, so every caller is unchanged.
import { DotMatrix, type MatrixPreset } from '../../components/DotMatrix';
import type { SignState } from './signShapes';
export type { SignState };
// paused or ended is `off` (all lights out, steady), never the classic `still`, which breathes every 2.4 s: nothing moves after a task ends (the founder, 14 Dec 2026)
const PRESET: Record<SignState, MatrixPreset> = { rest: 'mark', work: 'loader', think: 'scan', ask: 'needsYou', done: 'check', pause: 'off' };
/** The agent's sign. In the ink of the text beside it; a question is in the accent. */
export function Sign({ state = 'rest', size = 22, label, className = '', reducedMotion = false }: { state?: SignState; size?: number; label?: string; className?: string; reducedMotion?: boolean }) {
  return <DotMatrix preset={PRESET[state]} rows={5} size={size} bare lights dot={.7} tone={state === 'ask' ? 'accent' : 'ink'} reducedMotion={reducedMotion} label={label} className={`au-sign ${className}`.trim()} state={state} />;
}
