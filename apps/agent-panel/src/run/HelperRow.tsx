// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 2 (the team, 15 Dec 2026): ONE helper list. While a task works, each helper is a row of the step list itself: its task (what it does, else "Helper n"), its state and the time it has taken, its own Stop,
// and its steps stand under it at the same icon edge. The separate "Subagents . 2 working" head is gone from the running view (a finished run keeps its Subagents block above the fold, as it was).
// Nothing here opens, expands, scrolls or takes focus by itself: a helper's own transcript opens only when its row is pressed. Keyboard and reader path as before: the row is a button (its words are the label, the
// state and the time), its Stop is a button with the helper's name, and the confirm that Stop asks for takes Esc as its Cancel.
import { useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from '@/ui/icons'
import { openHelper } from '../state/app'
import type { RunView } from '../state/runs'
import { Tip } from '../tips/Tip'
import { dismissTip } from '../tips/tips'
import { tr } from '../ui/tr'
import { buildSubRows, isLiveState, shownRows, SUBAGENT_ROWS_SHOWN, type SubRow } from './subagents'
import { chipWords, helperElapsed, RowNode, StopConfirm, useStopping } from './SubagentsBlock'
import { useTickNow } from './useElapsed'

/** One helper as a row of the step list: its node on the icon edge, its task, its state, its time, and (while it is live) its own small Stop. */
export function HelperRow({ run, row, now, armed, onArm, onCancel, onConfirm }: { run: RunView; row: SubRow; now: number; armed: boolean; onArm: () => void; onCancel: () => void; onConfirm: () => void }) {
  const time = helperElapsed(row, now, run.endedAt)
  const stoppable = isLiveState(row.state)
  const stopBtn = useRef<HTMLButtonElement>(null)
  const cancel = () => { onCancel(); stopBtn.current?.focus({ preventScroll: true }) }
  return (
    <li className="ap-step ap-sub ap-helper" data-state={row.state} data-testid="subagent-row" data-worker={row.workerId}>
      <span className="ap-step__icon" aria-hidden="true"><RowNode row={row} /></span>
      <div className="ap-sub__row">
        <button type="button" className="ap-sub__open" data-sub-open={`${run.runId}:${row.workerId}`} onClick={() => { dismissTip('helpers'); openHelper(run.runId, row.workerId) }}>
          <span className="ap-sub__text">
            <span className="ap-sub__l1">
              <span className="ap-sub__label" data-testid="step-worker" title={row.label}>{row.label}</span>
              <span className="ap-sub__chip" data-testid="sub-chip">{chipWords(row.state)}</span>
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

export interface HelperList {
  /** the helpers shown (the first SUBAGENT_ROWS_SHOWN of the order: needs you, working, waiting, ended; all of them after "Show all") */
  rows: SubRow[]
  /** every helper of the run (a helper hidden by the cap still has its row when its steps are in the opened list) */
  all: SubRow[]
  /** the helper's row (null for a worker this run does not list) */
  head: (workerId: string) => ReactNode
  /** "Show all N" / "Show fewer" as a list item, or null */
  more: ReactNode
  /** the first-use hint about helpers (shown once, dismissed by the first press on a helper) */
  tip: ReactNode
}

/**
 * The helpers of a LIVE run as rows (null for a run without helpers, and for a run that is over: a finished run keeps its Subagents block). Owns the Stop confirm, the "Stopping..." state and the one-second clock
 * of the rows' times; hooks run in every case, the list is built after them.
 */
export function useHelperList(run: RunView, live: boolean): HelperList | null {
  const { stopping, stop } = useStopping(run.runId)
  const [all, setAll] = useState(false)
  const [armed, setArmed] = useState<string | undefined>()
  const now = useTickNow(live)
  const rows = buildSubRows(run, stopping)
  if (!live || rows.length === 0) return null
  const shown = shownRows(rows, all)
  const hidden = rows.length - shown.length
  const armedRow = armed ? rows.find(r => r.workerId === armed) : undefined
  const armedLive = !!armedRow && isLiveState(armedRow.state)
  const head = (workerId: string): ReactNode => {
    const row = rows.find(r => r.workerId === workerId)
    return row ? (
      <HelperRow key={`helper:${workerId}`} run={run} row={row} now={now} armed={armedLive && armed === workerId}
        onArm={() => setArmed(workerId)} onCancel={() => setArmed(undefined)} onConfirm={() => { setArmed(undefined); stop(workerId) }} />
    ) : null
  }
  const more = hidden > 0
    ? <li key="helpers:more" className="ap-sub__more"><button type="button" className="ap-link-btn" aria-expanded={false} onClick={() => setAll(true)}>{tr('pn.run.SubagentsBlock.showAll', { count: rows.length })}</button></li>
    : all && rows.length > SUBAGENT_ROWS_SHOWN
      ? <li key="helpers:more" className="ap-sub__more"><button type="button" className="ap-link-btn" aria-expanded onClick={() => setAll(false)}>{tr('pn.run.SubagentsBlock.showFewer')}</button></li>
      : null
  return { rows: shown, all: rows, head, more, tip: <Tip key="helpers:tip" id="helpers" relevant task={run.runId}>{tr('pn.tips.helpers')}</Tip> }
}
