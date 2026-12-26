// SPDX-License-Identifier: AGPL-3.0-only
// S8: the Chats popover is the task list: Needs you / Running / Today / Yesterday / Earlier, search, Stop all, All chats. Opening a
// chat restores its transcript, work log, approvals, receipt and replay read-only. Needs-you chats pin first.
// 96-native-agent-design.md §4.8: the popover is the browser's popup sheet drawn like the main menu (frost, the 16px glyph column at
// x 12, words at x 36, 11/16 group labels, two-line 44px rows "2 min ago · Done"); "All chats" opens the full list in the Acira tab
// (AllChats.tsx) from the same rows (ChatsList), and the chat page's history column draws them too (ChatsColumn.tsx).
// Audit 99 (B10): a row says its state with the group and, when it is not plain Done, one word; a pinned chat leads its day group; the row's menu floats over the list
// (a popover with the browser's menu shadow) and a delete asks in one sentence; a deleted chat never comes back as a ghost; the list learns about a chat the moment
// its run starts (notices.ts).
import { Head, Item, Key } from '../../../../src/features/agent-ui/Parts'
import { Archive, Download, Ellipsis, ExternalLink, FileText, History, MessageSquare, Pencil, Play, Plus, Search, Square, Trash2 } from '@/ui/icons'
import { LineIcon } from '@browser/components/LineIcon'
import { Segmented } from '@browser/components/Segmented'
import './chats.css'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { CHAT_ROW_KEYS, chatMenuGroups, deleteQuestion, type ChatAction, type ChatFacts, type ChatGlyph } from '@browser/ui/agentChatMenu'
import { stopAllChats, stopChat } from '../chat/useAgentChat'
import { tr, useTr } from '../ui/tr'
import { saveEvidence } from '../run/audit'
import { ipc } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore, loadChats, newChat, openActivityForChat, openChat, openReplay, showToast, siteOf, TOAST_ACTION_MS, useApp } from '../state/app'
import { isTerminal, isWaitingOnUser, runsOfChat, runsStore } from '../state/runs'
import { useStore } from '../state/store'
import { forgetRecorded, useRecorded } from '../features/replay/useRecorded'
import { Popover } from '../ui/Popover'
import { pressOpens } from '../ui/pressOpens'
import { useHeadMenu } from '../ui/stepBack'
import { useRowGrow } from '../ui/motion/d-row' // MOTION-D2 row 14
import { stripInvisible } from '../ui/safeText'
import { ImportedBadge, importedLabel, importedSearchText } from './imported'
import { ScheduledList, type FormAsk } from './ScheduledList'
import { ScheduleEditor, editorTitle } from '../features/schedules/ScheduleEditor'
import { useScheduledChats, useSchedules } from '../features/schedules/chatSchedules'
import { LEAVE_MS, reshape, snapshot, type Snapshot } from '../ui/topMenu'
import { useFollowPlate } from '../ui/followPlate'
import { isFreshFailure, useFailedSeen } from './failed'
import { endedAs } from '../run/endState'
import { RowMark, useRowGlide, useRowMark, type RowState } from './RowMark'
import { Pin } from './glyphs'
import { humanTitle } from './humanTitle'
import { forgetChat, isDeleted, loadMarks, marksStore, noteDeleted, togglePin, toggleArchive, unnoteDeleted, useMarks, type ChatMarks } from './marks'
import { DAY_LABEL, dateNote, dayGroup, setAllChats, statusWord, type DayGroup } from './rowWords'
import { ListLoading, useSkeletonGate } from '../ui/motion/a-list'
import { EmptyNote } from '../ui/EmptyNote'
import { forgetQueue } from '../state/queue'
import { forkChat } from './fork'
import { ForkMark } from './ForkMark'

type Group = 'needs' | 'running' | 'recent'

export interface ChatRow extends ChatSummary { group: Group; pinned?: boolean; archived?: boolean }

/** HI-3: a chat found by what was SAID in it (chats.search): where it matched and a short snippet. */
export interface ContentHit { id: string; where: 'message' | 'step'; snippet: string }

/** The status filter of the All chats view. */
export type ChatFilter = 'all' | 'needs' | 'running' | 'done' | 'stopped' | 'archived'
export interface GroupOptions { marks?: ChatMarks; filter?: ChatFilter }

