// SPDX-License-Identifier: AGPL-3.0-only
// PAR-U3: the Subagents block. When the lead splits a task among parallel helpers the chat stays ONE chat: under the progress checklist this block says how many helpers work
// ("Subagents · 2 working · 1 done", plus "· 1 needs you" when one waits for the person) with one row per helper: its short label, its site, its state, the live last line (or its result's
// first line), the time it has taken, and the bare dot matrix, moving ONLY while that helper really works. Nothing here opens, expands, scrolls or takes focus by itself: a helper's own
// transcript (run/SubagentView.tsx) opens only when the person clicks its row. When the run has no helper the block is not drawn at all.
// Stop: each live row has its own small Stop with a confirm (a helper waiting for its turn too); the composer's Stop still stops the lead and every helper.
// The interaction model follows OpenClaw's Subagents panel and opencode's subagent view (both MIT); the code and the look (the browser's tokens, the agent's own rows) are this product's.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, X } from '@/ui/icons'
import { AgentLights } from '@/ui/Lights'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { tr } from '../ui/tr'
import { openHelper } from '../state/app'
import type { RunView } from '../state/runs'
import { useDwell } from './dwell'
import { formatDuration, SEP } from './format'
import { stopHelper } from './HelpersStrip'
import { buildSubRows, isLiveState, shownRows, SUBAGENT_ROWS_SHOWN, subCounts, type SubRow, type SubState } from './subagents'
import { Tip } from '../tips/Tip'
import { dismissTip } from '../tips/tips'
import { useTickNow } from './useElapsed'
import './subagents.css'

/** A row's last line changes at most this often (DSN2 4.1: a text that changes every 200 ms cannot be read). */
export const SUBAGENT_DWELL_MS = 900
/** If the end of a helper the person stopped has not arrived by now, its row goes back to what it really is (the stop did not reach it). */
const STOPPING_FAILSAFE_MS = 8000

/** The person's own fold choice for a run's block (it holds while the chat is on screen, also across the chat's own re-drawing). */
const folds = new Map<string, boolean>()
export function resetSubagentFoldsForTests(): void { folds.clear() }

/** The helpers the person pressed Stop on and whose end has not arrived yet ("Stopping…"). */
export function useStopping(runId: string): { stopping: ReadonlySet<string>; stop: (workerId: string) => void } {
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => () => { for (const t of timers.current) clearTimeout(t) }, [])
  const stop = useCallback((workerId: string) => {
    setStopping(s => new Set(s).add(workerId))
    void stopHelper(runId, workerId)
    const id = setTimeout(() => { timers.current.delete(id); setStopping(s => { const n = new Set(s); n.delete(workerId); return n }) }, STOPPING_FAILSAFE_MS)
    timers.current.add(id)
  }, [runId])
  return { stopping, stop }
}

/** "Stop this helper?" The small confirm of a row's Stop (OpenClaw: "This ends its current work. Messages already recorded will remain available."). Esc is its Cancel, never the task's Stop. */
export function StopConfirm({ name, onConfirm, onCancel }: { name: string; onConfirm: () => void; onCancel: () => void }) {
  const yes = useRef<HTMLButtonElement>(null)
  useEffect(() => { yes.current?.focus({ preventScroll: true }) }, [])
  return (
    <div className="ap-sub__confirm" role="group" aria-label={tr('pn.run.SubagentsBlock.stopConfirmTitle', { label: name })} data-testid="sub-confirm"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() } }}>
      <p className="ap-sub__confirm-title">{tr('pn.run.SubagentsBlock.stopConfirmTitle', { label: name })}</p>
      <p className="ap-sub__confirm-body">{tr('pn.run.SubagentsBlock.stopConfirmBody')}</p>
      <div className="ap-sub__confirm-actions">
        <button ref={yes} type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={onConfirm}>{tr('app.stop')}</button>
        <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={onCancel}>{tr('pn.run.SubagentsBlock.stopConfirmNo')}</button>
      </div>
    </div>
  )
}

/** The small mark on a row's node: the dot matrix moves ONLY while the helper works (and scans while its latest step reads); a helper that waits, needs the person or is stopping shows it at rest;
 *  an ended one shows what happened (a check, the stop square, a cross). */
export function RowNode({ row }: { row: Pick<SubRow, 'state' | 'reading'> }) {
  switch (row.state) {
    case 'working': return <AgentLights size={14} state={row.reading ? 'reading' : 'working'} />
    case 'needs': case 'waiting': case 'stopping': return <AgentLights size={14} state="rest" />
    case 'done': return <Check size={14} className="a-tick" />
    case 'failed': return <X size={14} />
    default: return <span className="ap-stop-glyph" aria-hidden="true" />
  }
}

