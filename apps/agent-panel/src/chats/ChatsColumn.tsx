// SPDX-License-Identifier: AGPL-3.0-only
// The chat page's history column (96-native-agent-design.md §4.2 "History column", §4.8 "All chats"): a rail of glass at
// the side, "New chat", search, then every chat in the browser History page's look (two-line 44px rows, "Running" / "Needs you" /
// day groups, DotMatrix lights for live chats, the accent heartbeat when one needs you). Only on the chat page (page surface).
// The rows are the popover's (ChatsList), so every row tool (Stop, Watch replay, Rename, Show what it did, Export, Pin, Archive, Delete) behaves the same in both places.
//
// Audit 99 §26.3 (B10): the column is the one list of chats inside the Acira tab, and it comes by itself: open when the tab is 900 px wide or more (and there is more than
// one chat to list), folded into the header's Chats button in a split or a narrow pane, and closed while the browser's own sidebar shows its Chats section (two lists of
// chats are never side by side). The header's toggle (ChatsColumnToggle) is drawn only where the column can exist; a person's own choice wins and is remembered.
// Audit 99 D5: it opens by itself only where the person ARRIVES (the page loads, a chat is opened, a new chat is started), never while a chat is on screen: a chat joining the list
// meanwhile, or a hand-off from the New Tab box, does not move the conversation (rowWords.ts, noteArrival). A row has no Stop (Stop lives in the composer, the pill and the presence menus).
// B5 (MOT-3): leaving, the column stays mounted for 340 ms with `data-leaving` so it slides out with the conversation (chats.css).
import { LineIcon } from '@browser/components/LineIcon'
import { useEffect, useLayoutEffect, useState } from 'react'
import { useBehaviour } from '@/features/behaviour/useBehaviour'
import { MessageSquare, Plus, Search } from '@/ui/icons'
import { ListLoading, useSkeletonGate } from '../ui/motion/a-list'
import { EmptyNote } from '../ui/EmptyNote'
import { ipc } from '../ipc/client'
import { loadChats, newChat, useApp } from '../state/app'
import { runsStore } from '../state/runs'
import { useStore } from '../state/store'
import { AllChatsView } from './AllChats'
import { ChatsList, groupChats, showAllChats, useContentHits } from './ChatsPopover'
import { loadMarks, useMarks } from './marks'
import { installChatNotices } from './notices'
import { arrivalStore, chatsColumnStore, columnState, noteAllChatsAsked, noteArrival, paneStore, setAllChats, setChatsColumn, shouldOpenAllChats, sidebarStore, useAllChats } from './rowWords'
import { tr } from '../ui/tr'
import './chats.css'

/** How long a leaving column stays mounted (chats.css slides it out in the same time). */
const LEAVE_MS = 340

/** The page arrived from the New Tab box a moment ago (the shell sets html[data-entering="box"] for the glide): the column waits for it. */
function useEnteringFromBox(): boolean {
  const [on, setOn] = useState(() => typeof document !== 'undefined' && document.documentElement.dataset.entering === 'box')
  useEffect(() => {
    const root = document.documentElement
    const read = () => setOn(root.dataset.entering === 'box')
    read()
    const observer = new MutationObserver(read)
    observer.observe(root, { attributes: true, attributeFilter: ['data-entering'] })
    return () => observer.disconnect()
  }, [])
  return on
}

