import type { LineStep } from './navigationLine';

/** The loading light of Seamless, without the DOM (components/SeamlessLoadingLight.tsx draws it). How long the lamp takes to leave: the last of its way, then its fade
 *  (styles/seamless-loading.css has the same two numbers). */
export const LAMP_RUN_MS = 260, LAMP_FADE_MS = 320;
export type LampPhase = 'off' | 'on' | 'done' | 'gone';

/** What a load's step makes of the lamp. `done`: it runs to the far end and fades; `gone`: it fades where it stands (a load that was stopped or failed). */
export function lampAfter(phase: LampPhase, step: LineStep): LampPhase {
  if (step === 'begin') return 'on';
  if (phase !== 'on') return phase;
  return step === 'finish' ? 'done' : step === 'cancel' ? 'gone' : 'on';
}
