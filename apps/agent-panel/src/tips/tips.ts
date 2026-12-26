// SPDX-License-Identifier: AGPL-3.0-only
// TIPS1: first-use tips, ONE at a time (video notes 3:48). A tip explains a control the first time it becomes relevant: the Stop of a running task, Take over, the helpers block, the credits.
// Rules: one tip on screen at a time; at most one tip per task; the first control of the task wins (Stop before Take over before the helpers before the credits: TIPS2, a lower one that mounted first took the floor, sat in a
// hover-only row nobody could see, and kept Stop's tip away for the whole task); never while a card waits for the person's answer (a tip must never cover or delay a decision: it hides and waits); once seen or dismissed it is
// never shown again. The seen-state is the guide's own per-profile store (`coachSeen`: main's settings with a local copy), keys `tip:<id>`.
import { useCallback, useEffect } from 'react'
import { guideStore, markCoachSeen, syncGuideFromLocal, useGuide } from '../state/guide'
import { appStore } from '../state/app'
import { isTerminal, isWaitingOnUser, runsStore } from '../state/runs'
import { createStore, useStore } from '../state/store'

export type TipId = 'stop' | 'takeover' | 'helpers' | 'credits'
export const tipKey = (id: TipId): string => `tip:${id}`
/** the order the tips are given the floor in, when two want it at once */
const RANK: Record<TipId, number> = { stop: 0, takeover: 1, helpers: 2, credits: 3 }

interface TipsState {
  /** the tip that holds the floor (open, or hidden for a moment because a card needs an answer) */
  active?: TipId
  /** the task (run) the last tip was shown in: no second tip in the same task */
  taskTip?: string
}
export const tipsStore = createStore<TipsState>({})
/** RULED 14 Dec 2026 (founder: tips removed for now): the first-use tips never show. The code, the strings and the tests stay; flip this to bring them back. */
export const TIPS_ENABLED = false
let enabled = TIPS_ENABLED
/** tests of the tips themselves switch them on; every other test, and the real app, run with the constant */
export const resetTipsForTests = (on: boolean = TIPS_ENABLED): void => { tipsStore.set({}); enabled = on }

/** The tip is done: seen for good, the floor is free. Called by "Got it", Esc, and by using the control the tip explains. */
export function dismissTip(id: TipId): void {
  if (!enabled) return // tips are off: nothing is written to the guide's store
  markCoachSeen(tipKey(id))
  if (tipsStore.get().active === id) tipsStore.set(s => ({ ...s, active: undefined }))
}

/**
 * `relevant`: the control is on screen and has just become useful. `task`: the run the moment belongs to (at most one tip per task); none = not tied to a task.
 * Open = relevant, not seen, holding the floor, and no card waits for an answer.
 */
export function useTip(id: TipId, relevant: boolean, task?: string): { open: boolean; dismiss: () => void } {
  const seen = useGuide(g => g.seen.includes(tipKey(id)))
  const active = useStore(tipsStore, s => s.active)
  const taskTip = useStore(tipsStore, s => s.taskTip)
  // a card (an approval, the plan, a grant, a takeover) or a state that says the run waits for the person: the tip hides and waits
  // (the run the tip belongs to; a tip with no task: the chat that is open. A card waiting in another chat, or an old run that never ended, covers nothing here and must not hide a tip for good.)
  const chatId = useStore(appStore, s => s.chatId)
  const waiting = useStore(runsStore, s => s.order.some(runId => {
    const r = s.runs[runId]
    if (!r || isTerminal(r.state)) return false
    if (task !== undefined ? r.runId !== task : r.chatId !== chatId) return false
    return isWaitingOnUser(r) || r.state === 'awaiting_approval' || r.state === 'awaiting_rules'
  }))
  const wants = enabled && relevant && !seen
  useEffect(() => {
    if (!wants) { if (tipsStore.get().active === id) tipsStore.set(s => ({ ...s, active: undefined })); return }
    syncGuideFromLocal() // another view may have dismissed it since this one loaded (TIPS3): then it is seen and this view does not claim the floor
    if (guideStore.get().seen.includes(tipKey(id))) return
    const s = tipsStore.get()
    // a control that comes first in the order takes the floor from one that only just claimed it in this same task (a tip that mounted a moment earlier); the person has seen neither
    const outranks = s.active !== undefined && s.active !== id && RANK[id] < RANK[s.active] && (task === undefined || s.taskTip === task || s.taskTip === undefined)
    if (!outranks && (s.active !== undefined || (task !== undefined && s.taskTip === task))) return
    tipsStore.set(p => ({ ...p, active: id, ...(task !== undefined ? { taskTip: task } : {}) }))
  }, [wants, id, task, active, taskTip])
  const dismiss = useCallback(() => dismissTip(id), [id])
  return { open: wants && active === id && !waiting, dismiss }
}

export const tipSeen = (id: TipId): boolean => guideStore.get().seen.includes(tipKey(id))
