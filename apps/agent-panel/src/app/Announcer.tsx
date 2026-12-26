// SPDX-License-Identifier: AGPL-3.0-only
// Screen-reader live regions. A card that needs the person is announced assertively (it may appear while they are typing,
// so focus is not moved); finished, stopped and failed tasks are announced politely. Text comes from fixed templates only.
import { useEffect, useState } from 'react'
import { renderApproval } from '../approvals/templates'
import { needsLine } from '../features/schedules/model'
import { cutShort, endedAs, needsOfRun } from '../run/endState'
import { appStore } from '../state/app'
import { isRuleOnlyRun, isTerminal, isWaitingOnUser, pendingApprovalIds, runsStore, type RunsState } from '../state/runs'

import { capital, tr } from '../ui/tr'
export interface Announcement { level: 'assertive' | 'polite'; text: string }

const countNotice = (run: RunsState['runs'][string], tpl: string): number => run.timeline.reduce((n, t) => n + (t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === tpl ? 1 : 0), 0)

/** What changed between two run-store snapshots that a person who cannot see the panel needs to hear. */
export function announcementsFor(prev: RunsState, next: RunsState, currentChatId: string): Announcement[] {
  const out: Announcement[] = []
  for (const id of next.order) {
    const run = next.runs[id]!
    const before = prev.runs[id]
    const beforePending = new Set(before ? pendingApprovalIds(before) : [])
    for (const approvalId of pendingApprovalIds(run)) {
      if (beforePending.has(approvalId)) continue
      const r = renderApproval(run.approvals[approvalId]!.request)
      out.push({ level: 'assertive', text: tr("pn.announcer.aciraNeedsYourDecisionWaiting", { title: r.title, where: r.where ? ` on ${r.where}` : '' }) })
    }
    if (run.pendingGrant && !before?.pendingGrant) out.push({ level: 'assertive', text: tr("pn.announcer.aciraAsksToUseAnother") })
    if (run.pendingCards.length > (before?.pendingCards.length ?? 0)) out.push({ level: 'assertive', text: tr("pn.announcer.aciraHasARequestWaiting") })
    if (run.state === 'awaiting_rules' && before?.state !== 'awaiting_rules') out.push({ level: 'assertive', text: tr("pn.announcer.reviewTheRulesForThis") })
    // R101 NETRECOVER: the browser's network engine restarted: the same sentence the thread shows, said once (carried on) or as the reason the task stopped
    if (run.chatId === currentChatId && before && countNotice(run, 'notice.network_restored') > countNotice(before, 'notice.network_restored')) out.push({ level: 'polite', text: tr("say.notice.network_restored") })
    if (run.chatId === currentChatId && before && before.state !== run.state && isTerminal(run.state) && !isRuleOnlyRun(run)) {
      // RULED 25 Dec 2026 (review round, finding 6): how it ended first: a task that needs the person (with the step), reached a limit, was cut short or could not be checked is not "finished"
      const how = endedAs(run)
      out.push({ level: 'polite', text: how === 'needs_you' ? needsLine(needsOfRun(run)) : how === 'away' ? tr('pn.schedules.run.awayLine') : how === 'limit' ? (cutShort(run) ? tr('pn.schedules.limit.stuck') : capital(tr('pn.schedules.run.limit')))
        : run.state === 'done' ? tr("pn.announcer.taskFinished") : run.state === 'stopped' ? (countNotice(run, 'notice.network_unproven') > 0 ? tr("say.notice.network_unproven") : tr("pn.announcer.taskStoppedWhatWasDone")) : run.state === 'error' ? tr("pn.announcer.theTaskEndedWithAn") : tr("pn.announcer.theTaskWasInterrupted") })
    }
  }
  return out
}

/** Is any run still waiting on the person (an approval, an account request, another card, the plan card)? */
export function anyoneWaiting(runs: RunsState): boolean {
  return runs.order.some(id => { const r = runs.runs[id]!; return isWaitingOnUser(r) || (!isTerminal(r.state) && r.state === 'awaiting_rules') })
}

export function Announcer() {
  const [assertive, setAssertive] = useState('')
  const [polite, setPolite] = useState('')
  useEffect(() => {
    let prev = runsStore.get()
    const timers: Record<Announcement['level'], ReturnType<typeof setTimeout> | undefined> = { assertive: undefined, polite: undefined }
    const set = (level: Announcement['level'], text: string) => (level === 'assertive' ? setAssertive : setPolite)(text)
    // Clear first so the same sentence is announced again; a sentence still waiting to be said is dropped when something newer or a clear comes.
    const say = (level: Announcement['level'], text: string) => { clear(level); timers[level] = setTimeout(() => { timers[level] = undefined; set(level, text) }, 30) }
    const clear = (level: Announcement['level']) => { if (timers[level]) clearTimeout(timers[level]); timers[level] = undefined; set(level, '') }
    const off = runsStore.subscribe(() => {
      const next = runsStore.get()
      const said = announcementsFor(prev, next, appStore.get().chatId)
      for (const a of said) say(a.level, a.text)
      // ERR-6: once nothing waits on the person any more, "Acira needs your decision" is not read out again, here or in another chat
      if (!said.some(a => a.level === 'assertive') && !anyoneWaiting(next)) clear('assertive')
      prev = next
    })
    // A chat switch: what was announced belongs to the chat that was on screen
    let chat = appStore.get().chatId
    const offApp = appStore.subscribe(() => { const id = appStore.get().chatId; if (id !== chat) { chat = id; clear('assertive'); clear('polite') } })
    // A pending announcement must not fire after the panel (or a test) is gone.
    return () => { off(); offApp(); clear('assertive'); clear('polite') }
  }, [])
  return (
    <div className="ap-sr-only">
      <div role="alert" aria-live="assertive" aria-atomic="true" data-testid="announce-assertive">{assertive}</div>
      <div role="status" aria-live="polite" aria-atomic="true" data-testid="announce-polite">{polite}</div>
    </div>
  )
}
