// SPDX-License-Identifier: AGPL-3.0-only
// PAR-U3: one helper's own transcript, READ-ONLY. It opens only when the person clicks a helper's row (or the "View" of its question): `viewHelper` in the app state is set by nothing else. It is a
// sheet over the chat, like the replay: the chat stays mounted under it, so the chat's draft, its scroll position and its focus are exactly where they were when Back (or Esc) closes it.
// There is no message box and nothing here can act on the page; a question from the helper is answered in the MAIN chat (this view only points to it).
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ChevronRight, CircleHelp, FileText, Globe, Keyboard, Lock, Pointer, X } from '@/ui/icons'
import { AgentLights } from '@/ui/Lights'
import { renderApproval } from '../approvals/templates'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { tr } from '../ui/tr'
import { useSheetFocus } from '../ui/useSheetFocus'
import { useComeAndGo } from '../ui/useComeAndGo'
import { usePresence } from '../ui/usePresence'
import { LEAVE_MS } from '../ui/topMenu'
import { closeHelper, useApp } from '../state/app'
import { pendingApprovalIds, useRun, type RunView, type WorkerView } from '../state/runs'
import { formatDuration, stepWords } from './format'
import { stepTone, type StepTone } from './labels'
import { StopConfirm, useStopping } from './SubagentsBlock'
import { buildSubRows, helperLabel, helperLatest, helperState, helperTranscript, isLiveState, plainLine, type HelperItem, type SubState } from './subagents'
import { useTickNow } from './useElapsed'
import './subagents.css'

const KIND_ICON: Partial<Record<string, ReactNode>> = {
  navigate: <Globe size={14} />, tabs: <Globe size={14} />, tab_open: <Globe size={14} />, tab_switch: <Globe size={14} />, tab_close: <Globe size={14} />,
  read: <FileText size={14} />, snapshot: <FileText size={14} />, grep: <FileText size={14} />, screenshot: <FileText size={14} />, diff: <FileText size={14} />,
  click: <Pointer size={14} />, hover: <Pointer size={14} />, check: <Pointer size={14} />, uncheck: <Pointer size={14} />, focus: <Pointer size={14} />, drag: <Pointer size={14} />, select: <Pointer size={14} />, scroll: <Pointer size={14} />,
  type: <Keyboard size={14} />, fill: <Keyboard size={14} />, press: <Keyboard size={14} />,
}
const TONE_ICON: Partial<Record<StepTone, ReactNode>> = { blocked: <Lock size={14} />, denied: <X size={14} />, unknown: <CircleHelp size={14} /> }

/** The words of the state at the right end of the header. */
function stateWords(state: SubState, time: string | undefined): string {
  switch (state) {
    case 'working': return tr('pn.run.SubagentView.stateWorking')
    case 'needs': return tr('pn.run.SubagentView.stateNeeds')
    case 'waiting': return tr('pn.run.SubagentView.stateWaiting')
    case 'stopping': return tr('pn.run.SubagentsBlock.stopping')
    case 'done': return time ? tr('pn.run.SubagentView.stateDone', { time }) : tr('pn.run.SubagentsBlock.lineDone')
    case 'stopped': return tr('pn.run.SubagentsBlock.lineStopped')
    case 'failed': return tr('pn.run.SubagentsBlock.lineFailed')
  }
}

function ItemRow({ run, item }: { run: RunView; item: HelperItem }) {
  if (item.kind === 'step') {
    const tone = stepTone(item.step)
    return (
      <li className="ap-step" data-tone={tone} data-kind={item.step.kind} data-testid="subview-step">
        <span className="ap-step__icon" aria-hidden="true">{TONE_ICON[tone] ?? KIND_ICON[item.step.kind ?? ''] ?? <span className="ap-subview__bead" />}</span>
        <span className="ap-step__text">{plainLine(stepWords(item.step), 300)}</span>
      </li>
    )
  }
  if (item.kind === 'say') {
    return (
      <li className="ap-step ap-subview__say" data-testid="subview-say">
        <span className="ap-step__icon" aria-hidden="true"><span className="ap-subview__bead" /></span>
        <span className="ap-step__text">{item.text}</span>
      </li>
    )
  }
  const a = run.approvals[item.approvalId]
  // a question still waiting is not a row of the record: the note under the list points to it. An answered one is a quiet record line.
  if (!a || !a.resolved) return null
  const denied = a.resolved.choice === 'deny' || a.resolved.choice === 'deny_note' || a.resolved.choice === 'expired' || a.resolved.choice === 'cancelled_by_stop'
  return (
    <li className="ap-step ap-step--sub" data-tone={denied ? 'denied' : 'ok'} data-testid="subview-ask">
      <span className="ap-step__icon" aria-hidden="true">{denied ? <X size={14} /> : null}</span>
      <span className="ap-step__text">{plainLine(renderApproval(a.request).title, 200)}</span>
    </li>
  )
}