/** Where the column stands right now: whether it can exist here, and whether it is open. */
export function useColumnState(): { available: boolean; open: boolean } {
  const surface = useApp(s => s.surface)
  const split = useApp(s => s.split === true)
  const listed = useApp(s => s.chats.length)
  // D5: the automatic opening counts the chats at the person's ARRIVAL at this chat (rowWords.ts), so it never slides in while they watch it
  const chatId = useApp(s => s.chatId)
  const others = useApp(s => s.chats.reduce((n, c) => (c.id === s.chatId ? n : n + 1), 0))
  const entering = useEnteringFromBox()
  const fromBox = entering || (typeof document !== 'undefined' && document.documentElement.dataset.entering === 'box')
  const arrival = `${surface}:${chatId}`
  useEffect(() => { noteArrival(arrival, others, fromBox) }, [arrival, others, fromBox])
  const held = useStore(arrivalStore, s => (s.key === arrival ? s.others : others))
  const handOff = useStore(arrivalStore, s => s.key === arrival && s.box) || fromBox
  const choice = useStore(chatsColumnStore, s => s.choice)
  const width = useStore(paneStore, s => s.width)
  const sidebarOpen = useStore(sidebarStore, s => s.open)
  const allChats = useAllChats()
  const inSidebar = useBehaviour('behaviour.chatsInSidebar')
  // the browser's sidebar shows its Chats section when it is on screen, the setting is on and a chat exists (the sidebar's own rule): then this column is not needed
  const sidebarSection = sidebarOpen && inSidebar && listed > 0
  // the chat on screen is on the list too; a hand-off from the box lists none by itself (the person's own choice still wins)
  const state = columnState({ surface, width, split, sidebarSection, chats: handOff ? 0 : held + 1, choice, entering })
  // the full All chats view is the list while it is open
  return allChats ? { available: state.available, open: false } : state
}

/** What the browser tells the agent view about its surroundings, and what the chats lists need to stay current: the pane's width, the sidebar, "All chats" from a door of
 *  the browser, the notices about other chats, the pin and archive marks. */
function useChatsDoors(): void {
  useEffect(() => {
    const client = ipc()
    const onResize = () => paneStore.set(() => ({ width: window.innerWidth }))
    window.addEventListener('resize', onResize)
    onResize()
    const offShell = client.onShell(m => {
      const msg = m as { type?: string; value?: unknown }
      if (msg.type === 'sidebar') sidebarStore.set(() => ({ open: msg.value === true }))
      else if (msg.type === 'all-chats') { noteAllChatsAsked(); if (shouldOpenAllChats()) showAllChats() }
    })
    void client.invoke<{ sidebar?: unknown }>('shell.info').then(info => { if (typeof info?.sidebar === 'boolean') sidebarStore.set(() => ({ open: info.sidebar === true })) }).catch(() => undefined)
    const offNotices = installChatNotices()
    void loadMarks()
    return () => { window.removeEventListener('resize', onResize); offShell(); offNotices() }
  }, [])
}

/** Mirrors the column state onto <html> so the page layout can make room for it (chats.css), in the frame the state changes. */
function useColumnFlag(on: boolean): void {
  useLayoutEffect(() => {
    const root = document.documentElement
    if (on) root.dataset.chatsColumn = 'open'
    else delete root.dataset.chatsColumn
    return () => { delete root.dataset.chatsColumn }
  }, [on])
}

/** The All chats view hides the conversation under it (the page is the list while it is open). */
function useAllChatsFlag(on: boolean): void {
  useEffect(() => {
    const root = document.documentElement
    if (on) root.dataset.allChats = 'open'
    else delete root.dataset.allChats
    return () => { delete root.dataset.allChats }
  }, [on])
}

