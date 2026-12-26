// SPDX-License-Identifier: AGPL-3.0-only
// Full screen (the design of 21 Dec 2026): while a task acts on a page, that page stands beside the chat, small, in the accent's edge; the chat moves over to make room. It is the page's own picture (the one the chip in the
// box has, taken when the page changes), not a second live page; a press watches the real one beside the chat. Only where both fit; it comes out of its chip and goes back into it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DUR, EZ, moves, pace, rectOf } from '@browser/features/agent-ui/motion'
import { useColumnState } from '../../chats/ChatsColumn'
import { paneStore } from '../../chats/rowWords'
import { useApp } from '../../state/app'
import { useStore } from '../../state/store'
import { tr } from '../../ui/tr'
import type { WorkPage } from './PageSheet'
import { watchBeside } from './pagesApi'

/** The chat keeps at least this much room; the rail of chats takes its own (chats.css). */
export const BESIDE = { width: 470, chat: 580, rail: 272 } as const
export const fitsBeside = (width: number, rail: boolean): boolean => width - (rail ? BESIDE.rail : 0) - BESIDE.width >= BESIDE.chat

export function PageBeside({ page }: { page: WorkPage | null }) {
  const full = useApp(s => s.surface === 'page' && s.split !== true), width = useStore(paneStore, s => s.width), rail = useColumnState().open
  const now = full && page?.image && fitsBeside(width, rail) ? page : null
  const [kept, setKept] = useState<WorkPage | null>(now), el = useRef<HTMLButtonElement>(null), shown = now ?? kept, on = !!now
  if (now && now !== kept) setKept(now)
  useLayoutEffect(() => {
    if (!on) return undefined
    const root = document.documentElement; root.dataset.pageBeside = 'open'
    return () => { delete root.dataset.pageBeside }
  }, [on])
  const was = useRef(false)
  useEffect(() => {
    const n = el.current; if (!n || on === was.current) return
    was.current = on
    const chip = document.querySelector('.au-pagechip__pic, .au-pagechip'), from = chip?.getClientRects().length ? rectOf(chip) : null, to = rectOf(n)
    const small = from ? `translate(${from.l - to.l}px, ${from.t - to.t}px) scale(${from.w / to.w})` : 'scale(.94)'
    if (!moves()) { if (!on) setKept(null); return }
    const a = n.animate(on ? [{ transform: small, opacity: 0 }, { opacity: 1, offset: .3 }, { transform: 'none', opacity: 1 }] : [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: .6 }, { transform: small, opacity: 0 }], { duration: DUR * pace(), easing: EZ, fill: on ? 'none' : 'forwards' })
    if (!on) a.onfinish = () => setKept(null)
  }, [on])
  if (!shown?.image) return null
  return <button ref={el} type="button" className="ap-beside" data-testid="page-beside" title={tr("pn.pages.LivePageCard.watchBeside")} aria-label={`${tr("pn.pages.LivePageCard.watchBeside")}: ${shown.title}`} disabled={!on} onClick={() => void watchBeside(shown.tabId)}>
    <img src={shown.image} alt="" draggable={false} />
  </button>
}
