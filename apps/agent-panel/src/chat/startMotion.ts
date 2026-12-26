// SPDX-License-Identifier: AGPL-3.0-only
// The start of a chat (the founders, 24 Dec 2026): the greeting and its suggestions arrive as one piece, the greeting first and each suggestion 45 ms after the one before it, out of a small blur and a
// few pixels; when the first message is sent they leave the way they came, the last one first. One curve (agent-ui/motion.ts), opacity, transform and a small blur only; with reduced motion they are simply there.
import { DUR, EZ, moves, pace } from '@browser/features/agent-ui/motion'
import { surfaceOnItsWay } from './surfaceGlide'

const AWAY: Keyframe = { opacity: 0, transform: 'translateY(10px)', filter: 'blur(6px)' }, HERE: Keyframe = { opacity: 1, transform: 'none', filter: 'blur(0)' }
/** The greeting, the page it is about, each suggestion: in the order they are read. */
const partsOf = (start: HTMLElement): HTMLElement[] => [...start.querySelectorAll<HTMLElement>(':scope > h2, :scope > .ap-start__page, .ap-starter')]

export function startArrives(start: HTMLElement | null): void {
  if (!start || !moves() || surfaceOnItsWay()) return // side panel to full page and back: the start goes along with the page, it does not go and come again, blurred, in the middle of that (audit A2-06)
  partsOf(start).forEach((n, i) => n.animate([AWAY, HERE], { duration: DUR * pace(), delay: (i ? 60 + i * 45 : 0) * pace(), easing: EZ, fill: 'backwards', id: 'start' }))
}
/** The arrival played back, a little shorter: the same way, the same curve, the last to come is the first to go. */
export function startLeaves(start: HTMLElement | null): void {
  if (!start || !moves()) return
  const parts = partsOf(start)
  parts.forEach((n, i) => n.animate([HERE, AWAY], { duration: 380 * pace(), delay: (parts.length - 1 - i) * 35 * pace(), easing: EZ, fill: 'both', id: 'start' }))
}

/** Where the box's top was while the start was on screen: the copy that leaves stands on that, so it does not shift when the sent words make the box lower. */
let stood = ''
export const noteStart = (start: HTMLElement | null): void => { stood = start?.closest<HTMLElement>('.ap-chat')?.style.getPropertyValue('--au-dock') ?? '' }
export const startStood = (): string => stood
