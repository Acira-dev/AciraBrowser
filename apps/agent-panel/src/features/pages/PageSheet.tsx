// SPDX-License-Identifier: AGPL-3.0-only
// The page a task works on (the design of 21 Dec 2026): a chip in the box while the task acts on a page, with that page's small picture and its site. It opens "This page" in the box: watch it beside the chat, bring it to the
// front, take over, keep it as a tab, the rules, the helpers, and everything it did. (It was a card in the thread that took a new picture every 1.5 s; the picture is now taken when the page changes, twice at most.)
// Masked like every capture in main: secret fields are blurred, a vault fill is withheld.
import { useEffect, useMemo, useState } from 'react'
import { Globe } from '@/ui/icons'
import { Icon } from '@browser/features/agent-ui/icons'
import { Head, Item, Switch } from '@browser/features/agent-ui/Parts'
import { openRulesSheet, useApp } from '../../state/app'
import { isTerminal, useRun, type RunView } from '../../state/runs'
import { actedOnPage } from '../../run/acted'
import { openWorkLog } from '../../run/openWorkLog'
import { stripInvisible } from '../../ui/safeText'
import { setWorkPicture } from './workPicture'
import { actedOnTab, capturePage, chatOnly, hostOf, keepAsTab, prefetchPages, switchToPage, takeOver, watchBeside } from './pagesApi'
import { tr } from '../../ui/tr'
import './pages.css'

export interface WorkPage { tabId: string; host: string; title: string; image: string | null; inert: boolean }
/** The picture is taken once the page is there and once more a moment later (pictures on a page come late). */
const LATER_MS = 1600

/** The page the live run acts on; none for a plain question (nothing to watch, nothing to take over) and none once the run is over. */
export function useWorkPage(runId: string | undefined): WorkPage | null {
  const run = useRun(runId), tabs = useApp(s => s.tabs)
  const web = useMemo(() => new Set(tabs.filter(t => /^https?:\/\//i.test(t.url)).map(t => t.tabId)), [tabs])
  const tabId = actedOnTab(run, web), tab = tabs.find(t => t.tabId === tabId), live = !!run && !isTerminal(run.state) && actedOnPage(run)
  const url = live ? tab?.url : undefined, inert = /\/acira-agent-inert(?:[/?#]|$)/.test(url ?? '')
  const [image, setImage] = useState<{ tabId: string; data: string } | null>(null)
  useEffect(() => {
    if (!tabId || !url || inert) return undefined
    let gone = false
    const look = () => void capturePage(tabId).then(data => { if (!gone && data) { setImage({ tabId, data }); if (runId) setWorkPicture(runId, data, tabId) } })
    look()
    const again = setTimeout(look, LATER_MS)
    return () => { gone = true; clearTimeout(again) }
  }, [tabId, url, inert])
  // DSNB13c (REAL51): the pages this task used are listed while it works, so the row under its end is drawn in the frame the task ends in
  useEffect(() => { if (live && tabId && runId) prefetchPages(runId) }, [live, tabId, runId])
  if (!live || !tabId || !tab) return null
  const host = hostOf(tab.url)
  // 14.11 (review): a page that is still loading has no title yet (the browser names it by its address): what is happening is said in words, not the address. The task's own tab that has not been sent anywhere yet is Acira's inert page
  const bare = (u: string): string => u.replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '').toLowerCase()
  const opening = !tab.title || bare(tab.title) === bare(tab.url)
  const title = inert ? tr("pn.pages.LivePageCard.openingPage") : opening && host ? tr("pn.pages.LivePageCard.opening", { site: host }) : stripInvisible(tab.title || host || 'Page')
  return { tabId, host: inert ? '' : host, title, image: image?.tabId === tabId ? image.data : null, inert }
}

export function PageButton({ page, open, onToggle }: { page: WorkPage; open: boolean; onToggle: (open?: boolean) => void }) {
  return <button type="button" className="au-chip au-pagechip" data-testid="page-chip" aria-haspopup="menu" aria-expanded={open} title={page.title} aria-label={tr("pn.pages.LivePageCard.thePageAciraIsWorking", { title: page.title })} onClick={() => onToggle()}>
    {/* 22 Dec 2026 (the drawing): the page's own small picture at the chips' 16 px; the browser's globe only while there is none */}
    <span className="au-chip__icon">{page.image ? <img className="au-chip__pic" src={page.image} alt="" draggable={false} /> : <Globe size={16} />}</span>
    <span className="au-chip__words">{page.host || page.title}</span><Icon name="down" size={16} />
  </button>
}

export function PageSheet({ run, page, rules, onBack }: { run: RunView; page: WorkPage; /** how many rules are in force */ rules?: number; onBack: () => void }) {
  const split = useApp(s => s.split === true)
  const [kept, setKept] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const act = async (fn: () => Promise<unknown>) => { if (busy) return; setBusy(true); try { await fn() } finally { setBusy(false) } }
  const helpers = Object.keys(run.workers ?? {}).length, done = kept === page.tabId
  return <div className="au-ai__view" data-escape-back="" onKeyDown={e => { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); onBack() }}>
    <Head title={tr('pn.au.page')} note={page.host || undefined} back={tr('mm.back')} onBack={onBack} />
    <div className="au-sheet" role="group" aria-label={page.title}>
      <Item icon="side" role="switch" aria-checked={split} disabled={busy} trail={<Switch on={split} />} onClick={() => void act(() => (split ? chatOnly() : watchBeside(page.tabId)))}>{tr("pn.pages.LivePageCard.watchBeside")}</Item>
      <Item icon="frame" disabled={busy} title={tr("pn.run.StatusLine.watchOpensTheAgentS")} onClick={() => void act(() => switchToPage(page.tabId))}>{tr('pn.pages.clarity.goToPage')}</Item>
      <Item icon="hand" disabled={busy} title={tr("agent.tip.takeOver")} onClick={() => void act(async () => { await takeOver(run.runId, page.tabId); onBack() })}>{tr("agent.presence.takeOver")}</Item>
      <Item icon="tab" disabled={busy || done} onClick={() => void act(async () => { const r = await keepAsTab(page.tabId); if (r && r.ok) setKept(page.tabId) })}>{done ? tr("pn.pages.LivePageCard.keptAsATab") : tr("tabmenu.agentKeep")}</Item>
      <Item icon="shield" more value={rules ? tr("pn.keys.rulesOn", { count: rules }) : undefined} onClick={() => { onBack(); openRulesSheet(run.chatId) }}>{tr('pn.au.may')}</Item>
      {helpers > 0 && <Item icon="people" value={String(helpers)} onClick={() => { onBack(); openWorkLog(run.runId) }}>{tr("pn.run.SubagentsBlock.title")}</Item>}
      <Item icon="eye" onClick={() => { onBack(); openWorkLog(run.runId) }}>{tr('pn.au.did')}</Item>
    </div>
  </div>
}

/** Take over, one press away in the row while the task acts on a page. */
export const useCanTakeOver = (runId: string | undefined): boolean => { const run = useRun(runId); return !!run && (run.state === 'running' || run.state === 'quarantined') && actedOnPage(run) }
