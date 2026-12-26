// SPDX-License-Identifier: AGPL-3.0-only
// F30 Activity: every step of a run in order, including blocked, denied and auto-decided ones, with the account badge,
// delivery state and rule ids. Filter by type, expand "Why", export the redacted JSON, and open the replay from the same
// place. Read-only: nothing here can re-run anything.
import { ArrowLeft, ArrowUpRight, ChevronRight, Download, FileText, FileCheck2, Play } from '@/ui/icons'
import { seeInActivity } from '../features/activity/seeIn'
import { Fragment, useRef, useState } from 'react'
import { getRegistry } from '../app/registry'
import { closeActivity, openActivity, openReplay, useApp } from '../state/app'
import { useChatRunIds, useRun, type RunView } from '../state/runs'
import { useStore } from '../state/store'
import { runsStore } from '../state/runs'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { PrincipalChip } from '../ui/PrincipalChip'
import { ProfileBadge } from '../ui/ProfileBadge'
import { useSheetFocus } from '../ui/useSheetFocus'
import { useComeAndGo } from '../ui/useComeAndGo'
import { useTail } from '../ui/useTail'
import { applyFilter, buildActivity, filterCounts, FILTER_LABEL, FILTER_ORDER, type ActivityFilter, type ActivityRow } from './activity'
import { statusWord } from '../chats/rowWords'
import { endedAs } from './endState'
import { stepCountOf } from './stepCount'
import { copyAudit, saveAudit, saveEvidence } from './audit'
import { formatDuration, receiptLine } from './format'
import { principalOfRun } from './principal'
import { BatchHeading, isGroupedBatch } from './batch'
import { MenuSelect } from '../ui/MenuSelect'


import { tr, trRich, currentLocale } from '../ui/tr'
const DELIVERY_CHIP = { done: tr("pn.run.ActivitySheet.wentThrough"), not_sent: tr("pn.run.ActivitySheet.notSent"), unknown: tr("pn.run.activity.notConfirmed") } as const

function RowView({ row, runId, chatId, runState }: { row: ActivityRow; runId: string; chatId: string; runState: RunView['state'] }) {
  const [open, setOpen] = useState(false)
  const Custom = row.event ? getRegistry().eventRenderers[row.event.type] : undefined
  return (
    <li className="ap-act" data-tone={row.tone} data-kind={row.kind} data-row-key={row.key} data-batch={isGroupedBatch(row.batch) ? row.batch.id : undefined}>
      <span className="ap-act__time" title={tr("pn.run.ActivitySheet.timeSinceTheRunBegan")}>{formatDuration(row.offsetMs)}</span>
      <div className="ap-act__main">
        {Custom && row.event ? (
          <ErrorBoundary label={tr("pn.run.ActivitySheet.thisEntry")}><Custom event={row.event} chatId={chatId} runId={runId} runState={runState} activity /></ErrorBoundary>
        ) : (
          <>
            <p className="ap-act__title">{row.title}</p>
            <p className="ap-act__meta">
              {row.profile && <ProfileBadge profile={row.profile} />}
              {row.delivery && <span className="ap-chiplet" data-delivery={row.delivery}>{DELIVERY_CHIP[row.delivery]}</span>}
            </p>
          </>
        )}
        {row.why.length > 0 && (
          <>
            <button type="button" className="ap-link-btn ap-act__why" aria-expanded={open} onClick={() => setOpen(o => !o)}><ChevronRight size={11} className="ap-act__chev" /> {tr("qn.why")}</button>
            {open && <ul className="ap-act__details">{row.why.map((w, i) => <li key={i}>{w}</li>)}</ul>}
          </>
        )}
      </div>
    </li>
  )
}

