// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS claw-app/components/cockpit/NeedsYouBanner.tsx @ a7e536e (Copyright 2025 BrowserOS,
// AGPL-3.0-or-later). Modified for Acira: when ANOTHER chat waits on the person, one quiet row per chat at the top of the column
// (98 D34): no fill, no slab. The heartbeat lights (the accent, one of its five uses), the chat's title in ink, "needs your OK" in
// text-2, a chevron; THE divider under the group.
// Audit 99 CHTP-1: the row always opens the chat it names (the title is the chat's cleaned name, "Another task" only until the list knows it, which it learns the moment
// the run starts) and brings the card that waits into view. NTF-1: a chat that ended while another one is on screen leaves a row of the same shape, `"X" is done`, which
// goes by itself (notices.ts) and when its chat is opened.
import { Check, ChevronRight } from '@/ui/icons'
import { AgentLights } from '../ui/Lights'
import { openChat, useApp } from '../state/app'
import { isWaitingOnUser, runsStore } from '../state/runs'
import { useStore, useStoreShallow } from '../state/store'
import { shownTitle } from './ChatsPopover'
import { dismissNotice, noticesStore } from './notices'

import { tr } from '../ui/tr'
import { Item } from '../../../../src/features/agent-ui/Parts'
import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { applyBannerSprings, bannerDelay, BANNER_STAGGER_MS } from '../ui/motion/d-row' // MOTION-D2 row 20
import { motionScale } from '../ui/usePresence'
import { useSteppedBack } from '../ui/stepBack'
import '../ui/motion/d-row.css'
/** The card a waiting chat shows (approval, rules, account request): brought into view once the chat is on screen. */
const WAITING_CARD = '.ap-approval, .au-plan, .ap-permcard, [role="alertdialog"]'
export function openChatAtCard(chatId: string): void {
  openChat(chatId)
  const reveal = (tries: number) => {
    if (typeof document === 'undefined') return // a timer that fires after its window is gone (a test torn down, a closed view): nothing to reveal
    const card = document.querySelector<HTMLElement>(WAITING_CARD)
    if (card) card.scrollIntoView({ block: 'nearest', behavior: 'auto' })
    else if (tries > 0) window.setTimeout(() => reveal(tries - 1), 80)
  }
  window.setTimeout(() => reveal(6), 0)
}

export function NeedsYouBanner() {
  const current = useApp(s => s.chatId)
  const chats = useApp(s => s.chats)
  const waiting = useStoreShallow(runsStore, s => s.order.map(id => s.runs[id]!).filter(r => r.chatId !== current && isWaitingOnUser(r)).map(r => r.chatId))
  const notices = useStore(noticesStore, s => s.list), steppedBack = useSteppedBack()
  const unique = [...new Set(waiting)]
  const ended = notices.filter(n => n.chatId !== current && !unique.includes(n.chatId))
  // MOTION-D2 row 20: the rows present when the banner appears open one after the other; a row that arrives later opens at once (no delay for a single new row)
  const shown = unique.length + ended.length > 0
  const first = useRef<Set<string> | undefined>(undefined)
  if (!shown) first.current = undefined
  else if (first.current === undefined) first.current = new Set([...unique, ...ended.map(n => n.id)])
  useLayoutEffect(() => { if (shown) applyBannerSprings(motionScale()) }, [shown])
  const delayOf = (id: string, index: number): CSSProperties => ({ ['--d-i' as string]: first.current?.has(id) ? bannerDelay(index) / BANNER_STAGGER_MS : 0 })
  if (!shown) return null
  const titleOf = (id: string): string => { const t = chats.find(c => c.id === id)?.title; const name = t ? shownTitle(t) : ''; return name && name !== 'New chat' ? name : tr("pn.activity.ActivityFilters.anotherTask") } // i18n-ignore: compared with the stored default title
  return (
    <div className="au ac ap-needs" inert={steppedBack} role="status" data-needs-you-banner data-enter>
      {unique.map((id, ix) => (
        <Item key={id} className="ap-needs__row" style={delayOf(id, ix)} icon={<AgentLights state="needs" size={16} />} note={tr("pn.chats.NeedsYouBanner.needsYourOk")} more onClick={() => openChatAtCard(id)}>{titleOf(id)}</Item>
      ))}
      {ended.map((n, ix) => (
        <Item key={n.id} className="ap-needs__row" style={delayOf(n.id, unique.length + ix)} data-notice={n.kind} icon={n.kind === 'done' ? 'check' : 'info'} note={n.kind === 'needs' ? tr('pn.schedules.run.needsYou') : n.kind === 'limit' ? tr('pn.schedules.run.limit') : n.kind === 'done' ? tr("pn.chats.NeedsYouBanner.isDone") : tr("pn.chats.NeedsYouBanner.didnTFinish")} value={tr("app.open")} onClick={() => { dismissNotice(n.id); openChat(n.chatId) }}>“{titleOf(n.chatId)}”</Item>
      ))}
    </div>
  )
}