/** The words after the site on a row's second line. */
function stateLine(row: SubRow): string {
  switch (row.state) {
    case 'needs': return tr('pn.run.SubagentsBlock.needsYourOk')
    case 'working': return row.line ?? tr('pn.run.SubagentsBlock.lineWorking')
    case 'waiting': return tr('pn.run.SubagentsBlock.waitingItsTurn')
    case 'stopping': return tr('pn.run.SubagentsBlock.stopping')
    case 'done': return row.line ?? tr('pn.run.SubagentsBlock.lineDone')
    case 'stopped': return tr('pn.run.SubagentsBlock.lineStopped')
    case 'failed': return tr('pn.run.SubagentsBlock.lineFailed')
  }
}

/** DSNB5 1: the status chip's words (the header counts and the row's own line keep theirs). */
export function chipWords(state: SubState): string {
  switch (state) {
    case 'needs': return tr('pn.run.SubagentsBlock.chipNeeds')
    case 'working': return tr('pn.run.SubagentsBlock.lineWorking')
    case 'waiting': return tr('pn.run.SubagentsBlock.chipWaiting')
    case 'stopping': return tr('pn.run.SubagentsBlock.stopping')
    case 'done': return tr('pn.run.SubagentsBlock.lineDone')
    case 'stopped': return tr('pn.run.SubagentsBlock.lineStopped')
    case 'failed': return tr('pn.run.SubagentsBlock.lineFailed')
  }
}

/** Time a helper has taken, m:ss: counting while it works, fixed once it ended; none while it only waits for its turn. */
export function helperElapsed(row: Pick<SubRow, 'state' | 'startedAt' | 'endedAt'>, now: number, runEnd?: number): string | undefined {
  if (row.startedAt === undefined || row.state === 'waiting') return undefined
  const live = isLiveState(row.state) || row.state === 'stopping'
  return formatDuration((live ? now : row.endedAt ?? runEnd ?? now) - row.startedAt)
}

function Row({ run, row, now, armed, onArm, onCancel, onConfirm }: { run: RunView; row: SubRow; now: number; armed: boolean; onArm: () => void; onCancel: () => void; onConfirm: () => void }) {
  const line = useDwell(stateLine(row), row.state === 'working' ? SUBAGENT_DWELL_MS : 0)
  const time = helperElapsed(row, now, run.endedAt)
  const stoppable = isLiveState(row.state)
  const stopBtn = useRef<HTMLButtonElement>(null)
  const cancel = () => { onCancel(); stopBtn.current?.focus({ preventScroll: true }) }
  return (
    <li className="ap-step ap-sub" data-state={row.state} data-testid="subagent-row" data-worker={row.workerId}>
      <span className="ap-step__icon" aria-hidden="true"><RowNode row={row} /></span>
      <div className="ap-sub__row">
        <button type="button" className="ap-sub__open" data-sub-open={`${run.runId}:${row.workerId}`} onClick={() => openHelper(run.runId, row.workerId)}>
          <span className="ap-sub__text">
            <span className="ap-sub__l1">
              <span className="ap-sub__label" title={row.label}>{row.label}</span>
              <span className="ap-sub__chip" data-testid="sub-chip">{chipWords(row.state)}</span>
              {/* the slot is always there (empty before its first step) so the chips of all rows stand in one column; nothing is invented for a helper without steps */}
              <span className="ap-sub__steps" data-testid="sub-steps">{row.steps > 0 ? tr('pn.run.SubagentsBlock.stepCount', { count: row.steps }) : ''}</span>
            </span>
            <span className="ap-sub__l2">
              {row.site && <><span className="ap-sub__site">{row.site}</span><span className="ap-sub__sep" aria-hidden="true">{SEP}</span></>}
              <span className="ap-sub__line">{line}</span>
              {time && <time className="ap-sub__time">{time}</time>}
            </span>
          </span>
          <ChevronRight size={12} className="ap-sub__go" aria-hidden="true" />
        </button>
        {stoppable && (
          <button ref={stopBtn} type="button" className="ap-link-btn ap-helpers__stop ap-sub__stop" aria-label={tr('pn.run.SubagentsBlock.stopHelper', { label: row.label })} title={tr('pn.run.SubagentsBlock.stopHelper', { label: row.label })} aria-expanded={armed} onClick={armed ? cancel : onArm}>
            <span className="ap-stop-glyph" aria-hidden="true" />
          </button>
        )}
      </div>
      {armed && stoppable && <StopConfirm name={row.label} onConfirm={onConfirm} onCancel={cancel} />}
    </li>
  )
}

