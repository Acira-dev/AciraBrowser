// SPDX-License-Identifier: AGPL-3.0-only
// 22 Dec 2026 (the drawing the founder approved on 21 Dec): a finished task ends on its result, a picture with what it is and two keys, under the answer. The run returns no order record, so the card is the page the
// task ended on (its "last page", the first of the pages it used): that page's picture, its title and site, "Open the page" and "Keep as tab" ("Reopen" when it was closed). Nothing is drawn for a task that used no page,
// and no picture when the page can no longer be pictured (it was closed). The answer above it stays the answer; this card only says where it ended.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Key } from '@browser/features/agent-ui/Parts'
import { capturePage, hostOf, keepAsTab, knownPages, listPages, rememberPages, reopenPage, switchToPage, type PageRow } from '../features/pages/pagesApi'
import { workPictureOf } from '../features/pages/workPicture'
import { useRun } from '../state/runs'
import { stripInvisible } from '../ui/safeText'
import { tr } from '../ui/tr'
import { resultComes, workPictureAt } from './rise'

/** A task that ended this long ago or less has just ended in front of the person: its result arrives. An older one (a chat opened again) is simply there. */
const JUST_ENDED_MS = 4000
/** How long the card waits for its picture, so that it comes as one thing and never grows a moment later. */
const PICTURE_WAIT_MS = 600

export function ResultCard({ runId }: { runId: string }) {
  const run = useRun(runId)
  const done = run?.state === 'done'
  const [page, setPage] = useState<PageRow | undefined>(() => knownPages(runId)[0])
  // the picture the task already has of this page stands at once; the fresh one takes its place when it is there
  const [picture, setPicture] = useState<string | null>(() => workPictureOf(runId, page?.tabId))
  const [fresh] = useState(() => done && run.endedAt !== undefined && Date.now() - run.endedAt < JUST_ENDED_MS), [from] = useState(() => (fresh ? workPictureAt() : null)), [waited, setWaited] = useState(false)
  useEffect(() => { if (!fresh) return undefined; const t = window.setTimeout(() => setWaited(true), PICTURE_WAIT_MS); return () => window.clearTimeout(t) }, [fresh])
  const card = useRef<HTMLElement>(null), shown = done && !!page && (!fresh || waited || !!picture || !page.open)
  useLayoutEffect(() => (shown && fresh && card.current ? resultComes(card.current, from) : undefined), [shown, fresh, from])
  useEffect(() => {
    if (!done) return
    let live = true
    void listPages([runId]).then(list => { const rows = list.slice().reverse(); rememberPages(runId, rows); if (live) setPage(rows[0]) })
    return () => { live = false }
  }, [done, runId])
  useEffect(() => {
    if (!page?.open) { setPicture(null); return }
    let live = true
    void capturePage(page.tabId).then(img => { if (live) setPicture(was => img ?? was) })
    return () => { live = false }
  }, [page?.tabId, page?.open])
  if (!shown || !page) return null
  const host = hostOf(page.url), title = stripInvisible(page.title || host)
  const refresh = () => void listPages([runId]).then(list => { const rows = list.slice().reverse(); rememberPages(runId, rows); setPage(rows[0]) })
  return (
    <section ref={card} className="ap-result" data-arrives={fresh || undefined} data-testid="result-card" aria-label={title}>
      {picture && <img className="ap-result__pic" src={picture} alt="" draggable={false} />}
      <p className="ap-result__head"><b dir="auto" title={title}>{title}</b><span>{host}</span></p>
      <div className="au-keys">
        {page.open
          ? <Key onClick={() => void switchToPage(page.tabId).then(refresh)}>{tr('pn.au.openPage')}</Key>
          : <Key onClick={() => void reopenPage(page.tabId).then(refresh)}>{tr('pn.pages.PagesUsed.reopen')}</Key>}
        {page.open && !page.kept && <Key onClick={() => void keepAsTab(page.tabId).then(refresh)}>{tr('tabmenu.agentKeep')}</Key>}
      </div>
    </section>
  )
}
