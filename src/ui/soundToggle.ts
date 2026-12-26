import type { TabSound } from './tabSound';

/** 14.6 (the founder: the sound bars become the mute button when the pointer is on the tab). One control in the bars' slot, four looks:
 *  playing at rest        the live bars only (as in 14.5; no speaker beside them)
 *  playing, pointer on    the bars have become the speaker: the left bars gathered into its body, the right bars bent into its two arcs, the button's plate under them
 *  muted, pointer on      the speaker with the slash, at full strength, on its plate
 *  muted at rest          the speaker with the slash, quiet; no bars (no sound comes out)
 * Clicking while the pointer is on: the arcs pull in and the slash draws across (mute), or the slash wipes off and the arcs grow back (unmute). CSS draws every look from these two facts
 * (sound-toggle.css, under the tab's :hover / :focus-visible); this is the same table in code, so it can be tested. */
export interface SoundLook { bars: boolean; body: boolean; arcs: boolean; slash: boolean; plate: boolean; quiet: boolean }
export const soundLook = (sound: Exclude<TabSound, null>, engaged: boolean): SoundLook => sound === 'playing'
  ? { bars: !engaged, body: engaged, arcs: engaged, slash: false, plate: engaged, quiet: false }
  : { bars: false, body: true, arcs: false, slash: true, plate: engaged, quiet: !engaged };

/** The morph's length and curve are published with the animation speed (ui/sharedMotion.ts publishMotionSpeed): the tab-merge spring, none under Reduce motion. */