/** The words of the header's counts, in the order that matters to the person: needs you, working, waiting, done, stopped, failed. Zero counts are not shown. */
function headerCounts(c: ReturnType<typeof subCounts>): Array<{ kind: SubState | 'all'; text: string; strong: boolean }> {
  const out: Array<{ kind: SubState; text: string; strong: boolean }> = []
  if (c.needs) out.push({ kind: 'needs', text: tr('pn.run.SubagentsBlock.countNeeds', { count: c.needs }), strong: true })
  if (c.working) out.push({ kind: 'working', text: tr('pn.run.SubagentsBlock.countWorking', { count: c.working }), strong: true })
  if (c.waiting) out.push({ kind: 'waiting', text: tr('pn.run.SubagentsBlock.countWaiting', { count: c.waiting }), strong: false })
  if (c.done) out.push({ kind: 'done', text: tr('pn.run.SubagentsBlock.countDone', { count: c.done }), strong: false })
  if (c.stopped) out.push({ kind: 'stopped', text: tr('pn.run.SubagentsBlock.countStopped', { count: c.stopped }), strong: false })
  if (c.failed) out.push({ kind: 'failed', text: tr('pn.run.SubagentsBlock.countFailed', { count: c.failed }), strong: false })
  return out
}

function SubagentsInner({ run }: { run: RunView }) {
  const { stopping, stop } = useStopping(run.runId)
  const rows = buildSubRows(run, stopping)
  const counts = subCounts(rows)
  const live = rows.some(r => isLiveState(r.state) || r.state === 'stopping')
  const [, redraw] = useState(0)
  const [all, setAll] = useState(false)
  const [armed, setArmed] = useState<string | undefined>()
  const now = useTickNow(live)
  // Open while a helper is live, folded to the header line when all ended, unless the person chose: their click holds.
  const open = folds.get(run.runId) ?? live
  const shown = shownRows(rows, all)
  const hidden = rows.length - shown.length
  // a row that is gone from the live ones (it ended) has no confirm to keep open
  const armedRow = armed ? rows.find(r => r.workerId === armed) : undefined
  const armedLive = !!armedRow && isLiveState(armedRow.state)
  return (
    <div className="ap-log ap-subs" data-open={open || undefined} data-live={live || undefined} data-testid="subagents">
      <Tip id="helpers" relevant={rows.length > 0} task={run.runId}>{tr('pn.tips.helpers')}</Tip>
      <button type="button" className="ap-log__toggle ap-subs__head" aria-expanded={open} onClick={() => { dismissTip('helpers'); folds.set(run.runId, !open); redraw(n => n + 1) }}>
        <ChevronRight size={12} className="ap-log__chev" />
        <span className="ap-subs__summary">
          <span className="ap-subs__title">{tr('pn.run.SubagentsBlock.title')}</span>
          {headerCounts(counts).map(c => (
            <span key={c.kind} className="ap-subs__count" data-kind={c.kind} data-strong={c.strong || undefined}><span className="ap-subs__sep" aria-hidden="true">{SEP}</span>{c.text}</span>
          ))}
        </span>
        {counts.working > 0 && <span className="ap-subs__mark" aria-hidden="true"><AgentLights size={13} state="working" /></span>}
      </button>
      {open && (
        <ul className="ap-log__list ap-subs__list" aria-label={tr('pn.run.SubagentsBlock.title')}>
          {shown.map(r => (
            <Row key={r.workerId} run={run} row={r} now={now} armed={armedLive && armed === r.workerId}
              onArm={() => setArmed(r.workerId)} onCancel={() => setArmed(undefined)} onConfirm={() => { setArmed(undefined); stop(r.workerId) }} />
          ))}
          {hidden > 0 && <li className="ap-sub__more"><button type="button" className="ap-link-btn" aria-expanded={false} onClick={() => setAll(true)}>{tr('pn.run.SubagentsBlock.showAll', { count: rows.length })}</button></li>}
          {all && rows.length > SUBAGENT_ROWS_SHOWN && <li className="ap-sub__more"><button type="button" className="ap-link-btn" aria-expanded onClick={() => setAll(false)}>{tr('pn.run.SubagentsBlock.showFewer')}</button></li>}
        </ul>
      )}
    </div>
  )
}

/**
 * The Subagents block. Mount it with ONE line under the progress checklist:  <SubagentsBlock run={run} />
 * It draws nothing for a run without helpers, and nothing in it opens or moves by itself.
 */
export function SubagentsBlock({ run }: { run: RunView }) {
  if (Object.keys(run.workers).length === 0) return null
  return <ErrorBoundary label={tr('pn.run.SubagentsBlock.title')}><SubagentsInner run={run} /></ErrorBoundary>
}
