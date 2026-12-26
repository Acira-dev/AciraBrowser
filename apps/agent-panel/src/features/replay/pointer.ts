// SPDX-License-Identifier: AGPL-3.0-only
// REPLAY1 (founder, 11 Dec 2026): "I can't see the mouse pointer, nor what the agent is doing, like where it's clicking". Pure: where the pointer is at one moment of the replay, read only from the
// recorded pictures that carry a point (the picture taken just before a step acted: core replay/plan.ts). Between two recorded points the pointer moves from the first to the next over
// the last moments before the next one (a presentation of two real points: nothing is invented, no picture is made up), then it pulses where the step acted and rests there a while.
// Everything is a function of the display clock, so seeking forward, backward and playing give the same picture. Inert: it only draws.
import type { Rect } from '@contracts'
import type { ReplayFrameRef } from './plan'
import { ACT_DWELL_MS } from './plan'

/** The pointer starts toward the next place this long (display clock) before the step acts there. */
export const GLIDE_MS = 800
/** The pulse where a step acted lasts this long (the picture just before the action is shown for ACT_DWELL_MS of it). */
export const PRESS_MS = ACT_DWELL_MS + 300
/** After the pulse the pointer rests where it acted, like a real mouse, for this long, then it is not drawn (it would only mislead on a page it has not touched). */
export const REST_MS = 5000

export interface Pointer {
  /** fractions (0..1) of the picture */
  x: number
  y: number
  phase: 'glide' | 'press' | 'rest'
  /** the picture this place belongs to (the one just before the step acted) */
  actSeq: number
  /** the target's box in that picture's own pixels, only while that picture is the one in view (phase 'press') */
  box?: Rect
}

const ease = (k: number): number => (k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k))

/**
 * The pointer of `tabId` at display time `displayMs`. `toDisplay` maps a real time of the run onto the display clock (the player's timeline). Pictures of other tabs and sealed
 * (protected) pictures never show a pointer.
 */
export function pointerAt(frames: ReadonlyArray<ReplayFrameRef>, tabId: string | null, displayMs: number, toDisplay: (realMs: number) => number): Pointer | null {
  if (!tabId) return null
  let cur: ReplayFrameRef | undefined
  let next: ReplayFrameRef | undefined
  for (const f of frames) {
    if (f.tabId !== tabId || !f.point || f.protected) continue
    if (toDisplay(f.tMs) <= displayMs) cur = f
    else { next = f; break }
  }
  if (next?.point) {
    const dt = toDisplay(next.tMs) - displayMs
    if (dt <= GLIDE_MS) {
      const from = cur?.point ?? next.point
      const k = cur ? ease(1 - dt / GLIDE_MS) : 1
      return { x: from.x + (next.point.x - from.x) * k, y: from.y + (next.point.y - from.y) * k, phase: 'glide', actSeq: next.seq }
    }
  }
  if (!cur?.point) return null
  const age = displayMs - toDisplay(cur.tMs)
  if (age <= PRESS_MS) return { x: cur.point.x, y: cur.point.y, phase: 'press', actSeq: cur.seq, ...(cur.box ? { box: cur.box } : {}) }
  if (age <= REST_MS) return { x: cur.point.x, y: cur.point.y, phase: 'rest', actSeq: cur.seq }
  return null
}