/** Merge the persisted list with live run state (the live state wins). Archived chats are left out of every view but the Archived filter; a live chat is never archived. */
export function groupChats(chats: ChatSummary[], runs: ReturnType<typeof runsStore.get>, query: string, contentHits?: ReadonlyMap<string, ContentHit>, opts: GroupOptions = {}): ChatRow[] {
  const marks = opts.marks ?? marksStore.get()
  const pinned = new Set(marks.pinned), archived = new Set(marks.archived), filter = opts.filter ?? 'all'
  const byId = new Map(chats.filter(c => !isDeleted(c.id)).map(c => [c.id, c]))
  // A chat that only exists as a live run (not yet in the list) still shows up, until the list has learnt it (notices.ts). An ended run of a chat the list does not
  // hold is a deleted chat, not a new one: it never comes back (CHTP-2).
  for (const id of runs.order) {
    const r = runs.runs[id]!
    if (isDeleted(r.chatId) || isTerminal(r.state)) continue
    if (!byId.has(r.chatId)) byId.set(r.chatId, { id: r.chatId, title: tr("agent.chats.newChat"), updatedAt: r.startedAt, state: r.state })
  }
  const rows: ChatRow[] = []
  for (const c of byId.values()) {
    const live = runsOfChat(runs, c.id).filter(r => !isTerminal(r.state)).at(-1)
    const group: Group = live ? (isWaitingOnUser(live) ? 'needs' : 'running') : c.needsYou ? 'needs' : 'recent'
    // RULED 25 Dec 2026 (R3): how its last run ended, from the run this view saw end, else from the list (which may know a later run)
    const last = runsOfChat(runs, c.id).at(-1), stale = !last || (c.runId !== undefined && c.runId !== last.runId && (last.endedAt ?? 0) < c.updatedAt)
    const { ended: listed, ...rest } = c, ended = live ? undefined : stale ? listed : endedAs(last)
    rows.push({ ...rest, ...(ended ? { ended } : {}), state: live?.state ?? c.state, group, ...(group === 'recent' && pinned.has(c.id) ? { pinned: true } : {}), ...(group === 'recent' && archived.has(c.id) ? { archived: true } : {}) })
  }
  const q = query.trim().toLowerCase()
  const inFilter = (r: ChatRow): boolean => {
    if (filter === 'archived') return r.archived === true
    if (r.archived) return false
    // RULED 25 Dec 2026 (review round, finding 10): a chat whose last run stopped because it needs the person is under "Needs you", not under "Stopped"
    if (filter === 'needs') return r.group === 'needs' || r.ended === 'needs_you'
    if (filter === 'running') return r.group === 'running'
    if (filter === 'done') return r.group === 'recent' && !statusWord(r.state, r.ended)
    if (filter === 'stopped') return r.group === 'recent' && r.ended !== 'needs_you' && statusWord(r.state, r.ended) !== ''
    return true
  }
  return rows
    .filter(inFilter)
    .filter(r => !q || contentHits?.has(r.id) || `${r.title} ${(r.sites ?? []).join(' ')} ${importedSearchText(r)}`.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** HI-3: what was said (messages) and done (step summaries) is searched by the core; titles and sites are filtered by groupChats. */
export function useContentHits(active: boolean, q: string): ReadonlyMap<string, ContentHit> {
  const [hits, setHits] = useState<ReadonlyMap<string, ContentHit>>(new Map())
  useEffect(() => {
    const text = q.trim()
    if (!active || text.length < 2) { setHits(new Map()); return }
    let live = true
    const timer = setTimeout(() => {
      ipc().invoke<ContentHit[]>('chats.search', { query: text }).then(
        list => { if (live) setHits(new Map((Array.isArray(list) ? list : []).filter(h => h && typeof h.id === 'string').map(h => [h.id, h] as const))) },
        () => { if (live) setHits(new Map()) },
      )
    }, 250)
    return () => { live = false; clearTimeout(timer) }
  }, [active, q])
  return hits
}

/** "All chats": the full list inside the Acira tab. Beside a page, the chat on screen first moves to its chat page (Open as page). */
export function showAllChats(): void {
  setAllChats(true)
  void loadChats()
  void loadMarks()
  if (appStore.get().surface !== 'page') void ipc().invoke('shell.expand', true).catch(() => undefined)
}

/** Deletes a chat for good: it is hidden at once (a late run event or a list that has not reloaded can never bring it back), its marks go, and the list reloads. */
export function deleteChat(chatId: string): void {
  const runId = appStore.get().chats.find(c => c.id === chatId)?.runId
  if (runId) forgetRecorded(runId)
  noteDeleted(chatId)
  forgetChat(chatId)
  forgetQueue(chatId)
  if (appStore.get().chatId === chatId) newChat()
  void ipc().invoke('chats.delete', { chatId }).then(loadChats, loadChats)
}

/** REVIEW H10 (23 Dec): the row's Delete still asks first; once confirmed the chat is hidden at once and a short "… deleted · Undo" toast follows. It is removed for good
 *  (deleteChat) when the toast ends, or as the panel closes; Undo before that brings it back, open again if it was the chat on screen. */
const pendingDeletes = new Map<string, () => void>()
export function deleteChatWithUndo(chatId: string, title: string): void {
  if (pendingDeletes.has(chatId)) return
  const wasOpen = appStore.get().chatId === chatId
  noteDeleted(chatId)
  if (wasOpen) newChat()
  void loadChats()
  const done = () => { window.clearTimeout(timer); window.removeEventListener('pagehide', commit); pendingDeletes.delete(chatId) }
  const commit = () => { if (pendingDeletes.get(chatId) !== commit) return; done(); deleteChat(chatId) }
  const timer = window.setTimeout(commit, TOAST_ACTION_MS)
  window.addEventListener('pagehide', commit)
  pendingDeletes.set(chatId, commit)
  showToast(tr('dl.deleted', { name: title }), { label: tr('toast.undo'), run: () => {
    if (pendingDeletes.get(chatId) !== commit) return
    done(); unnoteDeleted(chatId); void loadChats()
    if (wasOpen) openChat(chatId)
  } })
}

/** The visible name of a chat (the address cleaned to its host; invisible characters out). */
export const shownTitle = (title: string): string => humanTitle(stripInvisible(title))

const ForkIcon = ({ size, className }: { size?: number | string; className?: string }) => <LineIcon name="fork" size={typeof size === 'number' ? size : 16} className={`${className ?? ''} ap-icon`} />
/** The shared menu's glyph names (browser/src/ui/agentChatMenu.ts) as this view's own line icons. */
const ROW_ICONS: Record<ChatGlyph, ComponentType<{ size?: number | string; className?: string }>> = { message: MessageSquare, tab: ExternalLink, pencil: Pencil, fork: ForkIcon, pin: Pin, archive: Archive, stop: Square, play: Play, activity: FileText, export: Download, trash: Trash2 } // REVIEW H07: one meaning per icon, as in the header menu (the list is Rules, the file the log of what it did, the arrow down a saved file)
/** What a screen reader says for the rows that name their chat (kept as they were before the menu was shared). */
const ROW_ARIA: Partial<Record<ChatAction, (title: string) => string>> = { fork: t => tr("pn.chats.ChatsPopover.forkChat", { t: t }), rename: t => tr("pn.chats.ChatsPopover.renameChat2", { t: t }), activity: t => tr("pn.chats.ChatsPopover.showWhatItDidFor", { t: t }), export: t => tr("pn.chats.ChatsPopover.exportThisChat", { t: t }), delete: t => tr("pn.chats.ChatsPopover.deleteChat2", { t: t }) }

/**
 * LISTCLOSE: the name being typed on a row belongs to the person, not to the row component: a list refresh can rebuild the row (its chat moved from "Today" to "Running" when a task started, a new
 * list arrived), and the typed text, the focus and the caret must come back with it. Cleared when the name is saved or cancelled, and when the list closes.
 */
let renameDraft: { chatId: string; text: string; start: number; end: number } | undefined
const rememberName = (chatId: string, el: HTMLInputElement): void => { renameDraft = { chatId, text: el.value, start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length } }

/**
 * LISTFAST: a row is rebuilt only when what it shows changed. groupChats makes a NEW object for every row on every list change, so a rename or a status change of ONE chat rebuilt all 2,500 rows (the panel stood still
 * for 3 to 5 s). The comparison reads the row's fields, not its identity.
 */
const sameRow = (a: { r: ChatRow; hit?: ContentHit; current: boolean; now: number; onPicked: () => void }, b: typeof a): boolean => {
  if (a.current !== b.current || a.now !== b.now || a.onPicked !== b.onPicked) return false
  if (a.hit !== b.hit && (a.hit?.where !== b.hit?.where || a.hit?.snippet !== b.hit?.snippet)) return false
  if (a.r === b.r) return true
  const ka = Object.keys(a.r) as Array<keyof ChatRow>, kb = Object.keys(b.r)
  return ka.length === kb.length && ka.every(k => sameField(a.r[k], b.r[k]))
}
/** The rename pause: a row's sites (an array) and its import marker (an object) are new on every list read: they are compared by what they hold, so an equal row is never built again. */
const sameField = (x: unknown, y: unknown): boolean => {
  if (Object.is(x, y)) return true
  if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((v, i) => Object.is(v, y[i]))
  if (!x || !y || typeof x !== 'object' || typeof y !== 'object' || Array.isArray(x) || Array.isArray(y)) return false
  const kx = Object.keys(x), ky = Object.keys(y)
  return kx.length === ky.length && kx.every(k => Object.is((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k]))
}
export const rowRenders = { n: 0 } // a count the tests read (LISTFAST)
const startOfToday = (): number => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() }
const ChatRowView = memo(ChatRowViewInner, sameRow)
/** `current`: this row is the chat on screen (a yes or no, not the open chat's id: opening another chat, or deleting the open one, builds only the two rows whose mark changes, never all 2,500). */
function ChatRowViewInner({ r, hit, current, now, onPicked }: { r: ChatRow; hit?: ContentHit; current: boolean; now: number; onPicked: () => void }) {
  rowRenders.n++
  const rowRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [renaming, setRenaming] = useState<string | undefined>(() => (renameDraft?.chatId === r.id ? renameDraft.text : undefined))
  const restoredCaret = useRef(renameDraft?.chatId === r.id ? renameDraft : undefined) // a row that was rebuilt while its name was being typed: the caret goes back where it was
  const more = useRef<HTMLButtonElement>(null)
  // R101 W8: the row's menu opens from its "…", from a right-click (at the pointer: `point` is a 0x0 anchor at that spot), or from the menu key / Shift+F10 on the row; F2 renames it
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const pointRef = useRef<HTMLSpanElement>(null)
  const tr = useTr()
  const title = shownTitle(r.title)
  // 24 Dec 2026 (the founders): ONE line, the title. A mark only while it runs, needs the person or has failed unseen (RowMark.tsx). When it was, how it ended, that it repeats, was imported or continues another chat are the
  // row's note: on hover and for a screen reader in the lists beside a chat, and quietly at the end of the row in All chats (chats.css)
  const note = r.group === 'needs' ? tr("nt.continueNeeds") : r.group === 'running' ? tr("agent.chats.running") : statusWord(r.state, r.ended) || dateNote(r.updatedAt, now)
  const failed = useFailedSeen(), state: RowState = r.group === 'needs' ? 'needs' : r.group === 'running' ? 'run' : !current && isFreshFailure(r, failed) ? 'failed' : ''
  const marked = useRowMark(rowRef, r.id, state, state === 'failed' ? tr("agent.chats.didntFinish") : state ? note : '', !r.ended)
  const repeats = useScheduledChats().has(r.id) ? tr("agent.chats.scheduled") : ''
  const snippet = hit && stripInvisible(hit.snippet).trim() !== title.trim() ? stripInvisible(hit.snippet) : ''
  const closeMenu = () => { setMenu(false); setConfirm(false); setPoint(null) }
  // while a row's menu is open the list says so (chats.css: it stays in sight and takes no press)
  useEffect(() => {
    const list = rowRef.current?.closest('.ap-chats-pop')
    if (!menu || !list) return
    list.setAttribute('data-rowmenu', '')
    return () => list.removeAttribute('data-rowmenu')
  }, [menu])
  // chats.rename: the title is the first words of the first message until the person names it
  const saveName = (text: string) => { const next = text.replace(/\s+/g, ' ').trim().slice(0, 120); renameDraft = undefined; setRenaming(undefined); if (next) void ipc().invoke('chats.rename', { chatId: r.id, title: next }).then(loadChats, () => undefined) }
  // a chat that is deleted leaves the focus on the row that takes its place (the one before it at the end of the list), on the search field when none is left; it fell to the page itself (audit A2-18)
  const inItsPlace = (): HTMLElement | null | undefined => {
    const list = rowRef.current?.closest('.ap-chatlist'), rows = [...(list?.querySelectorAll<HTMLElement>('.ap-chatrow__main') ?? [])], i = rows.findIndex(n => rowRef.current?.contains(n))
    return rows[i + 1] ?? rows[i - 1] ?? list?.closest('.ap-chats-pop, .ap-chatcol, .ap-allchats')?.querySelector<HTMLElement>('.ap-search input')
  }
  const isRecent = r.group === 'recent'
  useRowGrow(rowRef, `${renaming !== undefined}|${snippet !== ''}`) // MOTION-D2 row 14: the row grows in place when its details open, its title travelling with it
  // REP-2 (B3): Watch replay is offered only for a run that recorded something (replay.get answers; unknown stays hidden)
  const steps = useStore(runsStore, s => (r.runId ? s.runs[r.runId]?.steps : undefined))
  const recorded = useRecorded(r.runId ?? '', Boolean(r.runId) && isRecent && !r.readOnly && (steps === undefined || steps > 0))
  // the ONE definition of a chat's menu (browser/src/ui/agentChatMenu.ts), shared with the browser's own sidebar and toolbar menu: the words, the order and which rows a chat gets are decided there
  const facts: ChatFacts = { live: !isRecent, pinned: r.pinned, archived: r.archived, readOnly: r.readOnly, recorded: recorded === true, panel: true, ran: Boolean(r.runId) }
  const act: Record<ChatAction, () => void> = {
    open: () => { closeMenu(); openChat(r.id); onPicked() },
    // 26.2: the explicit way to see two chats at once: one more Acira tab, to the right of this one, on that chat (main: shell.expand { openChat, newTab })
    openTab: () => { closeMenu(); void ipc().invoke('shell.expand', { openChat: r.id, newTab: true }).catch(() => undefined); onPicked() },
    rename: () => { closeMenu(); renameDraft = { chatId: r.id, text: r.title, start: 0, end: r.title.length }; setRenaming(r.title) },
    fork: () => { closeMenu(); void forkChat(r.id); onPicked() },
    pin: () => { closeMenu(); togglePin(r.id) },
    archive: () => { closeMenu(); toggleArchive(r.id) },
    stop: () => { closeMenu(); void stopChat(r.id) },
    replay: () => { closeMenu(); openChat(r.id); if (r.runId) openReplay(r.runId); onPicked() },
    activity: () => { void openActivityForChat(r.id).then(ok => { if (ok) { closeMenu(); onPicked() } }) },
    export: () => { closeMenu(); if (r.runId) void saveEvidence(r.runId) },
    delete: () => setConfirm(true),
  }
  const openMenuAt = (x: number, y: number) => { setConfirm(false); setPoint({ x, y }); setMenu(true) }
  const rowKeys = (e: ReactKeyboardEvent) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); e.stopPropagation(); setPoint(null); setConfirm(false); setMenu(true) } else if (e.key === CHAT_ROW_KEYS.rename && !r.readOnly) { e.preventDefault(); renameDraft = { chatId: r.id, text: r.title, start: 0, end: r.title.length }; setRenaming(r.title) }
  }
  return (
    <div ref={rowRef} className="ap-chatrow" data-glide={r.id} data-group={r.group} data-current={current || undefined} data-menu={menu || undefined} data-pinned={r.pinned || undefined} onContextMenu={e => { e.preventDefault(); openMenuAt(e.clientX, e.clientY) }}>
      {renaming !== undefined ? (
        <input className="ap-input ap-chatrow__rename" dir="auto" aria-label={tr("pn.chats.ChatsPopover.renameChat", { title: r.title })} autoFocus maxLength={120} value={renaming} data-escape-back="" /* Esc cancels the name first; the list closes on the next one */ onFocus={e => { const back = restoredCaret.current; restoredCaret.current = undefined; if (back) e.currentTarget.setSelectionRange(back.start, back.end); else e.currentTarget.select() /* UX pass FA (U1-18): typing replaces the name, it does not append to it */ }} onChange={e => { rememberName(r.id, e.target); setRenaming(e.target.value) }} onSelect={e => { if (renameDraft?.chatId === r.id) rememberName(r.id, e.currentTarget) }} onBlur={() => saveName(renaming)} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); saveName(renaming) } else if (e.key === 'Escape') { e.preventDefault(); renameDraft = undefined; setRenaming(undefined) } }} />
      ) : (
        <button type="button" className="ap-chatrow__main" aria-current={current ? 'page' : undefined} aria-haspopup="menu" onKeyDown={rowKeys} onClick={() => { openChat(r.id); closeMenu(); onPicked() }}>
          <span className="ap-chatrow__title" dir="auto" title={[stripInvisible(r.title), note, repeats, importedLabel(r)].filter(Boolean).join(' · ')}>{title}{r.agentChip ? ` · ${r.agentChip}` : ''}</span>
          <span className="ap-chatrow__note" data-kind={r.group === 'recent' ? undefined : r.group}><ImportedBadge chat={r} />{r.forkOf && <ForkMark chat={r} />}<span>{[note, repeats].filter(Boolean).join(' · ')}</span></span>
          {marked && <RowMark />}
          {snippet && <span className="ap-chatrow__snippet ap-muted" data-testid="chat-snippet">{hit!.where === 'step' ? tr("pn.chats.ChatsPopover.inTheSteps") : ''}{snippet}</span>}
        </button>
      )}
      {/* 90 §10: row tools on hover/focus - Watch replay when it ran, and `…` for the rest. Audit 99 D5: never a Stop on a chat row (founder rule): Stop lives in the composer, the pill and the presence menus */}
      {r.group === 'recent' && r.runId && !r.readOnly && recorded === true && <button type="button" className="ap-icon-btn ap-chatrow__replay" aria-label={tr("pn.chats.ChatsPopover.watchReplayOf", { title: title })} title={tr("agent.chats.replay")} onClick={() => { openChat(r.id); openReplay(r.runId!); closeMenu(); onPicked() }}><Play size={14} /></button>}
      <button ref={more} type="button" className="ap-icon-btn ap-chatrow__more" aria-label={tr("pn.chats.ChatsPopover.moreFor", { title: title })} title={tr("pn.app.more")} aria-expanded={menu} onClick={() => { setPoint(null); setMenu(m => !m); setConfirm(false) }}><Ellipsis size={14} /></button>
      {point && <span ref={pointRef} className="ap-chatrow__point" aria-hidden="true" style={{ position: 'fixed', left: point.x, top: point.y, width: 0, height: 0, pointerEvents: 'none' }} />}
      {/* CHTP-3: the row's menu floats over the list (the browser's menu shadow) instead of pushing the list apart; a press inside it never counts as outside the Chats popover */}
      <Popover open={menu} onClose={closeMenu} triggerRef={point ? pointRef : more} anchorRef={confirm ? rowRef : undefined} fitAnchor={confirm} maxH={560} side="bottom" align={point && !confirm ? 'start' : 'end'} floor=".ap-dock" within=".ap-chats-pop" className="ap-chatrow-pop acira-panel" label={tr("pn.chats.ChatsPopover.actionsFor", { title: title })}>
        <div className="au ap-chatrow-menu" onMouseDown={e => e.stopPropagation()}>
          {confirm ? (
            <div className="ap-chatrow-confirm" role="alertdialog" aria-label={tr("pn.chats.ChatsPopover.deleteChat", { title: title })}>
              {/* UX pass FA (U1-27): it says "replay" only when this chat has a recorded one. Deleting has no main key: the two keys are plain, the one that deletes in the danger ink */}
              <p className="ap-chatrow-confirm__name" dir="auto" title={title}>{title}</p>
              <p className="ap-chatrow-confirm__text">{tr(deleteQuestion(recorded === true, true))}</p>
              <div className="au-keys">
                <Key onClick={() => setConfirm(false)}>{tr('dialog.cancel')}</Key>
                <Key kind="delete" onClick={() => { const next = inItsPlace(); closeMenu(); deleteChatWithUndo(r.id, title); next?.focus({ preventScroll: true }) }}>{tr('agent.chats.deleteGo')}</Key>
              </div>
            </div>
          ) : (
            chatMenuGroups(facts).map((group, index) => (
              <div key={index} className="ap-chatrow-group" role="group">
                {index > 0 && <hr className="ap-chatrow-rule" />}
                {group.map(item => {
                  const Icon = ROW_ICONS[item.glyph]
                  return (
                    <Item key={item.action} icon={<Icon size={16} />} value={item.keys ? <kbd className="ap-chats-kbd">{item.keys}</kbd> : undefined} data-action={item.action} aria-label={ROW_ARIA[item.action]?.(title)} data-danger={item.action === 'delete' || undefined} onClick={act[item.action]}>{tr(item.label)}</Item>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </Popover>
    </div>
  )
}

/** The rows of every chat, grouped: Now (what needs the person first, then what runs: a row whose state changes stays where it is), Pinned, then the History page's day groups (an archived chat only under Archived). Shared by the popover, the column and the All chats view. */
export function ChatsList({ rows, hits, onPicked }: { rows: ChatRow[]; hits: ReadonlyMap<string, ContentHit>; onPicked: () => void }) {
  const current = useApp(s => s.chatId)
  useMarks() // a pin or an archive changes the rows (groupChats already holds them; this redraws the pin marks)
  // LISTFAST: a row's note ("5:10 PM", "Yesterday", "Tue", "18 Nov") and its day group only change with the day, so the list's clock is the start of today: a re-render in a new minute builds no row
  // again (to the minute it built all 2,500 rows once a minute: the rename pause)
  const now = startOfToday()
  const pickedRef = useRef(onPicked)
  pickedRef.current = onPicked
  const picked = useCallback(() => pickedRef.current(), [])
  const root = useRef<HTMLDivElement>(null)
  useFollowPlate(root, '.ap-chatrow')
  useRowGlide(root, rows.map(r => `${r.id}${r.group[0]}${r.pinned ? 'p' : ''}${r.archived ? 'a' : ''}`).join())
  const block = (title: string, key: string, list: ChatRow[]) => {
    if (list.length === 0) return null
    return (
      <div role="group" aria-label={title} key={key}>
        <p className="ap-pop__heading" data-glide={`·${key}`}>{title}</p>
        {list.map(r => <ChatRowView key={r.id} r={r} hit={hits.get(r.id)} current={r.id === current} now={now} onPicked={picked} />)}
      </div>
    )
  }
  const recent = rows.filter(r => r.group === 'recent' && !r.archived)
  return (
    <div className="ap-chatlist" ref={root}>
      {block(tr("pn.chats.now"), 'now', [...rows.filter(r => r.group === 'needs'), ...rows.filter(r => r.group === 'running')])}
      {block(tr("pn.au.pinned"), 'pinned', recent.filter(r => r.pinned))}
      {(['today', 'yesterday', 'earlier'] as DayGroup[]).map(d => block(DAY_LABEL[d], d, recent.filter(r => !r.pinned && dayGroup(r.updatedAt, now) === d)))}
      {block(tr("pn.au.archived"), 'archived', rows.filter(r => r.archived))}
    </div>
  )
}

/** `title`: on the side panel the chat's own name IS the way to Chats (a chip with a chevron, left of the head); without it the 28px history icon, as on the chat page. */
export function ChatsButton() {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const chats = useApp(s => s.chats)
  const chatsLoaded = useApp(s => s.chatsLoaded)
  const chatsGate = useSkeletonGate(chatsLoaded)
  const current = useApp(s => s.chatId)
  const runs = useStore(runsStore, s => s)
  const marks = useMarks()
  const hits = useContentHits(open, q)
  const [tab, setTab] = useState<'chats' | 'scheduled'>('chats')
  const rows = groupChats(chats, runs, q, hits, { marks })
  const needs = rows.filter(r => r.group === 'needs').length
  // 90 §13: the dot on Chats only when a chat other than the open one needs you
  const needsElsewhere = rows.some(r => r.group === 'needs' && r.id !== current)
  const live = rows.filter(r => r.group !== 'recent').length
  useEffect(() => { if (open) { void loadChats(); void loadMarks() } else renameDraft = undefined }, [open])
  // 24 Dec (founder: "New schedule opens a weird pop-up"): a schedule is made and changed INSIDE this list. The Scheduled list turns into the form (a back arrow, the same glass), and
  // Save or the way back turns it into the list again, the saved row in view. The glass goes from one size to the other on the menu's own curve (ui/topMenu.ts reshape).
  const [form, setForm] = useState<FormAsk | null>(null)
  const [fresh, setFresh] = useState<string | undefined>()
  const { schedules } = useSchedules()
  const swapFrom = useRef<Snapshot | null>(null)
  const empty = chatsLoaded && rows.length === 0 && !q.trim() // the menu is then as low as what it holds
  useHeadMenu(empty ? 'chats-none' : 'chats', open)
  const popEl = () => document.querySelector<HTMLElement>('.ap-chats-pop[data-popover-open]')
  const swap = useCallback((next: FormAsk | null, saved?: string) => { swapFrom.current = snapshot(popEl()); setFresh(saved); setForm(next) }, [])
  useLayoutEffect(() => { if (swapFrom.current) reshape(popEl(), swapFrom.current); swapFrom.current = null }, [form])
  const close = () => { setOpen(false); window.setTimeout(() => { setForm(null); setFresh(undefined) }, LEAVE_MS + 40) } // the form leaves with the menu, then the list is back for next time
  const editing = form && form.id ? schedules.find((x) => x.id === form.id) : undefined
  const back = useCallback((saved?: string) => swap(null, saved), [swap])

  return (
    <span className="ap-chip-wrap">
      <button ref={trigger} type="button" className="ap-icon-btn ap-chats-btn" aria-label={tr("pn.au.yourChats")} title={needs > 0 ? tr("pn.chats.needYou", { needs }) : tr("pn.au.yourChats")} aria-haspopup="dialog" aria-expanded={open} {...pressOpens(() => setOpen(o => !o))}>
        <History size={20} />{needsElsewhere && <span className="ap-chats-btn__dot" aria-hidden="true" />}
      </button>
      <Popover closeOnQuestion open={open} onClose={close} triggerRef={trigger} side="bottom" align="end" className={'au-top ap-chats-pop' + (empty ? ' ap-chats-pop--none' : '')} label={tr("agent.chats.section")}>
        {form && (!form.id || editing) ? <div className="ap-chats-list ap-schedform-wrap" key="schedule-form">
          <Head title={editorTitle(editing)} back={tr('mm.back')} onBack={() => back()} />
          <ScheduleEditor key={form.id ?? 'new'} schedule={editing} askDelete={form.askDelete === true} onDone={back} onBack={back} />
        </div> : <>
        <label className="ap-search"><Search size={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={tr("pn.chats.AllChats.searchChats")} aria-label={tr("pn.chats.AllChats.searchChats")} autoFocus data-first-focus="" /></label>
        <div className="ap-chats-seg"><Segmented label={tr("usage.show")} value={tab} options={[['chats', tr("agent.chats.section")], ['scheduled', tr("agent.chats.scheduled")]] as const} onChange={setTab} /></div>
        {/* S8: the search and the tabs stay put, the list scrolls (fading into the menu at the side that has more), and the foot rows stay in reach: the browser's popup layout (fixed search, scroll region, fixed footer) */}
        {tab === 'scheduled' ? <div className="ap-chats-list ap-swap" key="scheduled"><ScheduledList onClose={close} onForm={swap} fresh={fresh} /></div> : (
          <>
            <div className="ap-chats-list ap-swap" key="chats">
              <ChatsList rows={rows} hits={hits} onPicked={close} />
              {rows.length === 0 && !chatsLoaded && !q.trim() ? <ListLoading text={tr("pn.chats.ScheduledList.loading")} gate={chatsGate} shape="chats" rows={5} /> : rows.length === 0 && (q.trim() ? <EmptyNote icon={Search} title={tr("pn.chats.AllChats.noChatsMatch", { trim: q.trim() })} line={tr("bt.nomatchTry")} /> : <EmptyNote icon={MessageSquare} title={tr("pn.chats.AllChats.noChatsYet")} line={tr("pn.chats.AllChats.askAciraFromAnyNew")} />)}
            </div>
            <div className="ap-chats-foot">
              <button type="button" className="acira-menu-row" data-testid="chats-new" onClick={() => { close(); newChat() }}><Plus size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("agent.chats.newChat")}</span><span /></button>
              {live >= 2 && <button type="button" className="acira-menu-row ap-btn--stop" onClick={() => void stopAllChats()}><Square size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("pn.chats.ChatsPopover.stopAll")}</span><kbd className="ap-chats-kbd">{tr("pn.chats.ChatsPopover.ctrlShift")}</kbd></button>}
              <button type="button" className="acira-menu-row" data-testid="chats-all" onClick={() => { close(); showAllChats() }}><LineIcon name="sidebar" size={16} className="acira-menu-icon ap-icon" /><span className="acira-menu-title">{tr("agent.chats.allChats")}</span><span /></button>
            </div>
          </>
        )}
        </>}
      </Popover>
    </span>
  )
}
