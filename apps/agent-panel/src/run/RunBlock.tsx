// SPDX-License-Identifier: AGPL-3.0-only
// Everything one run shows inside the chat: permission card, progress list (<= 5 items), work-log fold, the cards the
// run raised (account access, lease, memory, schedule) and, after the final message, the control receipt.
import { AlertTriangle, Check, ChevronRight, FileText, Play, Pointer, RotateCcw, Square } from '@/ui/icons'
import { statusLineFor } from './labels'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { getRegistry } from '../app/registry'
import { PermissionCard } from '../permissions/PermissionCard'
import { openReplay, openSettings, prefsOf, useApp } from '../state/app'
import { hasOpenOffer, isBlockedOnPerson, isRuleOnlyRun, isTerminal, isWaitingOnUser, runsStore, useRun, waitedMs, workedMs, type RunView, cardAnswerOf } from '../state/runs'
import { AgentLights } from '@/ui/Lights'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { receiptBreakdown } from './activity'
import { MoreMenu } from './MoreMenu'
import { formatDuration, receiptLine, SEP } from './format'
import { currentLocale, tr, trRich, sayText, listFacts } from '../ui/tr'
import { formatCount } from '../features/account/model'
import { MemoryAnsweredLine } from '../features/memory/answered'
import { MemoryUsedLine } from '../features/memory/used'
import { LeavesReceipt } from '../features/leaves/LeavesReceipt'
import { RunFiles } from './FileCard'
import { useRecorded } from '../features/replay/useRecorded'
import { pagesFeature } from './pagesFeature'
import { HelpersBlocked } from '../approvals/HelpersBlocked'
import { creditsOutLine, cutShort, endedByAcira, endedForCredits, limitStopOf, needsOfRun, nothingSent, pauseParts, sentCount, sentSentence, touchedPages, unansweredEnd } from './endState'
import { accountGateStore, useGateSnapshot } from '../features/account/gate'
import { noCreditsRun, runErrorView } from '../chat/ChatError'

// RULED 12 Dec 2026 by the founder (the receipt "in one glance"): a page fact names the SITE only (no path, no port), a very long host is cut in
// its middle, so the line never breaks inside an address; the whole recorded value stays in the line's title and in Details (presentation only)
const HOST_MAX = 40
function siteOnly(v: string): string {
  return listFacts(v.split(', ').map(x => {
    const host = x.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '')
    return host.length > HOST_MAX ? `${host.slice(0, 20)}…${host.slice(-17)}` : host
  }))
}
function siteOnlySay<T extends { id: string; p?: Readonly<Record<string, unknown>> }>(s: T): T {
  const pages = s.p?.pages
  return s.id.startsWith('say.evidence.pages_') && typeof pages === 'string' ? { ...s, p: { ...s.p, pages: siteOnly(pages) } } : s
}
function factIcon(id: string) {
  if (id.startsWith('say.readback')) return <Check size={12} />
  if (id.startsWith('say.evidence.actions_')) return <Pointer size={12} />
  if (id.startsWith('say.evidence.unverified') || id === 'say.evidence.not_done') return <AlertTriangle size={12} />
  return <FileText size={12} />
}
import { CARD_EVENT_TYPES, foldsWork, noticeText, WorkLog } from './WorkLog'
import { OPEN_WORK_LOG, openWorkLog, wantsDetails } from './openWorkLog'
import { ScheduleWordsReply } from '../features/schedules/ScheduleWordsReply'
import { AgentWordsReply } from '../features/schedules/AgentWordsReply'
import { RunWithMe, ScheduleAnswered } from '../features/schedules/ScheduleLine'
import { ScheduleFiredLine } from '../features/schedules/ScheduleEvents'
import { needsLine } from '../features/schedules/model'
import { countsAsStep, stepCountOf } from './stepCount'
import { InjectionBlocked } from './InjectionBlocked'
import { PayRefused } from './PayRefused'
import { UsedBlock, usedLines } from './UsedBlock'
import { SubagentsBlock } from './SubagentsBlock'
import { TaskStopLine } from './TaskStopLine'
import { ConnectionLine } from './ConnectionLine'
import { copyAnswerChecked, MessageCopy } from '../chat/copyMessage'

/** Same convention as agent-core isRuleChangeCard: target 'saved' (or the rulechange_ id prefix) means a rule change, not a task plan. */
export const isRuleChangeCard = (card: { cardId: string; target?: string }): boolean => card.target === 'saved' || card.cardId.startsWith('rulechange_')

/** RULED 14 Dec 2026 (founder: "even though the agent stopped, the dot matrix is still making the animation of working"): the matrix MOVES only while the run is active and not waiting for the person.
 *  Stopped, finished, failed, paused by a limit, or a card waiting: the item that was current keeps a still mark (not done, not moving). */
export const runIsMoving = (run: RunView): boolean => !isTerminal(run.state) && run.state !== 'stopping' && !isBlockedOnPerson(run)

/** Act freely starts at once, so its plan is a live list in the chat; under Ask first the plan was the box's, and the line of steps on top of the box says how far it is (the list itself is in "Everything it did"). */
const useListInChat = (chatId: string): boolean => useApp(s => prefsOf(s, chatId).posture === 'skip_confirmations')

/** Sections of a run that sit between its live line and its folded steps (progress list, live line, THESE, steps row). Empty today: the parallel helpers' block registers here (one place, in order). */
export const UNDER_PROGRESS: Array<(props: { run: RunView }) => ReactNode> = []

/** What the current item's mark shows (DSN2 spec 2.2 / 2.6): it moves while the run works; a card that waits, or a run that is stopping, shows the steady grid at half ink; an ended run (done, stopped, paused, failed) has every light out.
 *  Never `paused`: that preset keeps breathing every 2.4 s, which is the founder's "the animation is still going after it stopped". */