/** `runId`: the run it shows (its gate keeps passing it while the sheet goes back into its key); `closing`: it is leaving (review C3). */
export function ActivitySheet({ runId: held, closing = false }: { runId?: string; closing?: boolean } = {}) {
  const live = useApp(s => s.activityRunId)
  const runId = held ?? live
  const run = useRun(runId)
  const sibling = useChatRunIds(run?.chatId ?? '')
  const runs = useStore(runsStore, s => s.runs)
  const [filter, setFilter] = useState<ActivityFilter | 'all'>('all')
  const root = useRef<HTMLDivElement>(null)
  useComeAndGo(root, closing) // out of the key that opened it (a chat row's Activity, a task's line), and back into it
  useSheetFocus(root)
  const rows = run ? buildActivity(run) : []
  const shown = applyFilter(rows, filter)
  const tail = useTail(shown)
  const counts = filterCounts(rows)
  const reg = getRegistry()
  if (!run || !runId) return null
  const line = run.receipt ? receiptLine(run.receipt, run.state, undefined, stepCountOf(run)) : undefined
  // RULED 25 Dec 2026 (review round, finding 7): a task that needs the person, reached a limit or could not be checked says that first, in the word of its chat row; its receipt line follows without its own "Stopped after"
  const how = statusWord(undefined, endedAs(run))

  return (
    <div ref={root} className="ap-sheet ap-activity" role="dialog" aria-label={tr("aciraSettings.activity")} tabIndex={-1} inert={closing || undefined}>
      <header className="ap-sheet__head">
        <button type="button" className="ap-hbtn" onClick={closeActivity} aria-label={tr("app.back")}><ArrowLeft size={14} /> {tr("app.back")}</button>
        <h2>{tr("aciraSettings.activity")}</h2>
        <PrincipalChip principal={principalOfRun(run)} />
      </header>
      <div className="ap-sheet__body">
        <p className="ap-muted ap-act__summary" data-testid="activity-summary">
          {how ? [how, ...(line ? [formatDuration(run.receipt!.durationMs), ...line.parts.slice(1)] : [])].join(' · ') : line ? line.parts.join(' · ') : `${run.state === 'done' ? tr("setup.done") : run.state === 'stopped' ? tr("agent.chats.stopped") : run.state === 'error' ? tr("agent.chats.didntFinish") : run.state === 'interrupted' ? tr("agent.chats.interrupted") : run.state}`} · {rows.length} entries
        </p>
        {sibling.length > 1 && (
          <div className="ap-field">
            <span>{tr("routinespage.run")}</span>
            <MenuSelect className="ap-conn__pick" label={tr("routinespage.run")} value={runId} options={sibling.map((id, i) => ({ value: id, label: tr("pn.run.ActivitySheet.runOf", { value: i + 1, count: sibling.length, digit: new Date(runs[id]?.startedAt ?? 0).toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' }), state: runs[id]?.state }) }))} onChange={v => openActivity(v)} />
          </div>
        )}
        <div className="ap-row">
          {reg.ReplayView && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => openReplay(runId)}><Play size={12} /> {tr("agent.chats.replay")}</button>}
          {/* R101 UI-5: this task in Settings > Acira > Activity (every action and decision across tasks, filtered to this one) */}
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void seeInActivity(run.chatId)} title={tr("pn.run.ActivitySheet.openActivityInSettingsFiltered")}><ArrowUpRight size={12} /> {tr("pn.replay.ReplayView.seeInActivity")}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void copyAudit(runId)} title={tr("pn.run.ActivitySheet.redactedNoPasswordsCardNumbers")}><FileText size={12} /> {tr("pn.run.ActivitySheet.copyJson")}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void saveAudit(runId)}><Download size={12} /> {tr("pn.run.ActivitySheet.saveFile")}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void saveEvidence(runId)} title={tr("pn.run.ActivitySheet.onePageWithTheTranscript")}><FileCheck2 size={12} /> {tr("pn.run.ActivitySheet.saveEvidenceHtml")}</button>
        </div>
        <div className="ap-filters" role="group" aria-label={tr("pn.run.ActivitySheet.filterActivity")}>
          <button type="button" className="ap-chip" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>{trRich("pn.run.ActivitySheet.all", { count: rows.length })}</button>
          {FILTER_ORDER.filter(f => counts[f] > 0).map(f => (
            <button key={f} type="button" className="ap-chip" aria-pressed={filter === f} data-filter={f} onClick={() => setFilter(f)}>{FILTER_LABEL[f]} {counts[f]}</button>
          ))}
        </div>
        {rows.length === 0 ? (
          <p className="ap-muted">{tr("pn.run.ActivitySheet.nothingHasHappenedInThis")}</p>
        ) : shown.length === 0 ? (
          <p className="ap-muted">{trRich("pn.run.ActivitySheet.nothingInThisRunMatches", { ActivityFilter: FILTER_LABEL[filter as ActivityFilter] })}</p>
        ) : (
          <>
            {tail.hidden > 0 && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={tail.showEarlier}>{trRich("pn.run.ActivitySheet.showEarlierOf", { count: Math.min(100, tail.hidden), hidden: tail.hidden })}</button>}
            <ol className="ap-act__list" aria-label={tr("pn.run.ActivitySheet.activityLog")}>
              {tail.visible.map((row, i) => {
                const prev = tail.visible[i - 1]
                // One heading above the first row of each batch (the rows stay in order and keep their own Why).
                const head = isGroupedBatch(row.batch) && prev?.batch?.id !== row.batch.id
                const seen = head ? rows.filter(r => r.batch?.id === row.batch!.id).length : 0
                return (
                  <Fragment key={row.key}>
                    {head && <li className="ap-act__batch" data-batch-id={row.batch!.id}><BatchHeading batch={row.batch!} seen={seen} /></li>}
                    <RowView row={row} runId={runId} chatId={run.chatId} runState={run.state} />
                  </Fragment>
                )
              })}
            </ol>
          </>
        )}
        <p className="ap-muted">{tr("pn.run.ActivitySheet.readOnlyWatchingOrReading")}</p>
      </div>
    </div>
  )
}