function SubagentViewInner({ runId, workerId, closing = false }: { runId: string; workerId: string; closing?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const run = useRun(runId)
  const worker: WorkerView | undefined = run?.workers[workerId]
  const parentTitle = useApp(s => s.chats.find(c => c.id === run?.chatId)?.title)
  const { stopping, stop } = useStopping(runId)
  const [armed, setArmed] = useState(false)
  useComeAndGo(root, closing) // review C6: out of the helper's row (or View) that opened it, and back into it
  useSheetFocus(root)
  const state = run && worker ? helperState(run, worker, stopping.has(workerId)) : undefined
  const live = state !== undefined && (isLiveState(state) || state === 'stopping')
  const now = useTickNow(live)
  const items = run && worker ? helperTranscript(run, workerId) : []
  const latest = run && worker && state === 'working' ? helperLatest(run, worker) : undefined
  const asking = !!run && !!worker && pendingApprovalIds(run).some(id => run.approvals[id]?.request.workerId === workerId)
  const row = run && worker ? buildSubRows(run, stopping).find(r => r.workerId === workerId) : undefined
  const time = row && row.startedAt !== undefined ? formatDuration((live ? now : row.endedAt ?? run?.endedAt ?? now) - row.startedAt) : undefined
  // the view follows the newest line unless the person scrolled up themself
  useLayoutEffect(() => {
    const el = body.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [items.length, latest?.text, asking])
  useEffect(() => { if (!live) setArmed(false) }, [live])
  const label = worker ? helperLabel(worker) : ''
  const title = plainLine(parentTitle, 80) || tr('pn.run.SubagentView.thisTask')
  return (
    <div ref={root} className="ap-sheet ap-subview" role="dialog" aria-label={label || tr('pn.run.SubagentsBlock.title')} tabIndex={-1} data-testid="subagent-view" data-state={state} inert={closing || undefined}>
      <header className="ap-sheet__head ap-subview__head">
        <button type="button" className="ap-icon-btn ap-subview__back" onClick={closeHelper} aria-label={tr('app.back')} title={tr('app.back')}><ArrowLeft size={16} /></button>
        <nav className="ap-subview__crumb" aria-label={tr('pn.run.SubagentsBlock.title')}>
          <span className="ap-subview__parent" title={title}>{title}</span>
          <ChevronRight size={12} className="ap-subview__sep" aria-hidden="true" />
          <h2 className="ap-subview__name" title={label}>{label}</h2>
        </nav>
        {state && (
          <span className="ap-subview__state" data-testid="subview-state">
            {state === 'working' && <AgentLights size={14} state={latest?.reading ? 'reading' : 'working'} />}
            <span>{stateWords(state, time)}</span>
          </span>
        )}
      </header>
      <div ref={body} className="ap-sheet__body ap-subview__body" onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48 }}>
        {!run || !worker ? (
          <p className="ap-muted ap-subview__empty" role="status">{tr('pn.run.SubagentView.unavailable')}</p>
        ) : (
          <ErrorBoundary label={tr('pn.run.SubagentsBlock.title')}>
            {items.some(i => i.kind !== 'ask' || run.approvals[i.approvalId]?.resolved) ? (
              <ul className="ap-log__list ap-subview__list" aria-label={tr('bt.steps')}>{items.map(i => <ItemRow key={i.key} run={run} item={i} />)}</ul>
            ) : state === 'waiting' ? (
              <p className="ap-muted ap-subview__empty">{tr('pn.run.SubagentsBlock.waitingItsTurn')}</p>
            ) : (
              <p className="ap-muted ap-subview__empty">{tr('pn.run.SubagentView.nothingYet')}</p>
            )}
            {asking && (
              <p className="ap-subview__needs" role="status" data-testid="subview-needs">
                <span>{tr('pn.run.SubagentView.waitingInChat')}</span>{' '}
                <button type="button" className="ap-link-btn ap-subview__go" onClick={closeHelper}>{tr('pn.run.SubagentView.goToQuestion')}</button>
              </p>
            )}
            {state === 'working' && (
              <p className="ap-subview__live" data-testid="subview-live">
                <AgentLights size={16} state={latest?.reading ? 'reading' : 'working'} />
                <span>{latest?.text ?? tr('pn.run.SubagentsBlock.lineWorking')}</span>
              </p>
            )}
          </ErrorBoundary>
        )}
      </div>
      {armed && live && <StopConfirm name={label} onCancel={() => setArmed(false)} onConfirm={() => { setArmed(false); stop(workerId) }} />}
      <footer className="ap-subview__foot">
        <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={closeHelper}>{tr('app.back')}</button>
        {live && state !== 'stopping' ? (
          <button type="button" className="ap-subview__stop" aria-expanded={armed} aria-label={tr('pn.run.SubagentsBlock.stopHelper', { label })} onClick={() => setArmed(a => !a)}>
            <span className="ap-stop-glyph" aria-hidden="true" /> {tr('app.stop')}
          </button>
        ) : (
          <span className="ap-subview__readonly">{tr('pn.run.SubagentView.readOnly')}</span>
        )}
      </footer>
    </div>
  )
}

/** The helper's transcript as a sheet over the chat. Mount ONE of it next to the other sheets (the replay's): `<SubagentSheet />`. It draws nothing until the person has opened a helper. */
export function SubagentSheet() {
  const view = useApp(s => s.viewHelper)
  const chatId = useApp(s => s.chatId)
  const stale = !!view && view.chatId !== chatId // another chat on screen: the helper's view belongs to the chat it was opened from
  useEffect(() => { if (stale) closeHelper() }, [stale])
  // it stays (on the helper it showed) while it goes back into the row it came out of
  const shown = usePresence(!!view && !stale, LEAVE_MS)
  const last = useRef(view)
  if (view && !stale) last.current = view
  if (!shown.mounted || !last.current) return null
  return <SubagentViewInner key={last.current.runId + last.current.workerId} runId={last.current.runId} workerId={last.current.workerId} closing={shown.closing} />
}
