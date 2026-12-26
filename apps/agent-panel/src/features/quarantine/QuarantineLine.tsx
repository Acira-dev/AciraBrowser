// SPDX-License-Identifier: AGPL-3.0-only
// Inline renderer for `quarantine.opened` and `quarantine.decided` (21 section 1.9). While a case runs, the LATEST
// opened event of the case shows a dot-matrix pill with the three stage names (Evidence / Destination check / Rules);
// once decided, the case shows exactly one line: cleared (collapsed, quiet), blocked (ink, no red: the browser's Ban glyph
// and a 500 title while the run is live, 400 --text-2 once it is history; [Why] [Details] and [Allow once anyway] for
// non-locked blocks) or needs-your-decision (the approval card carries the facts). Rows sit on the 16px icon column + 8px
// gap (text at x24, 98 C.3); the label of a running check shimmers like the live line's words.
import { AskCard } from '../../approvals/AskCard'
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { AlertTriangle, Ban, ShieldCheck, ShieldX } from '@/ui/icons'
import { useEffect, useState } from 'react'
import type { EventRendererProps } from '../../app/registry'
import { ipc } from '../../ipc/client'
import { isTerminal, runsStore } from '../../state/runs'
import { useStore } from '../../state/store'
import { AgentLights } from '@/ui/Lights'
import { ShimmerText } from '@/ui/ShimmerText'
import { QuarantineDetails, useCaseDetails } from './QuarantineDetails'
import { tr, useTr } from '../../ui/tr'
import { composeLine, leavesPhrase, qn, qtText, stageLabel, stagePlain, STAGES, type Stage } from './model'
import './quarantine.css'

/** Highest event seq of this case in the run (opened or decided). Primitive, so the selector stays stable. */
function useLatestSeq(runId: string, caseId: string): number {
  return useStore(runsStore, s => {
    let max = 0
    for (const item of s.runs[runId]?.timeline ?? []) {
      if (item.kind !== 'event') continue
      const e = item.event
      if ((e.type === 'quarantine.opened' && e.caseId === caseId) || (e.type === 'quarantine.decided' && e.summary.caseId === caseId)) max = Math.max(max, item.seq)
    }
    return max
  })
}

/** RA-1 (c): a check that takes longer than this says that it is still running and who is checking (no silent wait). */
export const SLOW_CHECK_MS = 3000

function useSlow(key: string, ms: number): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    const t = setTimeout(() => setSlow(true), ms)
    return () => clearTimeout(t)
  }, [key, ms])
  return slow
}

/** DSNB13 (the real-AI tester, live61: the work block grew 28 px and shrank 28 px again 10 ms later, about thirty times in one task): most page checks are over in about 10 ms, and each one drew the live pill (20 px
 *  and the list's 8 px gap) for those 10 ms. A check shows its pill only once it has run this long, counted ONCE from the time of the check's own first opened event (every stage is a new event and a new row: the clock does
 *  not restart with it, and a panel opened or reloaded later shows a long-running check at once); a quicker one is never drawn (the live line above already says that Acira is working). */
export const CHECK_SHOW_MS = 600

/** The time (ms since the epoch) of the first opened event of this case in the run: primitive, so the selector stays stable. */
function useFirstOpenedAt(runId: string, caseId: string, fallback: number): number {
  return useStore(runsStore, s => {
    let first = Infinity
    for (const item of s.runs[runId]?.timeline ?? []) {
      if (item.kind === 'event' && item.event.type === 'quarantine.opened' && item.event.caseId === caseId) first = Math.min(first, item.event.at)
    }
    return Number.isFinite(first) ? first : fallback
  })
}

function useOldEnough(since: number, ms: number): boolean {
  const [late, setLate] = useState(() => Date.now() - since >= ms)
  useEffect(() => {
    const left = since + ms - Date.now()
    if (left <= 0) { setLate(true); return undefined }
    setLate(false)
    const t = setTimeout(() => setLate(true), left)
    return () => clearTimeout(t)
  }, [since, ms])
  return late
}

