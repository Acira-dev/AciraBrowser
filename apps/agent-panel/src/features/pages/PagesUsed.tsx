// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 §26.4 (B6): "Pages Acira used", per finished run. The result page (the last one) first; each page with Switch to (still open), Reopen (closed:
// it opens again as the person's own tab) and Keep as tab (open and not kept). "Close Acira's pages" clears every open page Acira opened for this run
// and the person did not keep. A quiet fold under the answer: nothing shows for a run that opened no page.
import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, ChevronRight, Plus, RotateCcw, X } from '@/ui/icons'
import { Icon } from '@browser/features/agent-ui/icons'
import { isTerminal, useRun } from '../../state/runs'
import { stripInvisible } from '../../ui/safeText'
import { closeAciraPages, hostOf, keepAsTab, knownPages, listPages, rememberPages, reopenPage, switchToPage, type PageRow } from './pagesApi'
import { tr } from '../../ui/tr'
import './pages.css'
import { useAiName } from '../model/aiIdentity'

export function PagesUsed({ runId }: { runId: string }) {
  const run = useRun(runId)
  const ai = useAiName()
  const ended = !!run && isTerminal(run.state)
  const [rows, setRows] = useState<PageRow[]>(() => knownPages(runId))
  const [open, setOpen] = useState(false)
  const refresh = useCallback(() => { void listPages([runId]).then(list => { const next = list.slice().reverse(); rememberPages(runId, next); setRows(next) }) }, [runId])
  useEffect(() => {
    if (!ended) return
    refresh()
    const again = () => { if (document.visibilityState !== 'hidden') refresh() }
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again) }
  }, [ended, refresh])
  useEffect(() => { if (open) refresh() }, [open, refresh])
  if (!ended || rows.length === 0) return null
  const act = (fn: () => Promise<unknown>) => { void fn().then(refresh) }
  const closable = rows.some(r => r.open && !r.kept)
  return (
    <div className="ap-pagesused" data-testid="pages-used">
      <button type="button" className="ap-pagesused__toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <Icon name="tab" size={18} className="ap-log__done" />
        <span>{ai ? tr("pn.pages.PagesUsed.tabsAiUsed", { ai }) : tr("pn.pages.PagesUsed.tabsAciraUsed")}</span><span className="ap-pagesused__count">{rows.length}</span>
        <ChevronRight size={16} className="ap-log__chev" />
      </button>
      {open && (
        <ul className="ap-pagesused__list">
          {rows.map((p, i) => {
            const host = hostOf(p.url), title = stripInvisible(p.title || host)
            return (
              <li key={p.tabId} className="ap-pagesused__row" data-state={p.kept ? 'kept' : p.open ? 'open' : 'closed'}>
                <div className="ap-pagesused__text">
                  <span className="ap-pagesused__title" title={title}>{title}</span>
                  <span className="ap-pagesused__meta">{[host, i === 0 ? tr("pn.pages.PagesUsed.lastPage") : '', p.kept ? 'Kept' : p.open ? '' : 'Closed'].filter(Boolean).join(' · ')}</span>
                </div>
                <div className="ap-pagesused__actions">
                  {p.open
                    ? <button type="button" className="at-msg-action" onClick={() => act(() => switchToPage(p.tabId))} aria-label={tr("pn.pages.PagesUsed.switchTo2", { title: title })}><ArrowRight size={12} /> {tr("pn.pages.PagesUsed.switchTo")}</button>
                    : <button type="button" className="at-msg-action" onClick={() => act(() => reopenPage(p.tabId))} aria-label={tr("pn.pages.PagesUsed.reopen2", { title: title })}><RotateCcw size={12} /> {tr("pn.pages.PagesUsed.reopen")}</button>}
                  {p.open && !p.kept && <button type="button" className="at-msg-action" onClick={() => act(() => keepAsTab(p.tabId))} aria-label={tr("pn.pages.PagesUsed.keepAsATab", { title: title })}><Plus size={12} /> {tr("tabmenu.agentKeep")}</button>}
                </div>
              </li>
            )
          })}
          {closable && (
            <li className="ap-pagesused__row ap-pagesused__row--all">
              <button type="button" className="at-msg-action" onClick={() => act(() => closeAciraPages([runId]))}><X size={12} /> {tr("tabmenu.agentClosePages")}</button>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