export function ChatsColumn() {
  useChatsDoors()
  const { open } = useColumnState()
  const surface = useApp(s => s.surface)
  const allChats = useAllChats()
  // it comes and starts to go in the very frame the chat makes or takes the room (useColumnFlag): a frame later it lay over the chat's edge while it closed
  const [mounted, setMounted] = useState(open), leaving = !open && mounted
  useEffect(() => {
    if (open) { setMounted(true); return }
    if (!mounted) return
    const timer = setTimeout(() => setMounted(false), LEAVE_MS)
    return () => clearTimeout(timer)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useColumnFlag(open)
  useAllChatsFlag(allChats && surface === 'page')
  // "All chats" asked for on a page it cannot show on (the side panel, settings) goes when the surface changes away
  useEffect(() => { if (allChats && surface === 'settings') setAllChats(false) }, [allChats, surface])
  // S6: with the column closed, the button that opens it stands where the column was (the thread's top left); with it open the button is the column's own (its top row, far edge)
  // (it slides out on the page only: a view that has become the side panel has no room for it, not even for a moment)
  return <>{(open || mounted) && surface === 'page' && <ColumnBody leaving={leaving} />}<AllChatsView /></>
}

function ColumnBody({ leaving }: { leaving: boolean }) {
  const [q, setQ] = useState('')
  const chats = useApp(s => s.chats)
  const chatsLoaded = useApp(s => s.chatsLoaded)
  const chatsGate = useSkeletonGate(chatsLoaded)
  const runs = useStore(runsStore, s => s)
  const marks = useMarks()
  const hits = useContentHits(true, q)
  const rows = groupChats(chats, runs, q, hits, { marks })
  useEffect(() => { void loadChats(); void loadMarks() }, [])
  // R101 W-GLIDE (e): a column that arrives with a "New chat" (state/app.ts markChatCut) is simply in its place: it does not slide in under the cut. Decided once, for this mount (page.css
  // .ap-chatcol[data-still]); its own slide out on a close is unchanged.
  const [still] = useState(() => typeof document !== 'undefined' && document.documentElement.dataset.chatCut !== undefined)
  return (
    <nav className="ap-chatcol" aria-label={tr("agent.chats.allChats")} data-testid="chats-column" data-leaving={leaving || undefined} data-still={still || undefined}>
      <div className="ap-chatcol__head">
        <div className="ap-chatcol__top">
          <button type="button" className="acira-menu-row ap-chatcol__new" onClick={() => newChat()}><Plus size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("agent.chats.newChat")}</span><span /></button>
          <ChatsColumnToggle where="column" />
        </div>
        <label className="ap-search ap-chatcol__search"><Search size={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={tr("pn.chats.AllChats.searchChats")} aria-label={tr("pn.chats.AllChats.searchAllChats")} /></label>
      </div>
      <div className="ap-chatcol__list">
        <ChatsList rows={rows} hits={hits} onPicked={() => undefined} />
        {rows.length === 0 && !chatsLoaded && !q.trim() ? <ListLoading text={tr("pn.chats.ScheduledList.loading")} gate={chatsGate} shape="chats" rows={5} /> : rows.length === 0 && (q.trim() ? <EmptyNote icon={Search} title={tr("pn.chats.AllChats.noChatsMatch", { trim: q.trim() })} line={tr("bt.nomatchTry")} /> : <EmptyNote icon={MessageSquare} title={tr("pn.chats.AllChats.noChatsYet")} line={tr("pn.chats.AllChats.askAciraFromAnyNew")} />)}
      </div>
      <div className="ap-chatcol__foot">
        <button type="button" className="acira-menu-row" data-testid="chatcol-all" onClick={() => showAllChats()}><LineIcon name="sidebar" size={16} className="acira-menu-icon ap-icon" /><span className="acira-menu-title">{tr("agent.chats.allChats")}</span><span /></button>
      </div>
    </nav>
  )
}

/** The button that shows or hides the history column (founder S6: "why is the close button on the right side and not on the sidebar itself?"). It is the column's own while the column is open
 *  (`where="column"`: the far edge of its top row, the row of "New chat") and, with the column closed, it stands where the column was, at the thread's top left (`where="page"`), the way
 *  the browser's own sidebar toggle stays put. Drawn only where the column can exist (the page, 900 px or more, no split, no sidebar section). */
export function ChatsColumnToggle({ where }: { where: 'column' | 'page' }) {
  const { available, open } = useColumnState()
  const allChats = useAllChats()
  if (!available || (where === 'column' ? !open : open || allChats)) return null
  return (
    <button type="button" className="ap-icon-btn ap-chatcol-toggle" data-where={where} aria-label={open ? tr("pn.chats.ChatsColumn.hideAllChats") : tr("pn.chats.ChatsColumn.showAllChats")} title={open ? tr("pn.chats.ChatsColumn.hideAllChats") : tr("agent.chats.allChats")} aria-pressed={open} onClick={() => setChatsColumn(!open)}>
      <LineIcon name={open ? 'sidebar' : 'sidebarClosed'} size={16} className="ap-icon" />
    </button>
  )
}