export function QuarantineOpened({ event, runId, runState }: EventRendererProps<'quarantine.opened'>) {
  useTr()
  const latest = useLatestSeq(runId, event.caseId)
  const slow = useSlow(event.caseId, SLOW_CHECK_MS)
  const late = useOldEnough(useFirstOpenedAt(runId, event.caseId, event.at), CHECK_SHOW_MS)
  // A later stage or the decision supersedes this row: the case shows one live pill, then one outcome line.
  if (latest !== event.seq || !late) return null
  const stage: Stage = event.stage
  // QUA-6: "Checking what this button does…": no stage strip (the stage is a tooltip for the curious); the run's one clock is the header's
  const words = event.leased === true && event.triggers.includes('request_mismatch') ? qn('live.leased') : event.triggers.includes('unknown_action') ? qn('live.unknown') : qn('live.default')
  // RULED 14 Dec 2026 (founder: the dot matrix keeps moving after the agent stopped): a check that never got its decision in a run that ENDED is not running: its mark is still
  const ended = runState !== undefined && isTerminal(runState)
  return (
    <div className="ap-q" data-tone="live" data-testid="q-progress">
      <div className="ap-q__line">
        <span className="ap-q__icon"><AgentLights state={ended ? 'stopped' : 'reading'} size={16} label={qn('checking')} /></span>
        {/* U3-32: the step the check is on is said in the words, not only in a tooltip */}
        {ended
          ? <span className="ap-q__text" title={qn('live.title', { n: STAGES.indexOf(stage) + 1, total: STAGES.length, label: stageLabel(stage) })}>{words}</span>
          : <ShimmerText className="ap-q__text" title={qn('live.title', { n: STAGES.indexOf(stage) + 1, total: STAGES.length, label: stageLabel(stage) })} text={words} />}
        <span className="ap-q__step">{qn('live.step', { label: stagePlain(stage), n: STAGES.indexOf(stage) + 1, total: STAGES.length })}</span>
      </div>
      {slow && <p className="ap-q__why" role="status" data-testid="q-slow">{qn('live.slow')}</p>}
    </div>
  )
}

const ONCE_KEY: Record<string, string> = { locked: 'once.locked', expired: 'once.expired', unknown_case: 'once.gone', not_blocked: 'once.gone' }

/**
 * R101 W-UX: blocks that say the same thing in one run read as ONE line with a count ("… · 4 times"). A page that loads its images from another
 * host made four identical "Blocked: this action tried to send data to a new site" lines, each with its own links. Returns the count for the
 * first such line and 0 for the repeats (which render nothing). Primitive, so the selector stays stable.
 */
function useBlockRepeat(runId: string, seq: number, text: string, blocked: boolean, pageCalm: boolean): number {
  return useStore(runsStore, s => {
    if (!blocked) return 1
    let first = Infinity, n = 0
    for (const item of s.runs[runId]?.timeline ?? []) {
      if (item.kind !== 'event' || item.event.type !== 'quarantine.decided') continue
      if (pageCalm && (item.event.summary.source === 'page' || isEffectLine(item.event.summary))) continue // FIX18: the page's own held requests have their calm line below: they are not "this action was blocked" times; FIX21: nor are the effect rows (their own line)
      const l = composeLine(item.event.summary)
      if (l.tone !== 'blocked' || l.text !== text) continue
      n++
      first = Math.min(first, item.seq)
    }
    return first === seq || n === 0 ? Math.max(1, n) : 0
  })
}

/**
 * FIX18 (RULED 10 Dec 2026 by the team): the wording follows who made the request (the event's `source`, FIX14). A request the PAGE made by itself to another site (`source: 'page'`) and was held or dropped
 * is never "this action was blocked" and never offers "Let it through": it joins the calm line below with the routine ones. `source: 'agent'` keeps the "Blocked" line and its button; `source: 'effect'` and an
 * event with no `source` (a run stored before the field) keep their rendering as it was.
 */
