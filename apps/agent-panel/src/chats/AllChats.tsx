// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 §26.3: "All chats" from any door (the Chats popover, the column's foot, the browser's sidebar section, the Acira toolbar button's menu, the New Tab) opens THIS
// view in the Acira tab: the full list, with search, a status filter, and on every row pin, rename, archive and delete. It is not a separate page (no acira://chats):
// it is the chat page's own content, and Back (or Esc) returns to the conversation. The rows are the popover's and the column's (ChatsList), so a row behaves the same
// everywhere; marks (pin, archive) are the agent setting "chats.marks", read by the browser's own doors too.
import { Archive, ArrowLeft, MessageSquare, Plus, Search } from '@/ui/icons'
import { Segmented } from '@browser/components/Segmented'
import { ListLoading, useSkeletonGate } from '../ui/motion/a-list'
import { EmptyNote } from '../ui/EmptyNote'
import { ScheduledList } from './ScheduledList'
import { useEffect, useState } from 'react'
import { loadChats, newChat, useApp } from '../state/app'
import { runsStore } from '../state/runs'
import { useStore } from '../state/store'
import { ChatsList, groupChats, useContentHits, type ChatFilter } from './ChatsPopover'
import { loadMarks, useMarks } from './marks'
import { setAllChats, useAllChats } from './rowWords'
import { tr } from '../ui/tr'
import './chats.css'

const filters = (): ReadonlyArray<[ChatFilter, string]> => [['all', tr("pn.au.all")], ['needs', tr("nt.continueNeeds")], ['running', tr("agent.chats.running")], ['done', tr("pn.run.SubagentsBlock.lineDone")], ['stopped', tr("agent.chats.stopped")], ['archived', tr("pn.au.archived")]]

export function AllChatsView() {
  const open = useAllChats()
  const surface = useApp(s => s.surface)
  return open && surface === 'page' ? <AllChatsBody /> : null
}

function AllChatsBody() {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<ChatFilter>('all')
  const [tab, setTab] = useState<'chats' | 'scheduled'>('chats')
  const chats = useApp(s => s.chats)
  const chatsLoaded = useApp(s => s.chatsLoaded)
  const chatsGate = useSkeletonGate(chatsLoaded)
  const runs = useStore(runsStore, s => s)
  const marks = useMarks()
  const hits = useContentHits(true, q)
  const rows = groupChats(chats, runs, q, hits, { marks, filter })
  const close = () => setAllChats(false)
  useEffect(() => { void loadChats(); void loadMarks() }, [])
  // Esc leaves the view and goes no further: the panel-level Esc is "Stop", and a view being closed must never stop a task (the popovers do the same)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[data-popover-open]')) return // a row's menu closes first
      e.stopPropagation(); e.preventDefault(); close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return (
    <section className="ap-allchats" aria-label={tr("agent.chats.allChats")} data-testid="all-chats">
      <header className="ap-allchats__head">
        <button type="button" className="ap-icon-btn ap-allchats__back" aria-label={tr("pn.chats.AllChats.backToTheChat")} title={tr("pn.chats.AllChats.backToTheChat")} onClick={close}><ArrowLeft size={16} /></button>
        <h2 className="ap-allchats__title">{tr("agent.chats.allChats")}</h2>
        <button type="button" className="ap-allchats__new" onClick={() => { close(); newChat() }}><Plus size={16} /><span>{tr("agent.chats.newChat")}</span></button>
      </header>
      <label className="ap-search ap-allchats__search"><Search size={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={tr("pn.chats.AllChats.searchChats")} aria-label={tr("pn.chats.AllChats.searchAllChats")} autoFocus /></label>
      {/* R101 spec 2.12: Chats / Scheduled, left under the search (the browser's segmented); the status filters belong to Chats */}
      <div className="ap-allchats__tabs"><Segmented label={tr("usage.show")} value={tab} options={[['chats', tr("agent.chats.section")], ['scheduled', tr("agent.chats.scheduled")]] as const} onChange={setTab} /></div>
      {tab === 'chats' && (
        <div className="ap-allchats__filters ap-seg" role="group" aria-label={tr("usage.show")}>
          {filters().map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
        </div>
      )}
      {tab === 'scheduled' ? <div className="ap-allchats__list ap-swap" key="scheduled"><ScheduledList onClose={close} /></div> : <div className="ap-allchats__list ap-swap" key="chats">
        <ChatsList rows={rows} hits={hits} onPicked={close} />
        {rows.length === 0 && !chatsLoaded && !q.trim() ? <ListLoading text={tr("pn.chats.ScheduledList.loading")} gate={chatsGate} shape="chats" rows={5} /> : rows.length === 0 && (q.trim() ? <EmptyNote icon={Search} title={tr("pn.chats.AllChats.noChatsMatch", { trim: q.trim() })} line={tr("bt.nomatchTry")} /> : filter === 'archived' ? <EmptyNote icon={Archive} title={tr("pn.chats.AllChats.noArchivedChats")} line={tr("pn.chats.AllChats.archiveAChatToKeep")} /> : filter === 'all' ? <EmptyNote icon={MessageSquare} title={tr("pn.chats.AllChats.noChatsYet")} line={tr("pn.chats.AllChats.askAciraFromAnyNew")} /> : <EmptyNote icon={MessageSquare} title={tr("pn.chats.AllChats.noChatsHere")} line={tr("pn.chats.AllChats.chatsInThisStateShow")} />)}
      </div>}
    </section>
  )
}