export type ProgressMark = 'working' | 'rest' | 'stopped'
export const progressMark = (run: RunView): ProgressMark => (isTerminal(run.state) ? 'stopped' : runIsMoving(run) ? 'working' : 'rest')
/** The checklist is meant to hold 5 items at most (the model is told so); a longer one still shows its current item: the window of 5 around it (two before it, it, two after), never a scrollbar. */
export const PROGRESS_SHOWN = 5
export function progressWindow(items: RunView['progress']): RunView['progress'] {
  if (items.length <= PROGRESS_SHOWN) return items
  const at = items.findIndex(it => it.status === 'in_progress' || it.status === 'needs_review')
  const cur = at >= 0 ? at : Math.max(0, items.findIndex(it => it.status === 'pending') - 1)
  const from = Math.min(Math.max(0, cur - 2), items.length - PROGRESS_SHOWN)
  return items.slice(from, from + PROGRESS_SHOWN)
}

export function ProgressList({ items, moving = true, mark }: { items: RunView['progress']; /** false: the run is not working now (ended, stopping or waiting for the person): the current item's mark is still */ moving?: boolean; /** DSNB1: what the current item's mark shows; without it, `moving` decides (moving: working, else the steady grid) */ mark?: ProgressMark }) {
  const state: ProgressMark = mark ?? (moving ? 'working' : 'rest')
  // an item that turns done DRAWS its check once; a list that is drawn for the first time (a reopened chat) shows its checks drawn already
  const before = useRef<ReadonlyMap<string, string>>(new Map())
  useEffect(() => { before.current = new Map(items.map(it => [it.text, it.status])) }, [items])
  if (items.length === 0) return null
  return (
    <div className="ap-progress" aria-label={tr("pn.run.RunBlock.progress")} data-mark={state}>
      <p className="ap-progress__title">{tr("pn.run.RunBlock.progress")}</p>
      <ul>
        {progressWindow(items).map((it, i) => {
          const was = before.current.get(it.text)
          const current = it.status === 'in_progress' || it.status === 'needs_review'
          return (
            <li key={i} data-status={it.status} title={it.text}>
              {/* DSNB1 (DSN2 2.2): every item has its node ON the rail, out of the text's way (absolute): the matrix for the current one, a check for a finished one, a bead for one still to come; the text never moves for a node */}
              <span className="ap-progress__node" aria-hidden="true" data-kind={current ? 'current' : it.status}>
                {current && <span className="ap-progress__mark" data-still={state === 'working' && it.status === 'in_progress' ? undefined : ''}><AgentLights state={it.status === 'needs_review' && state === 'working' ? 'rest' : state} size={13} /></span>}
                {it.status === 'done' && <Check size={14} className={was !== undefined && was !== 'done' ? 'a-tick' : undefined} />}
              </span>
              <span className="ap-progress__text">{it.text}</span>
              {it.status === 'needs_review' && <span className="ap-pill" data-decision="ask">{tr("pn.run.RunBlock.checkThis")}</span>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * R101 CARD6 (real Workspace runs: "Two cards are open at once: the plan card and a Connect Gmail card", and two Connect cards for one task naming two apps of the same provider): the person never sees two cards at
 * the same time for one task. A "Connect <app>" suggestion is an extra: it waits while a question of the run is open (the plan card, an approval, a safety check) and is drawn once per task; the question itself is never held.
 * Returns the keys of the suggestion events that are not drawn now.
 */
export function hiddenNudges(run: Pick<RunView, 'state' | 'timeline'> & Partial<Pick<RunView, 'cards'>>): Set<string> {
  const hidden = new Set<string>()
  // LAND22 (h): a plan card still waiting for the person is a question of the run even before the run's state says so (the suggestion arrives first, the card a moment later: it was drawn, then hidden, then drawn again = 'the same nudge card appeared 2 times')
  const planOpen = run.timeline.some((item) => item.kind === 'event' && item.event.type === 'card' && (run.cards?.[item.event.card?.cardId] ?? item.event.card)?.state === 'draft')
  const busy = planOpen || run.state === 'awaiting_rules' || run.state === 'awaiting_approval' || run.state === 'quarantined'
  let shown = false
  for (const item of run.timeline) {
    if (item.kind !== 'event' || item.event.type !== 'integration.nudge') continue
    if (busy || shown) hidden.add(item.key)
    else shown = true
  }
  return hidden
}

/** Cards raised by the run that need space of their own. Unknown ones are skipped, never shown as raw data. */
function RaisedCards({ run, task, part = 'all' }: { run: RunView; /** R101 land2: what the person asked in this turn: a plan card names THAT task, not the chat */ task?: string; /** 'rest' = a live run: its answered plan is not drawn (the rules are on the page's sheet and under +); 'all' = a finished run */ part?: 'all' | 'rest' | 'plan' }) {
  const reg = getRegistry()
  const hiddenNudge = hiddenNudges(run)
  return (
    <>
      {run.timeline.map(item => {
        if (item.kind !== 'event' || !CARD_EVENT_TYPES.includes(item.event.type)) return null
        if (hiddenNudge.has(item.key)) return null
        const e = item.event
        // DSNB9: the answered plan card of a working run belongs to its block; a question (the card still open) and every other card stay outside it
        // DSNB13c (REAL51): at the end of the task the rules line is where it stays from THAT frame on (it was missing for the 300 ms the block folds and came back as one more row at the end of them: the answer moved down a row a second time)
        const inBlock = e.type === 'card' && !isRuleChangeCard(run.cards[e.card.cardId] ?? e.card) && run.state !== 'awaiting_rules'
        if (part !== 'all' && inBlock !== (part === 'plan')) return null
        if (e.type === 'card') {
          const card = run.cards[e.card.cardId] ?? e.card
          // Rule-change cards ("Save to my rules", plain-language edits) are C's: Apply / Edit / Cancel, never "Run task".
          const RuleChange = reg.RuleChangeCard
          if (RuleChange && isRuleChangeCard(card)) {
            // RULECARD8: the core settles a cancelled / stopped rule card without a second card event, so a card still 'draft' when its run is over was never applied: it is answered, not actionable
            return <div key={item.key}><ErrorBoundary label={tr("pn.run.RunBlock.thisRuleChange")}><RuleChange card={card} interactive={card.state === 'draft' && !isTerminal(run.state)} /></ErrorBoundary></div>
          }
          return (
            <PermissionCard key={item.key} card={card} chatId={run.chatId} task={task} interactive={run.state === 'awaiting_rules'} ended={isTerminal(run.state)} />
          )
        }
        const Custom = reg.eventRenderers[e.type]
        if (!Custom) return null
        if (e.type === 'lease.requested' || e.type === 'memory.proposed' || e.type === 'schedule.proposed') {
          // Pending ones live in the pinned dock (one interactive copy); here only a one-line trace in order.
          const waiting = run.pendingCards.some(c => c.key === item.key)
          // R101 conn: an access request names the agent that asked, and once it is answered the line is gone: what came of it is the next row ("... was given access" / "You did not give ... access"), so "You answered the request for access for an external agent." said nothing
          if (e.type === 'lease.requested' && !waiting) return null
          const what = e.type === 'lease.requested' ? `access for ${e.client || 'an external agent'}` : e.type === 'memory.proposed' ? 'something to remember' : 'a schedule'
          // 14.12 clarity (FIX 4): after a restart the line reads the answer the core recorded (Saved / Not saved), as it did before
          if (e.type === 'memory.proposed' && !waiting) { const ans = cardAnswerOf(run, 'memory', e.id); return <MemoryAnsweredLine key={item.key} id={e.id} fallback={tr("pn.run.RunBlock.youAnsweredTheRequestFor", { what: what })} {...(ans ? { recorded: { saved: ans.saved, text: ans.text ?? e.text } } : {})} /> }
          // 14.12 clarity: an answered schedule card says what came of it ("Scheduled" with its line, or "You didn't schedule …"), never "You answered the request for a schedule"
          if (e.type === 'schedule.proposed' && !waiting) { const ans = cardAnswerOf(run, 'schedule', e.schedule.id); return <ScheduleAnswered key={item.key} chatId={run.chatId} title={e.schedule.title} {...(ans ? { saved: ans.saved, ...(ans.scheduleId ? { scheduleId: ans.scheduleId } : {}) } : {})} /> }
          return <p key={item.key} className="ap-cardline" data-card-state={waiting ? 'pending' : 'answered'}>{waiting ? tr("pn.run.RunBlock.waitingForYourDecision", { what: what }) : tr("pn.run.RunBlock.youAnsweredTheRequestFor", { what: what })}</p>
        }
        // The pinned dock draws a pending account-access request; the fold carries its one bold "Waiting for you" row (APQ-9).
        const pinned = e.type === 'grant.requested' && run.pendingGrant?.seq === e.seq
        if (pinned) return null
        return <div key={item.key} className="ap-raised"><ErrorBoundary label={tr("pn.run.RunBlock.thisCard")}><Custom event={e} chatId={run.chatId} runId={run.runId} runState={run.state} /></ErrorBoundary></div>
      })}
    </>
  )
}

/** 90 §9 / THR-6: a stopped run says so ONCE, in the thread, as one Acira line with the two things to do next: "Stopped after step 2 ·
 *  nothing was submitted   Resume  Run again". The fold above keeps its own time; the receipt adds nothing. */
/** The first letter of a sentence becomes small when the sentence continues a line ("Stopped · nothing was submitted"); scripts without letter case are left as they are. */
const lowerFirst = (s: string): string => s.charAt(0).toLocaleLowerCase(currentLocale()) + s.slice(1)
/** The event that says a schedule started this run, by the clock or by the person's "Run now". */
const firedOf = (run: RunView) => { for (const t of run.timeline) if (t.kind === 'event' && t.event.type === 'schedule.fired') return t.event; return undefined }
function StoppedLine({ run, onResume, onRunAgain, isLast = true, creditsGone = false, wrote = false }: { run: RunView; onResume?: () => void; onRunAgain?: () => void; /** DSNB13e (REAL56): words of the turn stand above the line (the answer that was being written when it stopped): "Stopped before it did anything" is not true then */ wrote?: boolean; /** only the latest turn offers Resume / Run again: an older stopped run is history */ isLast?: boolean; /** the run ended for credits and they are still gone: no Continue, the credits sentence (read live by RunBlock, so Continue comes back when credits do) */ creditsGone?: boolean }) {
  const unanswered = unansweredEnd(run)
  const ended = run.state === 'stopped' || run.state === 'interrupted'
  if (isRuleOnlyRun(run)) return null
  // RULED 25 Dec 2026 (review round, finding 8): Acira cut it short after steps that kept failing: what it wrote is what it had, it did not finish (the row under it has Run again)
  if (cutShort(run)) return <p className="ap-acira-line ap-endline" data-testid="stopped-line" data-reason="stuck"><span className="ap-stopmark" aria-hidden="true" /><span>{tr('pn.replay.plan.endStuck')}</span></p>
  if (!ended && !(run.state === 'done' && unanswered)) return null
  // APQ-11: nobody answered the question: the thread's end says so, with the way back
  if (unanswered) {
    const done = nothingSent(run) ? tr("pn.run.RunBlock.nothingWasDone") : sentSentence(run)
    return (
      <p className="ap-acira-line ap-endline" data-testid="stopped-line" data-reason="unanswered">
        <span className="ap-stopmark" aria-hidden="true" />
        <span>{unanswered.minutes ? tr("pn.run.RunBlock.stoppedNoAnswerIn", { minutes: unanswered.minutes, run: done }) : tr("pn.run.RunBlock.stoppedNoAnswer", { run: done })}</span>
        {isLast && onRunAgain && <button type="button" className="ap-link-btn" data-testid="ask-again" onClick={onRunAgain}>{tr("pn.run.RunBlock.askAgain")}</button>}
      </p>
    )
  }
  // the ledger says it: how far it got and whether anything was sent
  // (a gate, not a number said: with a receipt it is the engine's own tally; the NUMBER the person reads is stepCountOf(run), run/stepCount.ts: DSNB10)
  const steps = run.receipt?.steps ?? run.timeline.filter(t => t.kind === 'step' && countsAsStep(t.step)).length
  // STOP1 (RULED 14 Dec 2026, the founder's real run "just stopped in its place"): "Stopped" is the person's own Stop. When Acira ended the run (its safety checks reached their limit for one task, the credits ran out, a refused answer,
  // the kill switch, a network restart) the line says so plainly, in Acira's words, and offers Continue from where it was (the same exact-step resume as Resume: it re-checks every permission and repeats nothing already done).
  const byAcira = endedByAcira(run)
  // RULED 25 Dec 2026 (R3): a scheduled run that stopped at a step that needs the person: which step, what was sent before it, and one key: the same task again with them there. No Continue: nobody answers for that run.
  // (review round, small b and c): the sentence stands once: on the line above that opens its steps (WorkLog.tsx) when there is one, else here; with it goes the mark (its place stays, so the words keep their edge)
  const said = foldsWork(run)
  if (byAcira === 'needs_you') {
    const scheduleId = firedOf(run)?.scheduleId
    if (said && !isLast && sentCount(run) === 0) return null
    return (
      <div className="ap-acira-line ap-endline ap-endline--paused" data-testid="stopped-line" data-reason="acira" data-code={byAcira}>
        <span className={said ? undefined : 'ap-pausemark'} aria-hidden="true" />
        <div className="ap-endline__body">
          {!said && <p className="ap-endline__head">{needsLine(needsOfRun(run))}</p>}
          {sentCount(run) > 0 && <p className="ap-endline__kept">{sentSentence(run, tr('pn.run.beforeItPaused'))}</p>}
          {isLast && scheduleId && <RunWithMe scheduleId={scheduleId} />}
        </div>
      </div>
    )
  }
  // RULED 25 Dec 2026 (review round, finding 11): a run with nobody there stopped because the safety check could not be reached: that is said, not that the person is needed for the step. Run again, no Continue (nobody answers for that run).
  if (byAcira === 'no_safety_check') {
    if (said && !isLast && sentCount(run) === 0) return null
    return (
      <div className="ap-acira-line ap-endline ap-endline--paused" data-testid="stopped-line" data-reason="acira" data-code={byAcira}>
        <span className={said ? undefined : 'ap-pausemark'} aria-hidden="true" />
        <div className="ap-endline__body">
          {!said && <p className="ap-endline__head">{tr('pn.schedules.run.awayLine')}</p>}
          {sentCount(run) > 0 && <p className="ap-endline__kept">{sentSentence(run, tr('pn.run.beforeItPaused'))}</p>}
          {isLast && onRunAgain && <button type="button" className="acira-btn ap-endline__continue" onClick={onRunAgain}>{tr("pn.run.RunBlock.runAgain")}</button>}
        </div>
      </div>
    )
  }
  if (byAcira !== undefined) {
    // DSNB1 (RULED 14 Dec 2026, founder: LIM1 D, "never a button that cannot work"): the credits ran out and are still gone (the buffer used up too): no Continue and no Run again (the server refuses a start at zero), the credits sentence with the numbers
    // and the day they return (the account menu's own figures, endState.creditsOutLine). Unknown figures (an older server) keep the button: the server decides.
    const why = byAcira === 'guard_ceiling' ? tr('pn.run.end.pausedCeiling') : byAcira === 'guard_credits_out' ? (creditsGone ? creditsOutLine(accountGateStore.get().snapshot) : tr('pn.run.end.pausedCredits')) : tr('pn.run.end.byAcira')
    // DSNB1 (DSN2 spec 5, founder: "Paused" and "Stopped" must differ at a glance): Acira's own pause is TWO parts with its own mark (two bars, not the stop square): the lead and the reason (line 1), what is kept (line 2), then Continue as a quiet button
    const parts = pauseParts(why, currentLocale())
    const kept = [parts.rest, steps === 0 ? '' : sentSentence(run, tr('pn.run.beforeItPaused'))].filter(Boolean).join(' ')
    return (
      <div className="ap-acira-line ap-endline ap-endline--paused" data-testid="stopped-line" data-reason="acira" data-code={byAcira}>
        <span className="ap-pausemark" aria-hidden="true" />
        <div className="ap-endline__body">
          <p className="ap-endline__head">{parts.lead ? <><strong className="ap-endline__lead">{parts.lead}</strong> {parts.reason}</> : <strong className="ap-endline__lead">{parts.reason}</strong>}{' '}</p>
          {kept && <p className="ap-endline__kept">{kept}</p>}
          {!creditsGone && isLast && (steps > 0 && onResume
            ? <button type="button" className="acira-btn ap-endline__continue" data-testid="resume" onClick={onResume} title={tr("pn.run.RunBlock.pickUpWhereItStopped")}>{tr("setup.continue")}</button>
            : onRunAgain && <button type="button" className="acira-btn ap-endline__continue" onClick={onRunAgain}>{tr("pn.run.RunBlock.runAgain")}</button>)}
        </div>
      </div>
    )
  }
  const sent = sentCount(run)
  const what = lowerFirst(sentSentence(run).replace(/[.。]$/, ''))
  // U2-26: the fold's header carries the time and the step count ("Stopped after 0:55 · 42 steps"); this line says what it means for the page
  // R101 RA-4: with no step the line says what really happened: tabs it had opened (a tab is not a step), or that nothing was done ("before it started" after 13 s of work was not true)
  const opened = run.opened?.length ?? 0
  // DSNB13e (REAL56): "nothing was done" only when it is true of the whole turn: no step, no tab AND no words on screen. A turn stopped while its answer was being written gets the ordinary stopped line (with what was sent: nothing).
  const alone = steps === 0 && (opened > 0 || !wrote) // the lines that say it all by themselves
  const head = steps === 0 && opened > 0 ? tr('run.stopped.tabs', { n: opened }) : steps === 0 && !wrote ? tr('run.stopped.none') : run.state === 'interrupted' ? tr("pn.run.RunBlock.stoppedWhenAciraClosed") : tr("agent.chats.stopped")
  // 21 Dec 2026: the one line of the work above already says it stopped and after how long: this line says only what it means, with Resume
  const under = !alone && foldsWork(run) && run.state === 'stopped' // the line above carries the stop sign and the time
  const text = alone ? head : under ? sentSentence(run) : `${head} · ${what}`
  return (
    <p className="ap-acira-line ap-endline" data-testid="stopped-line" data-under={under || undefined}>
      {!under && <span className="ap-stopmark" aria-hidden="true" />}
      <span>{text}</span>
      {/* R101 W-UX: ONE next step: Resume when it had started (pick up where it stopped), Run again when it had not */}
      {isLast && steps > 0 && onResume
        ? <button type="button" className="ap-link-btn" data-testid="resume" onClick={onResume} title={tr("pn.run.RunBlock.pickUpWhereItStopped")}>{tr("dl.resume")}</button>
        : isLast && onRunAgain && <button type="button" className="ap-link-btn" onClick={onRunAgain}>{tr("pn.run.RunBlock.runAgain")}</button>}
    </p>
  )
}

/** DSNB9: true for 300 ms after `working` turns false, known in the very render it does (the block of a run that ends folds away instead of vanishing). A run opened already finished never lingers. */
function useLinger(working: boolean, ms = 300): boolean {
  const [was, setWas] = useState(working)
  const [linger, setLinger] = useState(false)
  if (was !== working) { setWas(working); setLinger(!working) }
  useEffect(() => {
    if (!linger) return undefined
    const t = window.setTimeout(() => setLinger(false), ms)
    return () => window.clearTimeout(t)
  }, [linger, ms])
  return linger
}

export function RunBlock({ runId, narration, answering, interim, wrote, onResume, onRunAgain, task, isLast = true }: { runId: string; narration?: string; /** DSNB13e (REAL56): the turn shows words above its end line (a stopped turn's held answer): the end line does not say it did nothing */ wrote?: boolean; /** DSNB13c (REAL53): an earlier text of the run that the final answer did not repeat: a quiet note inside the opened work block */ interim?: string; /** THR-1: the answer itself is on screen */ answering?: boolean; onResume?: () => void; onRunAgain?: () => void; /** the person's message of this turn (the plan card's task line) */ task?: string; isLast?: boolean }) {
  const run = useRun(runId)
  const account = useGateSnapshot() // DSNB1 (LIM1 D): read live, so a Continue held back at zero credits comes back when credits do
  const listInChat = useListInChat(run?.chatId ?? '')
  const lingering = useLinger(!!run && !isTerminal(run.state))
  if (!run) return null
  const creditsGone = endedForCredits(run, account)
  // RULE9: a rule sentence that saved nothing: Acira's own line (the core's note), nothing of a task around it
  if (isRuleOnlyRun(run)) {
    const notes = run.timeline.flatMap(t => t.kind === 'event' && t.event.type === 'notice' && (t.event.tpl === 'notice.rule_not_saved' || t.event.tpl === 'notice.rule_needs_site') ? [t.event] : [])
    if (notes.length > 0) return <div className="ap-run" data-run-id={run.runId} data-state={run.state}>{notes.map(e => <p key={e.seq} className="ap-acira-line" data-testid="rule-note">{noticeText(e)}</p>)}</div>
    // 14.11 Insider 2: the answer to the person's words about a schedule: the line, and the schedules with their switches (no task around it)
    const schedule = run.timeline.flatMap(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.schedule_words' ? [t.event] : [])
    if (schedule.length > 0) return <div className="ap-run" data-run-id={run.runId} data-state={run.state}>{schedule.map(e => <ScheduleWordsReply key={e.seq} values={e.values} />)}</div>
    // the founder's "remove stuff like schedules etc from the chat": the running task, a saved skill, the agent's own settings
    const own = run.timeline.flatMap(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.agent_words' ? [t.event] : [])
    if (own.length > 0) return <div className="ap-run" data-run-id={run.runId} data-state={run.state}>{own.map(e => <AgentWordsReply key={e.seq} values={e.values} />)}</div>
  }
  const working = !isTerminal(run.state)
  const blockPhase = working || lingering // while it works, and for the 300 ms it folds away after the end
  // DSNB1 (DSN2 spec 2.1 / 4.1): the Subagents block sits right under the progress checklist, in its own boundary; nothing is drawn for a run without helpers. It carries each helper's own Stop, so the old strip under the live line is gone.
  const subagents = <ErrorBoundary label="run.subagents" watch={run.workers}><SubagentsBlock run={run} /></ErrorBoundary>
  // the one place for a further block (the parallel helpers'): under the progress list and the live line, above the folded steps
  // END1 (founder, 16 Dec 2026): a task that is done with every step ticked folds its checklist away into the quiet "Worked for ... steps" row (it opens there); a run that stopped, failed or still has an open step keeps it in view.
  // Only where that row exists (a step was taken). The checklist stays mounted while the run works and for the 300 ms the fold takes, in the same fold as the rest of the block (260 ms; at once with reduced motion); a finished
  // run opened from the history draws it only inside the row.
  // RULED 21 Dec 2026 (the agent's new design): whatever way it ended, a task that did something has ONE quiet line, "4 steps, 23 seconds", and everything about the work is inside it: the checklist, every step, the helpers, the
  // rules it had, the tabs, what the answer is based on. A warning, a stop and what it needs of the person stay in view.
  const inside = foldsWork(run)
  const fired = firedOf(run) // RULED 25 Dec 2026 (F11): each run of a schedule carries its day and time
  const checklistFolds = inside && run.progress.length > 0
  const listShown = run.progress.length > 0 && (listInChat || isTerminal(run.state)) && (!checklistFolds || (blockPhase && listInChat))
  const steps = <ErrorBoundary label="run.steps" watch={run.timeline.length}><WorkLog run={run} more={inside ? <>{subagents}<RaisedCards run={run} task={task} part="plan" />{pagesFeature.PagesUsed && <pagesFeature.PagesUsed runId={run.runId} />}<ResultFooter runId={run.runId} part="facts" isLast={isLast} /></> : undefined} narration={narration} answering={answering} interim={interim} checklist={run.progress.length > 0 && (checklistFolds || !listShown) ? <ProgressList items={run.progress} moving={runIsMoving(run)} mark={progressMark(run)} /> : undefined} slot={UNDER_PROGRESS.length > 0 ? UNDER_PROGRESS.map((Section, i) => <ErrorBoundary key={i} label="run.section"><Section run={run} /></ErrorBoundary>) : undefined} /></ErrorBoundary>
  return (
    <div className="ap-run" data-flip="run" data-run-id={run.runId} data-state={run.state}>
      {fired && <ScheduleFiredLine event={fired} />}
      {/* RULED 14 Dec 2026 (founder: the chat was blank while the task worked): a section that cannot be drawn is one plain line (with Retry); the others, the person's own words and the composer stay */}
      {listShown && (
        <div className="ap-fold ap-run__checklist" data-folded={checklistFolds || undefined}><div className="ap-fold__in">
          <ErrorBoundary label="run.progress" watch={run.progress}><ProgressList items={run.progress} moving={runIsMoving(run)} mark={progressMark(run)} /></ErrorBoundary>
        </div></div>
      )}
      {/* DSNB9 (founder, 15 Dec 2026): while the task works everything it shows is ONE block on the chat's own column: what it does now, the helpers, the last steps and their count, the tab with its actions, and the rules as the last quiet line;
          a finished run keeps the order it had (helpers above the fold, the rules after the cards) */}
      {!working && !inside && subagents}
      <div className={working ? 'ap-slab' : 'ap-slab ap-slab--ended'} data-state={run.state}>
        {steps}
        {/* UX audit (22 Dec 2026): as in 14.11, while the task works its rules are the block's last quiet line ("Rules for this task", one press opens them) */}
        {working && run.state !== 'awaiting_rules' && <div className="ap-slab__rules"><RaisedCards run={run} task={task} part="plan" /></div>}
      </div>
      <RaisedCards run={run} task={task} part={blockPhase || inside ? 'rest' : 'all'} />
      {/* 14.11 Insider 2: the answer to the person's words about the agent's own things typed while this task worked ("stop the hourly thing" in the schedule's own chat): in view under the task,
          never inside its folded steps (the run it stopped folds them away at once) */}
      <OwnAnswers run={run} />
      {/* DSNB13 (the real-AI tester: in a finished task the rows stood 34, 34 and then 98 px apart, a notice line sat between "Rules" and "Tabs used"): the rows are ONE group (helpers, Worked for, Rules, Tabs used); the notice lines come after it */}
      {isTerminal(run.state) && !inside && pagesFeature.PagesUsed && <pagesFeature.PagesUsed runId={run.runId} />}
      <HelpersBlocked run={run} />
      <InjectionBlocked run={run} />
      <PayRefused run={run} />
      <TaskStopLine run={run} hide={creditsGone ? ['guard.credits_out'] : undefined} {...(isLast && onResume && !creditsGone ? { onContinue: onResume } : {})} />
      <ConnectionLine active={!isTerminal(run.state) && !isWaitingOnUser(run)} />
      <StoppedLine run={run} onResume={onResume} onRunAgain={onRunAgain} isLast={isLast} creditsGone={creditsGone} wrote={wrote} />
      <RunFiles run={run} />
    </div>
  )
}

function OwnAnswers({ run }: { run: RunView }) {
  const answers = run.timeline.flatMap(t => t.kind === 'event' && t.event.type === 'notice' && (t.event.tpl === 'notice.schedule_words' || t.event.tpl === 'notice.agent_words') ? [t.event] : [])
  if (answers.length === 0) return null
  return <div className="ap-run__own" data-testid="own-answers">{answers.map(e => e.tpl === 'notice.agent_words' ? <AgentWordsReply key={e.seq} values={e.values} /> : <ScheduleWordsReply key={e.seq} values={e.values} />)}</div>
}

export function ResultFooter({ runId, answer, onRunAgain, isLast, forkAt, part }: { /** a task with a line for its work: 'facts' = what is inside that line, and under the answer (no part given) only the cautions and the actions */ part?: 'facts';  runId: string; answer?: string; onRunAgain?: () => void; /** the chat’s latest turn */ isLast?: boolean; /** R101 UI-6: the message this turn ends with: "Fork from here" in More forks the chat up to and including it */ forkAt?: string }) {
  const run = useRun(runId)
  const [details, setDetails] = useState(() => part === 'facts' && wantsDetails(runId))
  const [more, setMore] = useState(false)
  useEffect(() => {
    if (part !== 'facts') return undefined
    const on = (e: Event) => { if ((e as CustomEvent<{ runId: string; details?: boolean }>).detail?.runId === runId && wantsDetails(runId)) setDetails(true) }
    window.addEventListener(OPEN_WORK_LOG, on)
    return () => window.removeEventListener(OPEN_WORK_LOG, on)
  }, [part, runId])
  const reg = getRegistry()
  // REP-2: "Watch replay" only for a run that saved something to watch
  // R101 REPM (Part A): every run with a recording has its Watch replay in its own answer's row, not only the newest (the row shows on hover / focus; the latest stays visible).
  // A run is asked by what it recorded, not by its step count: a follow-up that only re-adopted the chat's open page still holds that page's last picture (the Recordings list shows it).
  // The latest run with page steps asks for its plan; every other run is told by ONE light question for the whole chat (recordings.list), so a long chat does not fetch a plan per run.
  const hadSteps = !!run?.receipt && (run.receipt.steps > 0 || (run.steps ?? 0) > 0)
  const recorded = useRecorded(runId, !!run?.receipt && !!reg.ReplayView, isLast === false || !hadSteps ? run?.chatId : undefined)
  if (!run?.receipt) return null
  if (isRuleOnlyRun(run)) return null
  const facts = part === 'facts', all = !facts && !foldsWork(run) // the facts are inside the line of the work, or here when there is no such line
  const state = run.state
  const stopped = state === 'stopped' || state === 'interrupted'
  const failed = state === 'error'
  const limit = limitStopOf(run)
  const unanswered = !!unansweredEnd(run)
  const touched = touchedPages(run)
  // D11: the latest failed turn has its card above the composer with "Try again": the hover row does not offer a second Retry for the same thing
  const cardRetries = failed && isLast !== false && runErrorView(run).actions.some(a => a.id === 'retry' || a.id === 'wait' || a.id === 'resume')
  const noCredits = noCreditsRun(run) // CREDIT17: a run that ended for no credits left has nothing to run again until they return: no Run again / Retry
  // THR-2: the receipt's time is the time worked, with the time waited for the person beside it
  const clock = { workedMs: workedMs(run), waitedMs: waitedMs(run) }
  const line = receiptLine(run.receipt, state, clock, stepCountOf(run))
  // ERR-5 / THR-3 / sweep 99: a plain answer ends with its actions and no receipt line. The quiet line (and its Details) appears only when it has something
  // to say: a question asked or denied, a block, a wait, a failure, a limit. "0 approvals" is noise. Otherwise Details stays reachable through the "…" More menu.
  // A stopped run says it once, in its own line above; a failure says "Didn’t finish · 0:02" and the card says why.
  // FIX-3: a command the engine found in this answer is not put on the clipboard silently: the answer is copied without it, and the person is told (the icon, and the right-click menu's Copy answer, are the same copy: chat/copyMessage)
  const copy = () => copyAnswerChecked(answer ?? '', run.receipt?.answerCheck?.commands)
  const lead = failed ? `${tr("agent.chats.didntFinish")}${clock.workedMs < 1000 ? '' : `${SEP}${formatDuration(clock.workedMs)}`}` : limit ? tr("pn.run.RunBlock.pausedAtTheLimit") : unanswered ? tr("pn.run.RunBlock.1AskedNoneAnswered") : ''
  // QUA-4: what the person was asked and what they answered: "1 asked, 1 denied" (the receipt's own count is only the allowed ones)
  const asked = Object.values(run.approvals)
  const deniedN = asked.filter(a => a.resolved && ['deny', 'deny_note', 'ask_element', 'never_element'].includes(a.resolved.choice)).length
  const askedText = asked.length > 0 && (deniedN > 0 || unanswered) ? (unanswered ? '' : tr("pn.run.RunBlock.askedDenied", { asked: asked.length, denied: deniedN })) : undefined
  // "What Acira used" says the safety checks and the questions asked in its own lines under the answer: the quiet line does not say them a second time
  const usedKeys = new Set(usedLines(run).map(r => r.key))
  const tail = failed && run.receipt.steps === 0 ? [] : line.parts.slice(2).flatMap((p, i) => (line.kinds[i + 2] === 'approvals' ? (unanswered ? [] : askedText !== undefined ? [askedText] : usedKeys.has('hand') || run.receipt!.approvals === 0 ? [] : [p]) : usedKeys.has('check') && line.kinds[i + 2] === 'cleared' ? [] : [p]))
  const visible = [...(lead ? [lead] : []), ...tail].join(SEP)
  const lineShown = !stopped && (failed || limit !== undefined || (touched && visible !== ''))
  // P1: the engine's check of the answer (where a number / address / command came from; what the page showed after a payment or send). Plain facts join the evidence line; the cautions are their own line.
  const checks = run.receipt.answerCheck?.says ?? []
  const neutral = (id: string) => id === 'say.readback.pay_both' || id === 'say.readback.pay_amount' || id === 'say.readback.pay_ref' || id === 'say.readback.pay_confirmed' || id === 'say.readback.unsure_pay' || id === 'say.readback.unsure_send' || id === 'say.readback.sent' || id === 'say.answer.page.link_src'
  // RULED 12 Dec 2026 by the founder (the receipt "in one glance"): the same engine facts, ONE fact per line with its own small icon, never one run-on sentence joined by dots
  const evidenceRows = [...(run.receipt.evidence?.says ?? []), ...checks.filter(s => neutral(s.id))].map(s => ({ id: s.id, text: sayText(siteOnlySay(s), ''), full: sayText(s, '') })).filter(r => r.text)
  const evidenceText = evidenceRows.map(r => r.text).join(SEP)
  // FIX-3: one caution per line (they used to run together as one grey paragraph)
  const checkRows = checks.filter(s => !neutral(s.id)).map(s => ({ id: s.id, text: sayText(s, '') })).filter(r => r.text)
  // U1-20 / U3-15: with nothing to copy, retry or watch, the row under the line would hold only "…" (it read as a thread still thinking): the menu sits in the line itself
  // an offer of this task still waits for an answer: running it again comes after that
  const again = !!onRunAgain && !stopped && !cardRetries && !hasOpenOffer(run)
  const hasActions = !!answer || again || (!!reg.ReplayView && recorded === true)
  const moreInLine = all && lineShown && !hasActions
  const asToggle = all && failed && tail.length === 0
  const more_ = <MoreMenu run={run} replay={recorded === true} older={isLast === false} onOpenChange={setMore} onDetails={all ? (lineShown ? undefined : () => setDetails(d => !d)) : () => openWorkLog(run.runId, true)} detailsOpen={details} forkAt={forkAt} />
  const say = facts || all
  return (
    <div className="ap-result" data-testid={facts ? 'receipt-facts' : 'receipt'} data-quiet={say && lineShown ? undefined : ''}>
      {/* SEC-REAL-1 r2: what the answer is based on, made by the engine from the run's own steps (never the model's words) */}
      {say && evidenceText && (
        <ul className="ap-result__facts ap-result__evidence" data-testid="evidence">
          {evidenceRows.map((r, i) => <li key={`${r.id}:${i}`} className="ap-result__fact" title={r.full}><span className="ap-result__facticon" aria-hidden="true">{factIcon(r.id)}</span><span className="ap-result__facttext">{r.text}</span></li>)}
        </ul>
      )}
      {!facts && checkRows.length > 0 && (
        <ul className="ap-result__checks" role="note" data-testid="answer-check">
          {checkRows.map((r, i) => <li key={`${r.id}:${i}`} className="ap-result__check"><AlertTriangle size={12} aria-hidden="true" /><span>{r.text}</span></li>)}
        </ul>
      )}
      {/* CREDITUI4 (founder ruling): what the task cost is part of the finished run's footer by default, one quiet line in the style of its neighbours; the full sentence and the counts by kind stay under Details. A receipt with no credits (an old run, signed out, a chat-only or rule-only turn) shows nothing here. */}
      {!facts && run.guardReceipt?.credits !== undefined && run.guardReceipt.credits > 0 && (
        <ul className="ap-result__facts" data-testid="credits-footer">
          <li className="ap-result__fact"><span className="ap-result__facticon" aria-hidden="true"><FileText size={12} /></span><button type="button" className="ap-result__facttext ap-result__factlink" title={tr('pn.credits.clarity.what')} onClick={() => openSettings('plan')}>{tr('pn.credits.receiptShort', { credits: run.guardReceipt.credits })}</button></li>
        </ul>
      )}
      <UsedBlock run={run} only={all ? undefined : facts ? 'quiet' : 'loud'} />
      {/* a run that failed before its first step has no line of work above: its one line is built the way that line is (the sign, the words, the arrow at the end), not a second kind of line */}
      {say && lineShown && asToggle && (
        <div className="ap-result__line" data-toggle="">
          <button type="button" className="ap-log__toggle" aria-expanded={details} aria-label={`${visible}${SEP}${details ? tr("pn.approvals.ApprovalCard.hideDetails") : tr("qn.details")}`} onClick={() => setDetails(d => !d)}><Square size={18} className="ap-log__done" /><span>{visible}</span><ChevronRight size={16} className="ap-log__chev" /></button>
          {moreInLine && more_}
        </div>
      )}
      {say && lineShown && !asToggle && (
        <p className="ap-result__line">
          {/* 90 §9: the fold above already says the time and the steps */}
          <span className="ap-sr-only">{line.parts.slice(0, 2).join(SEP)}{SEP}</span>{visible}
          {line.clauses.length > 0 && (touched || limit !== undefined) && <span className="ap-result__clauses">{SEP}{line.clauses.join(SEP)}</span>}
          {run.receipt.leaves && run.receipt.secretsToAi === 0 && touched && <span className="ap-result__clauses">{trRich("pn.run.RunBlock.noPasswordsOrCardNumbers", { SEP: SEP })}</span>}
          {' '}
          <button type="button" className="ap-link-btn ap-result__more" aria-expanded={details} onClick={() => setDetails(d => !d)}>{details ? tr("pn.approvals.ApprovalCard.hideDetails") : tr("qn.details")}<ChevronRight size={12} className="ap-act__chev" /></button>
          {moreInLine && more_}
        </p>
      )}
      {details && (
        <dl className="ap-breakdown" data-testid="receipt-breakdown" aria-label={tr("pn.replay.ReplayView.whatHappened")}>
          {receiptBreakdown(run).map(row => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd><strong>{row.value}</strong>{row.detail && row.detail.length > 0 && <span className="ap-muted"> · {row.detail.join(' · ')}</span>}</dd>
            </div>
          ))}
        </dl>
      )}
      {details && <LeavesReceipt receipt={run.receipt} />}
      {details && run.guardReceipt && (run.guardReceipt.credits !== undefined
        ? <p className="ap-result__line" data-testid="guard-receipt">{tr('pn.credits.receipt', { credits: run.guardReceipt.credits, count: run.guardReceipt.decisions })}{run.guardReceipt.kinds && <span className="ap-muted" data-testid="guard-receipt-kinds"> · {tr('pn.credits.kinds', run.guardReceipt.kinds)}</span>}</p>
        : <p className="ap-result__line" data-testid="guard-receipt">{tr('pn.guard.receipt', { count: run.guardReceipt.decisions })}</p>)}
      {!facts && line.warnings.map(w => <p key={w} className="ap-result__warn" role="note">{w}</p>)}
      {/* UX-5 / THR-5: the actions under the answer show on hover or focus of the whole turn and stay on the latest one (CSS); the rest is behind More */}
      {!facts && !moreInLine && <div className="ap-row ap-result__actions" data-lone={!hasActions || undefined}>
        {answer && <MessageCopy label={tr("pn.app.copyAnswer")} onCopy={copy} />}
        {again && !noCredits && <button type="button" className="at-msg-action" onClick={onRunAgain}><RotateCcw size={14} /> {touched ? tr("pn.run.RunBlock.runAgain") : tr("dl.retry")}</button>}
        {reg.ReplayView && recorded === true && <button type="button" className="at-msg-action" onClick={() => openReplay(run.runId)}><Play size={14} /> {tr("agent.chats.replay")}</button>}
        {more_}
        {/* 14.12 clarity (C3): the answer says when its prompt carried the person's saved notes, with the way to see them and to stop using them here */}
        {(run.memoryUsed ?? 0) > 0 && <MemoryUsedLine chatId={run.chatId} count={run.memoryUsed!} />}
      </div>}
    </div>
  )
}