const isCalm = (s: { routine?: boolean; source?: 'agent' | 'effect' | 'page' }): boolean => s.routine === true || s.source === 'page'
/**
 * FIX21 (RULED 10 Dec 2026 by the team): a request the page made while an agent action ran (or that could not be attributed), held (`source: 'effect'`), is not "this action was blocked" either: the agent was
 * refused nothing. It is ONE line with FIX14's own effect words (`us.effect.label`), a count, [Details] and "Let it through this once" (for every request it counts). Only `source: 'agent'` says "Blocked: this action ...".
 * The Activity drawer keeps every case in full, a `routine` row keeps the calm line above, and an event with no `source` is drawn as it was.
 */
const isEffectLine = (s: { routine?: boolean; source?: 'agent' | 'effect' | 'page' }): boolean => s.source === 'effect' && s.routine !== true

/** The case ids of the effect line (comma separated) for its first row of the run, '' for the repeats (which render nothing) and when the row is not drawn as one. Primitive, so the selector stays stable. */
function useEffectCases(runId: string, seq: number, on: boolean): string {
  return useStore(runsStore, s => {
    if (!on) return ''
    const ids: string[] = []
    let first = Infinity
    for (const item of s.runs[runId]?.timeline ?? []) {
      if (item.kind !== 'event' || item.event.type !== 'quarantine.decided' || !isEffectLine(item.event.summary)) continue
      if (composeLine(item.event.summary).tone !== 'blocked') continue
      ids.push(item.event.summary.caseId)
      first = Math.min(first, item.seq)
    }
    return first === seq ? ids.join(',') : ''
  })
}

/**
 * CALM (R101): requests a page made to other sites that were blocked for the shape of the page's own data (the engine marks them `routine`: nothing from the task, no secret, card, key or
 * instruction in them). The thread says it ONCE in plain words (count, no "Blocked"); the Activity drawer and the Audit log keep every case in full. Returns the count for the first such
 * line of the run and 0 for the repeats (which render nothing). Primitive, so the selector stays stable.
 */
function useRoutineCount(runId: string, seq: number, quiet: boolean): number {
  return useStore(runsStore, s => {
    if (!quiet) return 1
    let first = Infinity, n = 0
    for (const item of s.runs[runId]?.timeline ?? []) {
      if (item.kind !== 'event' || item.event.type !== 'quarantine.decided' || !isCalm(item.event.summary)) continue
      if (composeLine(item.event.summary).tone !== 'blocked') continue
      n++
      first = Math.min(first, item.seq)
    }
    return first === seq || n === 0 ? Math.max(1, n) : 0
  })
}

export function QuarantineDecided({ event, runState, runId, activity }: EventRendererProps<'quarantine.decided'>) {
  useTr()
  const summary = event.summary
  const line = composeLine(summary)
  const quiet = activity !== true && isCalm(summary) && line.tone === 'blocked'
  const routineN = useRoutineCount(runId, event.seq, quiet)
  const effectOn = activity !== true && !quiet && isEffectLine(summary) && line.tone === 'blocked' // FIX21
  const effectIds = useEffectCases(runId, event.seq, effectOn)
  const repeat = useBlockRepeat(runId, event.seq, line.text, line.tone === 'blocked' && !quiet && !effectOn, activity !== true)
  const caseId = summary.caseId
  const [showDetails, setShowDetails] = useState(false)
  const [showWhy, setShowWhy] = useState(false)
  const [once, setOnce] = useState<'idle' | 'confirm' | 'busy' | 'done' | string>('idle')
  const lazy = showDetails || showWhy
  const { view } = useCaseDetails(caseId, lazy)

  const allowOnce = async (): Promise<void> => {
    setOnce('busy')
    try {
      // FIX21: the effect line stands for every request it counts: each is let through once, and the first refusal is what the line says
      let r: { ok: boolean; code?: string } | undefined
      for (const id of effectOn ? effectIds.split(',') : [caseId]) {
        r = await ipc().invoke<{ ok: boolean; code?: string } | undefined>('quarantine.allowOnce', { caseId: id })
        if (!r?.ok) break
      }
      setOnce(r?.ok ? 'done' : qn(ONCE_KEY[r?.code ?? ''] ?? 'once.fail'))
    } catch {
      setOnce(qn('once.fail'))
    }
  }

  // 90 §5/§6: when the engine hands the decision to the person, the card and ONE waiting line say it; no warning line here
  if (line.tone === 'asked') return null
  if (quiet) {
    if (routineN === 0) return null
    return (
      <div className="ap-q" data-tone="quiet" data-testid="q-routine" data-case={caseId}>
        <div className="ap-q__line">
          <span className="ap-q__icon" aria-hidden="true" />
          <span className="ap-q__text">{qn('skipped', { n: routineN })}</span>
        </div>
        <div className="ap-q__actions">
          <TextButton aria-expanded={showDetails} onClick={() => setShowDetails(d => !d)}>{qn('details')}</TextButton>
        </div>
        {showDetails && (view ? <QuarantineDetails view={view} /> : <p className="ap-q__why">{view === undefined ? '…' : qn('noDetails')}</p>)}
      </div>
    )
  }
  if (repeat === 0 || (effectOn && effectIds === '')) return null
  // 98 C.9 b: a block that just happened is ink at 500; once the run is history the line goes quiet (400, --text-2)
  const recent = runState !== undefined && !isTerminal(runState)
  const effectN = effectOn ? effectIds.split(',').length : 0
  return (
    <div className="ap-q" data-tone={effectOn ? 'quiet' : line.tone} data-recent={!effectOn && line.tone === 'blocked' && recent ? '' : undefined} data-testid={effectOn ? 'q-effect' : 'q-line'} data-case={caseId}>
      <div className="ap-q__line">
        <span className="ap-q__icon" aria-hidden={effectOn ? true : undefined}>{effectOn ? null : line.tone === 'ok' ? <ShieldCheck size={16} /> : line.tone === 'blocked' ? <Ban size={16} /> : line.tone === 'stopped' ? <ShieldX size={16} /> : <AlertTriangle size={16} />}</span>
        {effectOn
          ? <span className="ap-q__text">{tr('us.effect.label')}{effectN > 1 && <span className="ap-q__step"> · {effectN}</span>}</span>
          : <span className="ap-q__text">{line.text}{repeat > 1 && <span className="ap-q__step"> · {qn('repeat', { n: repeat })}</span>}</span>}
      </div>
      {line.tone !== 'stopped' && (
        <div className="ap-q__actions">
          {line.tone === 'blocked' && !effectOn && (
            <TextButton aria-expanded={showWhy} onClick={() => setShowWhy(w => !w)}>{qn('why')}</TextButton>
          )}
          <TextButton aria-expanded={showDetails} onClick={() => setShowDetails(d => !d)}>{qn('details')}</TextButton>
          {line.canAllowOnce && once !== 'confirm' && once !== 'busy' && once !== 'done' && (
            <TextButton onClick={() => setOnce('confirm')}>{qn('letThrough')}</TextButton>
          )}
          {once === 'done' && <span role="status">{qn('once.done')}</span>}
          {once !== 'idle' && once !== 'confirm' && once !== 'busy' && once !== 'done' && <span className="ap-q__error" role="alert">{once}</span>}
        </div>
      )}
      {once === 'confirm' && (
        <AskCard role="group" aria-label={qn('once.title')} data-testid="q-once-confirm" title={qn('once.title')} line={`${leavesPhrase(summary.triggers)} ${qn('once.note')}`}
          keys={<>
            <Key onClick={() => setOnce('idle')}>{tr('dialog.cancel')}</Key>
            <Key kind="main" onClick={() => { void allowOnce() }}>{qn('once.go')}</Key>
          </>} />
      )}
      {once === 'busy' && <p className="ap-q__why" role="status">{qn('once.busy')}</p>}
      {showWhy && (
        <p className="ap-q__why" data-testid="q-why">
          {view === undefined ? '…' : view ? view.rules.map(r => qtText(r.tpl, r.text)).join(' ') : qn('noWhy')}
        </p>
      )}
      {showDetails && (view ? <QuarantineDetails view={view} /> : <p className="ap-q__why">{view === undefined ? '…' : qn('noDetails')}</p>)}
    </div>
  )
}
