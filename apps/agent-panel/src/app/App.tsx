// SPDX-License-Identifier: AGPL-3.0-only
// Panel shell: header (+ New / Chats / More / close), chat (always mounted), the Activity, Replay and Shortcuts sheets that slide over
// it, toast host. Settings is the browser's own Settings › Acira page (98 D13); over it this view draws only that page's rows.
// Nothing here holds keys or authority: it renders what main sends.
import { CircleHelp, Download, Ellipsis, Globe, Info, Keyboard, ListChecks, Maximize2, Minimize2, KeyRound, FileText, Pencil, Plus, Scale, Settings, Trash2, X } from '@/ui/icons'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChatView, forgetStarters, primeStarters } from '../chat/ChatView'
import { ChatsButton, deleteChat } from '../chats/ChatsPopover'
import { ChatsColumn, ChatsColumnToggle } from '../chats/ChatsColumn'
import { forkChat } from '../chats/fork'
import { LineIcon } from '@browser/components/LineIcon'
import { headName, humanTitle } from '../chats/humanTitle'
import { GlobalBanner } from '../chats/GlobalBanner'
import { NeedsYouBanner, openChatAtCard } from '../chats/NeedsYouBanner'
import { markBroughtForward } from '../chat/WaitingNote'
import { leaveAllChats, useAllChats } from '../chats/rowWords'
import { ipc, type ShellInfo } from '../ipc/client'
import { saveEvidence } from '../run/audit'
import { IconButton, Item } from '@browser/features/agent-ui/Parts'
import { LEAVE_MS, closeInto, growFrom, openFrom, placeTop, shrinkInto } from '../ui/topMenu'
import { EZ, moves, pace, rectOf } from '@browser/features/agent-ui/motion'
import { AgentLights, type AgentLightState } from '../ui/Lights'
import { Ground } from '../ui/ground/Ground'
import { PaneCover } from '../ui/ground/PaneCover'
import { setPagePicture } from '../ui/ground/pagePicture'
import { useMenuKeys } from '../ui/useMenuKeys'
import { useCloseOnQuestion } from '../ui/useCloseOnQuestion'
import { isMac } from './shortcuts'
import { ActivitySheet } from '../run/ActivitySheet'
import { endLight } from '../run/endState'
import { SubagentSheet } from '../run/SubagentView'
import { useWatchFromRequests } from '../features/activity/useWatchFrom'
import { SettingsSheet } from '../settings/SettingsSheet'
import type { ChatSummary } from '../ipc/types'
import { openAuditChat, openBacktest } from '../features/audit/handoff'
import { listSessions } from '../features/audit/api'
import { NO_FILTERS } from '../features/audit/model'
import { activeTab, appStore, applyTabAddress, closeReplay, loadChats, loadProviders, loadSettings, newChat, offerShieldTarget, openChat, openReplay, openRulesSheet, openSettings, patchPrefs, refreshTabs, showToast, useApp, type ChatPrefs } from '../state/app'
import { ingestEvents, isTerminal, isWaitingOnUser, runsOfChat, runsStore, runWithProposal, useBadgeCounts } from '../state/runs'
import { useStore } from '../state/store'
import { signOutEverywhere } from '../features/account/actions'
import { InsiderLinkDialog, useInsiderAsks } from '../features/account/InsiderLinkDialog'
import { AccountChip } from '../features/account/AccountChip'
import { readGate, useGateSnapshot, useSignInFirst } from '../features/account/gate'
import { shownEmail } from '../features/account/model'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { Announcer } from './Announcer'
import { ScheduleLine } from '../features/schedules/ScheduleLine'
import { scheduleSheetStore } from '../features/schedules/chatSchedules'
import { ScheduleSheet } from '../features/schedules/ScheduleSheet'
import { MessageContextMenu } from './MessageContextMenu'
import { openShortcuts, ShortcutsSheet } from './ShortcutsSheet'
import { RulesSheet } from '../features/rules/RulesSheet'
import { surfaceArrives, surfaceIsMoving, surfaceLeaves } from '../chat/surfaceGlide'
import { tr, useTr } from '../ui/tr'
import { useSheetFocus } from '../ui/useSheetFocus'
import { usePresence } from '../ui/usePresence'
import { ToastCard, useLifts, useToastStack } from '../ui/motion/d-toast-stack'
import { TipHost } from '../ui/motion/d-tip-host'
import { applyAppearance, groundColor, surfaceChanged } from '../ui/tokens'
import { LARGE_CLOSED_EVENT } from '../approvals/lightboxOpen'
import { getRegistry } from './registry'
import { installAnswerTracking } from './answers'
import { installKeyboard } from './keyboard'
import { installFinishedWatcher, setPanelOpen, unreadFinishedChats } from '../state/finished'
import { arrivalOf } from '../state/landing'
import { forgetQueue, installQueuePersistence } from '../state/queue'
import { isDeleted, loadMarks, noteDeleted } from '../chats/marks'
import { forgetRecorded } from '../features/replay/useRecorded'
import { CONNECTIONS_CHANGED } from '../features/model/connectionsEvent'
import { setGuardAway } from '../state/guardLink'
import { ENT_CHANGED } from '../features/enterprise/PausedBar'
import { draftTitles } from '../state/draftTitle'
import { pressOpens } from '../ui/pressOpens'
import { headFlags, useCovered, useHeadMenu } from '../ui/stepBack'
import { syncHoles } from '../ui/holeUnder'
import { useFlagOn } from '../ui/stateFlags'
import { useOutsideDismiss } from '../ui/dismiss'

/** The chat's title as the person reads it (the first words they typed, a pasted address as its host), or null for a new chat. */
function useChatTitle(): string | null {
  const sent = useStore(draftTitles, d => d)
  return useApp(s => { const c = s.chats.find(x => x.id === s.chatId); return c?.title && c.title !== tr("agent.chats.newChat") ? humanTitle(c.title) : sent[s.chatId] ? humanTitle(sent[s.chatId]!) : null })
}

/** 96 §4.2: the web tab a live run of the chat on screen is driving (the site to show beside the chat), or undefined. */
function useDrivenTab(): string | undefined {
  const runs = useStore(runsStore, s => s.runs)
  return useApp(s => s.tabs.find(t => t.claim?.runId && /^https?:/i.test(t.url) && runs[t.claim.runId]?.chatId === s.chatId && !isTerminal(runs[t.claim.runId]!.state))?.tabId)
}

/** Strawberry's side by side, in the browser's own split view: the site opens beside the chat by itself once per run when the window is wide
 *  enough; "Show chat only" / "Show side by side" switch it. Narrow windows keep the live tab card in the thread. */
export function SideBySide() {
  const split = useApp(s => s.split === true)
  const driven = useDrivenTab()
  const offered = useRef(new Set<string>())
  const [tooNarrow, setTooNarrow] = useState(false) // every hook BEFORE the early return below (React #310 otherwise)
  useEffect(() => {
    if (!driven || split || offered.current.has(driven) || window.innerWidth < 1000) return
    offered.current.add(driven)
    void ipc().invoke('shell.expand', { sideBySide: driven }).catch(() => undefined)
  }, [driven, split])
  if (!split && !driven) return null
  // SPL-3: one icon button with its tooltip, no text link; the split's own ribbon names both panes
  const label = split ? tr("pn.app.showChatOnly") : tr("pn.app.showSideBySide")
  return <button type="button" className="ap-icon-btn ap-pagehead__split" aria-label={label} aria-pressed={split} title={split ? tr("pn.app.showChatOnlyCloseThe") : tooNarrow ? tr("pn.app.theWindowIsTooNarrow2") : tr("pn.app.showSideBySideThe")} onClick={() => {
    void ipc().invoke<unknown>('shell.expand', split ? { chatOnly: true } : { sideBySide: driven, user: true }).then(r => {
      // SIDE-4: main refuses a split that would leave the chat under 400px; say so instead of looking dead
      if (!split && (r === false || (typeof r === 'object' && r !== null && (r as { ok?: boolean }).ok === false))) { setTooNarrow(true); showToast(tr("pn.app.theWindowIsTooNarrow")) } else setTooNarrow(false)
    }).catch(() => undefined)
  }}>{split ? <Maximize2 size={16} /> : <Globe size={16} />}</button>
}

/** 24 Dec 2026: the first message names the chat: the new name comes up where "New chat" stood instead of being swapped in one frame. Another chat's name is simply there (a swap of chats is a cut). */
function useNameTurns(name: React.RefObject<HTMLElement | null>, chatId: string, title: string | null | undefined): void {
  const was = useRef({ chatId, title })
  useLayoutEffect(() => {
    const before = was.current; was.current = { chatId, title }
    if (before.chatId !== chatId || before.title === title || !moves()) return
    name.current?.animate([{ opacity: 0, transform: 'translateY(6px)', filter: 'blur(4px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: 300 * pace(), easing: EZ })
  }, [name, chatId, title])
}

/** The run state for assistive tech only (98 D21: no state words in the head; the lights on the tab, the toolbar and the thread say it). */
function HeaderLive() {
  const { running, needsYou } = useBadgeCounts()
  if (running === 0) return null
  return <span className="ap-sr-only ap-header__live" role="status" aria-live="polite" aria-label={needsYou > 0 ? tr("pn.app.liveNeedsYou", { count: needsYou }) : tr("pn.app.liveRunning", { count: running })}>{needsYou > 0 ? tr("pn.app.liveNeedsYou", { count: needsYou }) : tr("pn.app.liveRunning", { count: running })}</span>
}

/** CHT-4: the chat's name in the header turns into a field; Enter saves, Esc leaves it (the same `chats.rename` the chats list uses). */
function RenameTitle({ chatId, title, onDone }: { chatId: string; title: string; onDone: () => void }) {
  const [text, setText] = useState(title)
  const done = useRef(false)
  const save = () => {
    if (done.current) return
    done.current = true
    const next = text.replace(/\s+/g, ' ').trim().slice(0, 120)
    onDone()
    if (next && next !== title) void ipc().invoke('chats.rename', { chatId, title: next }).then(loadChats, () => undefined)
  }
  return <input className="ap-input ap-pagehead__rename" dir="auto" aria-label={tr("pn.app.renameThisChat")} autoFocus maxLength={120} value={text} onChange={e => setText(e.target.value)} onBlur={save}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); save() } else if (e.key === 'Escape') { e.preventDefault(); done.current = true; onDone() } }} />
}

function Header() {
  const surface = useApp(s => s.surface)
  const split = useApp(s => s.split === true)
  const title = useChatTitle()
  const chatId = useApp(s => s.chatId)
  const chat = useApp(s => s.chats.find(c => c.id === s.chatId))
  const [renaming, setRenaming] = useState(false)
  const { running } = useBadgeCounts()
  // 96 §2.3: "Open as page" moves the chat to a chat page tab; on the chat page, "Open beside pages" brings it back beside the last page.
  const toggleExpand = () => { surfaceLeaves(); void ipc().invoke('shell.expand', surface !== 'page').catch(() => undefined) }
  const page = surface === 'page'
  const sign = useHeadSign()
  const close = () => {
    const s = appStore.get()
    const live = running > 0
    if (live && !s.closeToastShown) {
      appStore.set(x => ({ ...x, closeToastShown: true }))
      // 98 D24: there is no Stop in the toolbar any more; Stop lives on the agent's tab (presence menu, pill) and in Ctrl+Shift+.
      showToast(tr("pn.app.aciraKeepsWorkingStopIt")) // 14.12 clarity (H31): the agent is the doer, whichever AI is connected
      setTimeout(() => void ipc().invoke('shell.close').catch(() => undefined), 1600)
      return
    }
    void ipc().invoke('shell.close').catch(() => undefined)
  }
  const name = useRef<HTMLButtonElement>(null); useNameTurns(name, chatId, title)
  const full = page ? tr("pn.app.moveToTheSidePanel") : tr("pn.app.openAsPage")
  return (
    <header className={page ? 'ap-header ap-pagehead' : 'ap-header'} data-split={page && split ? true : undefined} aria-label={page ? title ?? tr("agent.chats.newChat") : undefined}>
      {/* 21 Dec 2026: the sign says what this chat is doing, its name beside it; the clock = your chats and New chat, the dots = this chat, the arrows = full screen and back */}
      {page && <ChatsColumnToggle where="page" />}
      <AgentLights state={sign} size={22} />
      {renaming ? <RenameTitle chatId={chatId} title={title ?? ''} onDone={() => setRenaming(false)} /> : <button ref={name} type="button" className="ap-head__name" dir="auto" title={title ?? undefined} aria-haspopup="dialog" aria-label={`${title ?? tr("agent.chats.newChat")}. ${tr("pn.au.yourChats")}`} onClick={e => document.querySelector<HTMLButtonElement>('.ap-chats-btn')?.click() /* UX audit: as in 14.11 the chat's name opens your chats */}>{title ? headName(title) : tr("agent.chats.newChat")}</button>}
      <HeaderLive />
      <nav className="ap-header__nav" aria-label={page ? tr("al.f.chat") : tr("pn.app.panel")}>
        {page && <SideBySide />}
        {/* UX audit (22 Dec 2026): New chat is one press, as in 14.11, side panel and full screen */}
        <IconButton icon="plus" className="ap-head__new" data-testid="header-new-chat" aria-label={tr("agent.chats.newChat")} title={tr("agent.chats.newChat")} onClick={() => newChat()} />
        <ChatsButton />
        <AccountChip onSignIn={() => openSettings('plan')} onSettings={() => openSettings('plan')} />
        <HeaderMore expanded={page} onToggleExpand={toggleExpand} chat={chat} onRename={() => setRenaming(true)} />
        <IconButton icon="full" aria-label={full} title={full} onClick={toggleExpand} />
        {!page && <button type="button" className="ap-icon-btn" aria-label={tr("pn.app.closePanel")} title={tr("pn.app.closePanel")} onClick={close}><X size={20} /></button>}
      </nav>
    </header>
  )
}

/** What this chat is doing, for the sign in the head: it needs the person, they have the page, it works, it finished, or it rests. */
function useHeadSign(): AgentLightState {
  const chatId = useApp(s => s.chatId)
  return useStore(runsStore, s => {
    const run = runsOfChat(s, chatId).at(-1)
    if (!run) return 'rest'
    if (isTerminal(run.state)) return runWithProposal(s, chatId) ? 'needs' : endLight(run) // an offer that waits for an answer stands in the box: not done yet
    if (run.state === 'user_control') return run.takeover?.state === 'requested' ? 'needs' : 'paused' // it asks for the person (a sign-in, a code), or the person took the tab themselves
    if (run.state === 'awaiting_rules' || run.state === 'planning') return 'preparing'
    return isWaitingOnUser(run) ? 'needs' : 'working'
  })
}

/** The header's … menu (90 §13; KBD-3, CHT-4): the chat's own rows (Rename, Export, Delete) then Settings, Keyboard shortcuts, the move between the
 *  page and the side panel, Help. A real menu: the first row takes focus, Up / Down / Home / End walk it, Esc closes it and focus goes back to
 *  the button. Its rows stay mounted (CSS hides them until the menu opens). Rename / Export / Delete are offered only for a chat that exists. */
/** The Backtest row: this chat's sessions (found through the Audit log's own Chat filter) picked, as "Backtest this session" does; none found: the page opens as it is. */
async function openChatBacktest(chatId?: string): Promise<void> {
  let runIds: string[] = []
  if (chatId) {
    try { runIds = (await listSessions({ query: '', filters: { ...NO_FILTERS, chats: [chatId] } })).sessions.map((s) => s.runId) } catch { /* the page opens with nothing picked */ }
  }
  await openBacktest({ runIds })
}

/** 14.10: the key a menu row names: on a Mac the panel's keys are Command (keyboard.ts takes ctrlKey or metaKey; the shortcuts sheet says Cmd), so the row says Cmd, not Ctrl / Strg. */
const modKey = (words: string, key: string): string => (isMac() ? `Cmd ${key}` : words)

export function HeaderMore({ expanded, onToggleExpand, chat, onRename }: { expanded: boolean; onToggleExpand: () => void; chat?: ChatSummary; onRename?: () => void }) {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  // opened again (also while it is still leaving): the delete question is taken back in the same render, so "Delete for good" is never armed on a fresh open
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) { setWasOpen(open); if (open) setConfirm(false) }
  const root = useRef<HTMLSpanElement>(null), shown = usePresence(open, LEAVE_MS)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useMenuKeys(menu, open, trigger)
  // 14.10: it drops down over the chat, so like the chats picker and the composer's menus (ASK7) it closes when a new question arrives; focus goes back to its button
  useCloseOnQuestion(open, () => setOpen(false))
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen(false) } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  useOutsideDismiss(open, root, () => setOpen(false)) // B15: a touch or a pen closes it at its tap, not while it may be scrolling
  // REVIEW LOGIC L6: the delete question is taken back only once the menu is gone (while it leaves it keeps "Delete for good", as it had)
  useEffect(() => { if (!shown.mounted) setConfirm(false) }, [shown.mounted])
  // it grows out of its button and goes back into it (ui/topMenu.ts)
  useLayoutEffect(() => { if (open) { placeTop(menu.current, trigger.current); growFrom(menu.current, trigger.current) } else if (shown.closing) shrinkInto(menu.current, trigger.current) }, [open])
  useHeadMenu('menu', open)
  const pick = (run: () => void) => () => { setOpen(false); run() }
  const mine = !!chat && chat.readOnly !== true
  const t = useTr()
  const chatId = useApp(s => s.chatId)
  // ACCT2: signed out, only what works signed out is listed (Rules, Audit log, Backtest, Passwords need the account) plus "Sign in"; signed in, the last item is "Sign out" under the account's e-mail
  const signedOut = useSignInFirst()
  const account = useGateSnapshot()?.account
  const signOut = () => { void signOutEverywhere() }
  const remove = () => {
    if (!chat) return
    if (!confirm) { setConfirm(true); return }
    setOpen(false)
    deleteChat(chat.id) // problem 2: the header's Delete leaves like the row's (ChatsPopover): hidden and forgotten at once, the fresh chat in the same moment, never waiting for the core's answer
  }
  return (
    <span ref={root} className="ap-chip-wrap ap-hmore">
      <button ref={trigger} type="button" className="ap-icon-btn" aria-label={tr("pn.app.moreOptions")} title={tr("pn.app.more")} aria-haspopup="menu" aria-expanded={open} {...pressOpens(() => setOpen(o => !o))}><Ellipsis size={20} /></button>
      <div ref={menu} className="au-top ap-hmore__menu" data-open={shown.mounted || undefined} inert={shown.closing || undefined} role="menu" aria-label={tr("pn.app.moreOptions")}><div className="au-top__in">
        {mine && onRename && <Item role="menuitem" aria-label={tr("pn.app.renameChat")} onClick={pick(onRename)} icon={<Pencil size={20} />}>{tr("acirasidebar.splitRename")}</Item>}
        {mine && <Item role="menuitem" aria-label={tr("agent.chats.fork")} title={tr("pn.app.aNewChatWithThis")} onClick={pick(() => void forkChat(chat.id))} icon={<LineIcon name="fork" size={20} />}>{tr("agent.chats.fork")}</Item>}
        {/* R101 W-RULES B: this chat's Rules (the sheet over the chat); not for an imported, read-only chat */}
        {!signedOut && chat?.readOnly !== true && <Item role="menuitem" aria-label={t('rs.button')} data-testid="menu-rules" onClick={pick(() => openRulesSheet(chatId))} icon={<ListChecks size={20} />}>{t('rs.title')}</Item>}
        {/* the chat's own history: its sessions in the Audit log, and the Backtest page with them picked (no run yet: the pages open unfiltered) */}
        {!signedOut && <Item role="menuitem" aria-label={tr("aciraSettings.auditlog")} data-testid="menu-auditlog" onClick={pick(() => void (chat ? openAuditChat(chat.id) : openSettings('auditlog')))} icon={<FileText size={20} />}>{tr("aciraSettings.auditlog")}</Item>}
        {!signedOut && <Item role="menuitem" aria-label={tr("aciraSettings.backtest")} data-testid="menu-backtest" onClick={pick(() => void openChatBacktest(chat?.id))} icon={<Scale size={20} />}>{tr("aciraSettings.backtest")}</Item>}
        {!signedOut && mine && chat.runId && <Item role="menuitem" aria-label={tr("agent.chats.export")} onClick={pick(() => void saveEvidence(chat.runId!))} icon={<Download size={20} />}>{tr("shortcuts.export")}</Item>}
        {mine && <Item role="menuitem" aria-label={confirm ? tr("pn.app.deleteThisChatForGood") : tr("pn.app.deleteChat")} data-danger={confirm || undefined} onClick={remove} icon={<Trash2 size={20} />}>{confirm ? tr("pn.app.deleteForGood") : tr("agent.chats.delete")}</Item>}
        {mine && <div className="au-top__sep" role="separator" />}
        <Item role="menuitem" aria-label={tr("browsermenu.settings")} onClick={pick(() => openSettings())} icon={<Settings size={20} />}>{tr("browsermenu.settings")}</Item>
        {!signedOut && <Item role="menuitem" aria-label={tr("aciraSettings.vault")} data-testid="menu-vault" onClick={pick(() => openSettings('vault'))} icon={<KeyRound size={20} />}>{tr("aciraSettings.vault")}</Item>}
        <Item role="menuitem" aria-label={tr("nativeCore.keyboardShortcuts")} onClick={pick(openShortcuts)} icon={<Keyboard size={20} />} value={<kbd className="ap-chats-kbd">{modKey(tr("pn.app.ctrl"), '/')}</kbd>}>{tr("nativeCore.keyboardShortcuts")}</Item>
        <Item role="menuitem" aria-label={expanded ? tr("pn.app.moveToTheSidePanel") : tr("pn.app.openAsPage")} onClick={pick(onToggleExpand)} icon={expanded ? <Minimize2 size={20} /> : <Maximize2 size={20} />}>{expanded ? tr("pn.app.moveToTheSidePanel") : tr("pn.app.openAsPage")}</Item>
        <Item role="menuitem" aria-label={tr("vpn.control.help")} onClick={pick(() => openSettings('help'))} icon={<CircleHelp size={20} />}>{tr("vpn.control.help")}</Item>
        <div className="au-top__sep" role="separator" />
        {signedOut
          ? <Item role="menuitem" aria-label={tr("websiteauthdialog.signIn")} data-testid="menu-signin" onClick={pick(() => openSettings('plan'))} icon={<KeyRound size={20} />}>{tr("websiteauthdialog.signIn")}</Item>
          : account?.signedIn && <>
            {shownEmail(account) && <div className="ap-menu-note" data-testid="menu-account-email" title={shownEmail(account)}>{shownEmail(account)}</div>}
            <Item role="menuitem" aria-label={tr("pn.account.PlanSection.signOut")} data-testid="menu-signout" onClick={pick(signOut)} icon={<X size={20} />}>{tr("pn.account.PlanSection.signOut")}</Item>
          </>}
      </div></div>
    </span>
  )
}

/** SIDE-6: the side panel's page-side edge is a drag handle, built like the browser's own sidebar resize handle (an 8px strip with a 1px line that
 *  shows on hover and takes the ring while dragging, role separator, arrows step, Home / End the two ends, Enter or a double-click the standard width).
 *  Main owns the width (320-720) and answers with the width it applied: while dragging it is previewed ({commit:false}), on release saved ({commit:true}).
 *  The pointer is read in screen coordinates, because the view itself resizes under it while it drags. */
export const SIDE_WIDTH = { min: 320, max: 720, standard: 480, step: 24 }
export function SideResizeHandle() {
  const [width, setWidth] = useState(() => Math.round(window.innerWidth))
  const drag = useRef<{ screenX: number; width: number; px: number; frame?: number } | null>(null)
  useEffect(() => { const on = () => setWidth(Math.round(window.innerWidth)); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on) }, [])
  const send = (px: number, commit: boolean) => {
    void ipc().invoke<{ ok?: boolean; width?: number } | undefined>('shell.expand', { sideWidth: Math.round(px), commit }).then(r => { if (r && typeof r.width === 'number' && r.width > 0) setWidth(r.width) }).catch(() => undefined)
  }
  const end = () => {
    const d = drag.current
    if (!d) return
    drag.current = null
    if (d.frame) cancelAnimationFrame(d.frame)
    delete document.documentElement.dataset.sideResizing
    send(d.px, true)
  }
  const to = (px: number) => send(Math.max(SIDE_WIDTH.min, Math.min(SIDE_WIDTH.max, px)), true)
  return (
    <div className="ap-resize" role="separator" aria-orientation="vertical" aria-label={tr("pn.app.resizeTheSidePanel")} aria-valuemin={SIDE_WIDTH.min} aria-valuemax={SIDE_WIDTH.max} aria-valuenow={width}
      tabIndex={0} title={tr("pn.app.dragToResizeDoubleClick")}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { screenX: e.screenX, width: window.innerWidth, px: window.innerWidth }
        document.documentElement.dataset.sideResizing = ''
      }}
      onPointerMove={e => {
        const d = drag.current
        if (!d) return
        d.px = d.width + (d.screenX - e.screenX) // dragging left widens a panel on the right
        if (!d.frame) { const frame = requestAnimationFrame(() => { d.frame = undefined; if (drag.current === d) send(d.px, false) }); if (d.frame === undefined && frame) d.frame = frame }
      }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onDoubleClick={() => to(SIDE_WIDTH.standard)}
      onKeyDown={e => {
        const now = Math.round(window.innerWidth)
        const next = e.key === 'ArrowLeft' ? now + SIDE_WIDTH.step : e.key === 'ArrowRight' ? now - SIDE_WIDTH.step : e.key === 'Home' ? SIDE_WIDTH.min : e.key === 'End' ? SIDE_WIDTH.max : e.key === 'Enter' ? SIDE_WIDTH.standard : null
        if (next === null) return
        e.preventDefault()
        to(next)
      }} />
  )
}

/** The strip a new chat keeps free over the dock for the notice; 0 where the notice fits between its words and the dock as they stand, in the middle of what is free. Reckoned from the free space and the words' own height,
 *  so it says the same once they have gone up for it. Never more than is free (32 is the start's own air, above and below): a strip that made the start scroll brought a scrollbar with it, and the words went 5 px aside. */
export const stripForNotice = ({ top, dock, words, notice }: { top: number; dock: number; words: number; notice: number }): number => {
  const free = dock - top - words
  if (free / 2 >= notice + 16) return 0
  return free - 32 >= notice ? Math.min(notice + 8, Math.floor(free - 32)) : notice + 8 // lower still: the words scroll out from under it
}

function ToastHost() {
  const current = useApp(s => s.toast)
  // R101 G-8: a toast leaves the way it came (the last one stays mounted for its exit)
  const lastToast = useRef(current)
  if (current) lastToast.current = current
  const { mounted, closing } = usePresence(!!current)
  // MOTION-D row 11: older notices stay behind the newest (one stack); the front one is the newest important notice, else the newest
  const { cards, dismissOlder } = useToastStack(current)
  const shown = cards.length ? cards : (!current && mounted && lastToast.current ? [{ toast: lastToast.current, at: 0 }] : [])
  const toast = shown[0]?.toast
  const wrap = useRef<HTMLDivElement>(null)
  useLifts(wrap, shown.map(c => c.toast.id).join())
  // LAY-4: the toast sits just above the dock (status line, card, composer), never on the composer: measured when it appears and on resize
  // UX pass FD (U1-22): and centred on the conversation column (the dock's own box, not the whole view: the chats column or a split pane is not part of it). The dock can arrive after
  // the toast (a chat that is still being drawn) and is moved by its entry animation, so it is looked for again as the page changes and measured again once it has settled.
  useLayoutEffect(() => {
    if (!toast) return
    const place = () => {
      const r = document.querySelector('.ap-dock')?.getBoundingClientRect()
      const style = wrap.current?.style
      if (!style) return
      // R101 W (founder: nothing overlaps text): it has its own strip above the dock (--ap-toast-reserve, page.css). Over a thread the thread ends above that strip; on a new chat, whose question and
      // suggestions stand in the middle of what is free, they go up for it only where it would come closer to them than 8 px (24 Dec: it used to hang over the question there, as if it were its first line).
      const high = (wrap.current?.firstElementChild as HTMLElement | null)?.getBoundingClientRect().height ?? 0
      style.setProperty('--ap-toast-bottom', `${r ? Math.max(20, Math.round(window.innerHeight - r.top + 8)) : 20}px`)
      if (r && r.width > 0) { style.setProperty('--ap-toast-left', `${Math.round(r.left) + 16}px`); style.setProperty('--ap-toast-right', `${Math.round(window.innerWidth - r.right) + 16}px`) }
      const root = document.documentElement, messages = document.querySelector<HTMLElement>('.ap-messages'), card = wrap.current?.firstElementChild as HTMLElement | null
      const chat = document.querySelector('.ap-chat[data-empty]'), start = chat?.querySelector('.ap-start'), first = start?.firstElementChild?.getBoundingClientRect(), last = start?.lastElementChild?.getBoundingClientRect()
      const strip = chat && r && first && last ? stripForNotice({ top: chat.getBoundingClientRect().top, dock: r.top, words: last.bottom - first.top, notice: high }) : messages ? Math.round(high) + 8 : 0
      if (!card || !strip) { root.style.removeProperty('--ap-toast-reserve'); delete root.dataset.toast }
      else {
        root.style.setProperty('--ap-toast-reserve', `${strip}px`)
        root.dataset.toast = ''
      }
      // no words lie under it there, so it can be the box's own glass (look.css); over a start that has to scroll under it, a page of settings, a sheet or a drawer it keeps its solid ground
      const clear = chat && r && first && last ? wordsStayClear({ top: chat.getBoundingClientRect().top, dock: r.top, words: last.bottom - first.top, notice: high }) : !!messages
      wrap.current!.toggleAttribute('data-clear', !!card && clear && !document.querySelector('.ap-settings, .ap-sheet, .ap-activity__drawer'))
      // ... and over a PAGE of Settings (25 Dec) nothing moves away for it either: it says so on its wrap, and the page's list is cut in its shape while it stands (ui/holeUnder.ts, as the thread is under
      // the answer's menu; look.css gives it the glass only with that helper's mark). Under a sheet or the drawer over the page, and in a stack: no mark, the solid plate.
      wrap.current!.toggleAttribute('data-page', !!card && !messages && !!document.querySelector('.ap-settings--embedded .bs-main') && !document.querySelector('.ap-sheet, .ap-activity__drawer'))
      syncHoles()
    }
    const watch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : undefined
    let watched: Element | null = null
    // sweep 99: the dock grows or shrinks while a toast is up (an approval card replaces the composer after a Stop): follow it, so the toast never sits on the card
    const find = () => { const dock = document.querySelector('.ap-dock'); if (dock !== watched) { if (watched) watch?.unobserve(watched); watched = dock; if (dock) watch?.observe(dock) } place() }
    let frame = 0
    const mutations = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(find) }) : undefined
    mutations?.observe(document.body, { childList: true, subtree: true })
    find()
    { const card = wrap.current?.firstElementChild; if (card) watch?.observe(card) } // the notice wraps to 2 to 4 lines: the room it takes is measured again when its height changes
    const later = [150, 450, 900].map(ms => window.setTimeout(find, ms))
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('resize', place); watch?.disconnect(); mutations?.disconnect(); cancelAnimationFrame(frame); later.forEach(window.clearTimeout); document.documentElement.style.removeProperty('--ap-toast-reserve'); delete document.documentElement.dataset.toast }
  }, [toast?.id])
  if (!toast) return null
  return (
    // The browser's toast card (B/styles/transient.css .t-toast): text on the card's surface, one text action.
    <div ref={wrap} className="ap-toast-wrap" data-stack={shown.length > 1 || undefined}>
      {shown.map((c, depth) => {
        const closeIt = () => { if (c.toast.id === current?.id) appStore.set(s => ({ ...s, toast: undefined })); else dismissOlder(c.toast.id) }
        return <ToastCard key={c.toast.id} toast={c.toast} depth={depth} lift={0} front={depth === 0} closing={depth === 0 && !current && !!closing} onClose={closeIt} onAction={() => { c.toast.action?.run(); closeIt() }} />
      })}
    </div>
  )
}

/** Is there room for the notice between a new chat's words and the dock, once they have gone up for it (stripForNotice), so that no word ever lies under it? */
export const wordsStayClear = ({ top, dock, words, notice }: { top: number; dock: number; words: number; notice: number }): boolean => dock - top - words - 32 >= notice

function ActivityGate() {
  const runId = useApp(s => s.activityRunId)
  // review C3: the sheet stays (showing the run it showed) while it goes back into the key that opened it
  const shown = usePresence(!!runId, LEAVE_MS)
  const last = useRef(runId)
  if (runId) last.current = runId
  return shown.mounted && last.current ? <ErrorBoundary label={tr("aciraSettings.activity")} message="activity" fill><ActivitySheet runId={last.current} closing={shown.closing} /></ErrorBoundary> : null
}

function ReplayFrame({ runId, View, closing = false }: { runId: string; View: NonNullable<ReturnType<typeof getRegistry>['ReplayView']>; closing?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const [moved, setMoved] = useState(false)
  // review D14: the replay comes out of the key that opened it (Watch replay, Replay) and goes back into it (ui/topMenu.ts openFrom / closeInto); with that key gone it fades
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  const openerRect = () => (opener?.isConnected && opener.getClientRects().length ? rectOf(opener) : null)
  useLayoutEffect(() => { openFrom(root.current, openerRect()) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (closing) closeInto(root.current, openerRect()) }, [closing]) // eslint-disable-line react-hooks/exhaustive-deps
  useSheetFocus(root)
  useFlagOn(root, '.ap-app', 'data-replay', true) // build 37: the replay is up (features/replay/replay.css); it was .ap-app:has(.ap-sheet.ap-replay-sheet)
  // 96 §4.8 (H3): the replay is a page, not a sheet over the rail: beside a site, Watch replay takes the chat to its chat page (the tab it already has, else a new one)
  // REP-7: it says so (the browser's toast card), and offers the way back to the site the person was on beside the chat (Open beside pages; the replay closes first so it does not follow)
  useEffect(() => {
    if (appStore.get().surface !== 'side') return
    void ipc().invoke('shell.expand', true).catch(() => undefined)
    setMoved(true) // S-20: a plain line under the replay's header (never a toast over the steps)
  }, [runId])
  const movedNote = moved ? { text: tr("pn.app.openedInANewTab"), actionLabel: tr("pn.app.backToThePageYou"), onAction: () => { closeReplay(); void ipc().invoke('shell.expand', false).catch(() => undefined) } } : undefined
  return (
    // a class, not the label: the label is translated, and the sheet must be the same sheet in every language (review D14)
    <div ref={root} className="ap-sheet ap-replay-sheet" role="dialog" aria-label={tr("pn.app.replay")} tabIndex={-1} inert={closing || undefined}>
      <ErrorBoundary label={tr("pn.app.theReplay")} message="replay" fill><View runId={runId} onClose={closeReplay} movedNote={movedNote} /></ErrorBoundary>
    </div>
  )
}

function ReplaySheet() {
  useWatchFromRequests() // Activity's "Watch from here" (another surface) asked for a replay of one of this chat's runs
  const runId = useApp(s => s.replayRunId)
  const owner = useApp(s => s.replayChatId)
  const chatId = useApp(s => s.chatId)
  const stale = !!runId && !!owner && owner !== chatId // SIMPLE1 item 9: a replay belongs to the chat it was opened from; another chat on screen closes it (it never covers a new chat's composer)
  useEffect(() => { if (stale) closeReplay() }, [stale])
  const View = getRegistry().ReplayView
  const open = !!runId && !!View && !stale
  const shown = usePresence(open, LEAVE_MS)
  const last = useRef(runId)
  if (open) last.current = runId
  if (!shown.mounted || !last.current || !View) return null
  return <ReplayFrame key={last.current} runId={last.current} View={View} closing={shown.closing} />
}

/** How long the chat page keeps `data-entering` after it arrives: the longest arrival motion (Formation ~740ms, the box plate's
 *  900 + 120ms) at the motion speed the browser set, plus a frame. */
function enteringMs(): number {
  const raw = (document.getElementById('root') ?? document.documentElement).style.getPropertyValue('--motion-scale')
  const scale = Number.parseFloat(raw)
  return Math.round(1020 * (Number.isFinite(scale) && scale >= 0 ? scale : 1)) + 60
}

/** an earlier pass: index.html keeps the page unpainted (data-look="pending") until the browser's own look has been applied: the first frame the view presents is the real one, never the boot default. */
function revealLook(): void {
  document.documentElement.removeAttribute('data-look')
}

let lastGround: string | undefined
/** 98 D15: tell main the side surface's own colour (the applied `--surface`), so the native view never paints a hard-coded one. */
function reportGround(): void {
  const ground = groundColor()
  if (!ground || ground === lastGround) return
  lastGround = ground
  void ipc().invoke('shell.expand', { ground }).catch(() => undefined)
}

/** Wires push events, loads startup data and keeps tab info fresh. */
export function useBootstrap(): void {
  useEffect(() => {
    const client = ipc()
    primeStarters(); const offEvent = client.onEvent(e => {
      // a run the panel already knew (it ran here, or its chat was opened here) did not start somewhere else: the person who left it for a new chat is not pulled back to it (below)
      const knownRun = !!e.runId && !!runsStore.get().runs[e.runId]
      ingestEvents([e])
      const s = appStore.get()
      // A run started from outside the panel (New Tab composer, schedule, external agent): follow it when idle.
      // agent review: the run as it stands after this event decides, not the event: a late "running" of a run that already ended (a chat read, a replay) leaves the run ended and is nothing to follow
      if (e.chatId !== s.chatId && e.type === 'run.state' && !isTerminal(e.state) && !isTerminal(runsStore.get().runs[e.runId]?.state ?? e.state)) {
        // an imported (archived) chat that is being read is content too: a run elsewhere does not pull the person away from it
        const hasContent = Object.values(runsStore.get().runs).some(r => r.chatId === s.chatId) || s.chats.some(c => c.id === s.chatId && c.readOnly === true)
        // 98 D49 (A17): only the side surface follows, and only while it shows nothing; a chat page tab keeps the chat it is bound to
        // "the chat list closed by itself after a chat changed to Needs you" (17 Dec): a run the person left with New chat changed state, the empty panel followed it, its new question closed the
        // list (ASK7) and main put the panel back a second later (a side panel never switches chats by itself). Only a run that starts elsewhere (its first event here) is followed.
        if (s.surface === 'side' && !hasContent && !(s.prefs[s.chatId]?.draft) && !knownRun) openChat(e.chatId)
        void loadChats()
      }
      if (e.type === 'tab.claimed' || e.type === 'tab.released' || e.type === 'tab.working') void refreshTabs()
      if (e.type === 'run.state' && isTerminal(e.state)) void loadChats()
      // CHR-3 (B2): core titles a chat from its first words when its run starts; one list refresh then gives the tab, the address, the split ribbon and the list the real title at send time
      if (e.type === 'run.state' && !isTerminal(e.state) && !appStore.get().chats.some(c => c.id === e.chatId && c.title)) void loadChats()
    })
    const offShell = client.onShell(m => {
      // H3: a replay moving with its chat to the chat page (Watch replay beside a site) stays open when main re-opens that same chat there
      if (m.type === 'open-chat' && m.chatId) { if (isDeleted(m.chatId)) return /* problem 2: a chat deleted here is never shown again, nor its replay */; const s = appStore.get(), keep = s.chatId === m.chatId ? s.replayRunId : undefined; const adopt: Partial<ChatPrefs> = {}; if (m.posture === 'read_only' || m.posture === 'ask_first' || m.posture === 'skip_confirmations') adopt.posture = m.posture; if (typeof m.providerId === 'string' && m.providerId) { adopt.providerId = m.providerId; adopt.modelId = typeof m.model === 'string' && m.model ? m.model : undefined; adopt.effort = typeof m.effort === 'string' && m.effort ? m.effort : undefined } if (Object.keys(adopt).length) patchPrefs(m.chatId, adopt); openChat(m.chatId); if (keep) openReplay(keep); if (m.replay === true && typeof m.runId === 'string' && m.runId) openReplay(m.runId) /* R101 W8: the chat row menu's "Watch replay" from the browser's own doors */ }
      // R101 W8: the browser's own doors (the sidebar's Chats section, the toolbar menu) renamed, pinned, deleted or forked a chat: the lists and marks are read again, and a deleted chat leaves like one deleted here
      else if (m.type === 'chats-changed') { for (const id of Array.isArray(m.deleted) ? m.deleted : []) { if (typeof id !== 'string') continue; const runId = appStore.get().chats.find(c => c.id === id)?.runId; if (runId) forgetRecorded(runId); noteDeleted(id); forgetQueue(id); if (appStore.get().chatId === id) newChat() } void loadChats(); void loadMarks() }
      // UX pass FA (U1-03): the side panel of a tab it was never bound to starts clean ("Ask about this page"), unless the person is in the middle of typing here
      else if (m.type === 'handoff-landed') delete document.documentElement.dataset.landing
      else if (m.type === 'new-chat') { const s = appStore.get(); /* R101 RA-3: the toolbar button said "1 task needs you": on a panel that holds nothing yet it lands ON that chat with its card, not on a fresh conversation that shows the same chat as a row to click (the extra click) */ const arrival = m.force !== true && s.surface === 'side' && !s.prefs[s.chatId]?.draft ? arrivalOf({ current: s.chatId, currentIsEmpty: runsOfChat(runsStore.get(), s.chatId).length === 0 && !s.chats.some(c => c.id === s.chatId), chats: s.chats, runs: runsStore.get(), unread: unreadFinishedChats() }) : undefined /* FIX4: the chat on screen when it is running or ended unseen, else the running one, else the one that ended while the panel was closed (state/landing.ts): never an empty chat over them */; if (arrival === 'stay') { /* it is the one to see */ } else if (arrival) { if (arrival.atCard) openChatAtCard(arrival.chatId); else openChat(arrival.chatId) } else if (m.force === true ? s.chats.some(c => c.id === s.chatId) || runsOfChat(runsStore.get(), s.chatId).length > 0 || !!s.replayRunId : s.surface === 'side' && !s.prefs[s.chatId]?.draft) newChat() /* R101 W8: `force` = the browser's "New chat" doors (the sidebar's +, the toolbar menu): a fresh conversation unless this one already is (it is in no list and has no run yet: nothing was sent), so asking twice changes nothing */ }
      else if (m.type === 'lightbox-closed') window.dispatchEvent(new CustomEvent(LARGE_CLOSED_EVENT)) // 14.11: main's large screenshot view closed
      else if (m.type === 'bottom-clear') { const px = Number(m.value); document.documentElement.style.setProperty('--ap-bottom-clear', `${Number.isFinite(px) && px > 0 ? Math.min(400, Math.round(px)) : 0}px`); requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))) } // (the panel's own toast measures the dock again) // FIX-3: the browser's own toast is over the bottom of this view: the composer rises clear of it
      else if (m.type === 'tab-address') { if (typeof m.tabId === 'string' && typeof m.url === 'string') applyTabAddress(m.tabId, m.url, typeof m.title === 'string' ? m.title : '') /* FOLLOW2: a tab the agent holds committed a new address: the working tab's line follows at once */ }
      else if (m.type === 'split') { document.documentElement.dataset.split = m.value ? 'on' : ''; appStore.set(s => ({ ...s, split: m.value === true })) }
      // 96 §2.1: the chat page (page) or beside a page (side). A chat page tab with a chat shows that chat (main also sends open-chat).
      else if (m.type === 'surface') { leaveAllChats() /* UX pass FA U1-01: All chats is a view the person leaves */; const value = m.value === 'page' ? 'page' : m.value === 'settings' ? 'settings' : 'side'; const root = document.documentElement
        // 96 §4.2: the chat page forms like the New Tab's content (Formation: rise + blur-to-focus, staggered), once per arrival
        // From the New Tab box (from 'box'): the box glided down to the composer's place, so the composer appears there instead of rising in;
        // the flag stays until the box's plate has faded (900 + 120 ms, times the motion speed: page.css), so the two fields never stack
        if (value === 'page' && root.dataset.surface !== 'page') { root.dataset.entering = m.from === 'box' ? 'box' : surfaceIsMoving() ? 'side' : ''; window.setTimeout(() => { delete root.dataset.entering }, enteringMs()); if (m.from === 'box') { root.dataset.landing = ''; window.setTimeout(() => { delete root.dataset.landing }, 2500) /* never held for good: main releases it with 'handoff-landed' */ } }
        const moved = root.dataset.surface !== value; root.dataset.surface = value; if (moved) surfaceChanged(); appStore.set(s => ({ ...s, surface: value, surfaceSection: value === 'settings' && typeof m.section === 'string' ? m.section : undefined, surfaceWords: value === 'settings' && typeof m.section === 'string' && typeof m.title === 'string' ? { section: m.section, title: m.title, lede: typeof m.lede === 'string' ? m.lede : '', anchor: typeof m.anchor === 'string' ? m.anchor : '' } : undefined })) }
      // the browser's first run can connect a model while this page already exists: read providers and settings again on show
      else if (m.type === 'visibility') { setPanelOpen(m.open); if (m.open) void Promise.all([loadProviders(), loadSettings()]) }
      // R101 (D6/C9): an AI sign-in ended or an AI was signed out (maybe on first-run setup, maybe on another window): the chip, the lists and Settings read the same store again, no restart
      else if (m.type === 'connections') { void Promise.all([loadProviders(), loadSettings()]); window.dispatchEvent(new CustomEvent(CONNECTIONS_CHANGED)) }
      // ACCT4: this profile's account changed (signed in or out, plan, allowance): read it again at once. The message carries no account data and only this profile's panels get it.
      else if (m.type === 'account') void readGate()
      else if (m.type === 'guard-link') setGuardAway(m.away === true) // CARD1: state only; it changes the words of a "can't be reached" card, never starts anything
      else if (m.type === 'enterprise') window.dispatchEvent(new Event(ENT_CHANGED)) // ENTERPRISE: the kill switch was pressed (tray, shortcut) or the organisation's policy changed
      else if (m.type === 'context') appStore.set(s => ({ ...s, pageContext: m.value }))
      else if (m.type === 'page-colour') setPagePicture(m.value)
      else if (m.type === 'appearance') { applyAppearance(m.value === 'dark', m.settings); reportGround(); revealLook() }
      else if (m.type === 'focus-composer') { if (!typingInChatsList()) document.querySelector<HTMLTextAreaElement>('.ap-composer__input')?.focus() }
      else if (m.type === 'target') { if (!offerShieldTarget(m.target)) showToast(tr("pn.app.thatElementCannotBeUsed")) }
      // HI-2: this window now shows another browser profile; history, replay and activity belong to the profile, so the panel starts clean on it
      else if (m.type === 'profile') { appStore.set(s => ({ ...s, profileId: typeof m.value === 'string' ? m.value : undefined })); forgetStarters(); primeStarters(); newChat(); closeReplay(); void loadChats() }
      // CH-1: a task typed on the New Tab with no model connected: the model setup is shown (the chat has no model yet) and the request waits in the box
      else if (m.type === 'draft') { const id = newChat(); patchPrefs(id, { draft: String(m.text ?? '').slice(0, 12000), sendWhenConnected: m.reason === 'no-model', ...(m.posture === 'read_only' ? { posture: 'read_only' as const } : {}) }); if (m.reason === 'no-model') showToast(tr("pn.app.connectAnAiModelAnd")) }
    })
    const shellInfo = client.invoke<ShellInfo>('shell.info').then(info => {
      const surface = info?.surface === 'page' ? 'page' : info?.surface === 'settings' && typeof info.surfaceSection === 'string' ? 'settings' : 'side'
      document.documentElement.dataset.surface = surface
      appStore.set(s => ({ ...s, surface, surfaceSection: surface === 'settings' ? info?.surfaceSection : undefined, pageContext: info?.context ?? s.pageContext, ...(typeof info?.profileId === 'string' && info.profileId ? { profileId: info.profileId } : {}) }))
      if (info?.open === false) setPanelOpen(false)
      if (info?.appearance || info?.appearanceSettings) { applyAppearance(info.appearance === 'dark', info.appearanceSettings); reportGround() }
      revealLook() // the browser's answer is in (with or without a look): the page may paint now
    }).catch(() => undefined)
    void Promise.all([loadProviders(), loadSettings(), loadChats(), refreshTabs(), shellInfo]).then(() => {
      // Reopened mid-task (the panel was closed, or main started a run): land on the chat that needs the person, else a live one.
      // 98 D49 (A18): only beside a page, never on a chat page tab (it shows the chat it is bound to; main sends open-chat for it)
      const st = appStore.get()
      if (st.surface !== 'side') return
      const live = st.chats.filter(c => c.needsYou || ['running', 'awaiting_approval', 'awaiting_rules', 'quarantined', 'user_control', 'planning'].includes(c.state))
      const pick = live.find(c => c.needsYou) ?? live[0]
      const mine = Object.values(runsStore.get().runs).some(r => r.chatId === st.chatId)
      if (pick && pick.id !== st.chatId && !mine && !st.prefs[st.chatId]?.draft) { openChat(pick.id); markBroughtForward(pick.id) }
    })
    const offKeys = installKeyboard()
    const offAnswers = installAnswerTracking()
    const offFinished = installFinishedWatcher()
    const offQueue = installQueuePersistence()
    const tick = setInterval(() => { if (document.visibilityState === 'visible') void refreshTabs() }, 4000)
    const onFocus = () => { void refreshTabs(); if (!typingInChatsList()) document.querySelector<HTMLTextAreaElement>('.ap-composer__input')?.focus() }
    window.addEventListener('focus', onFocus)
    return () => { offEvent(); offShell(); offKeys(); offAnswers(); offFinished(); offQueue(); clearInterval(tick); window.removeEventListener('focus', onFocus) }
  }, [])
}

/** LISTCLOSE: the window getting focus again (or the browser asking for the composer) must not pull focus out of a name or a search being typed in the open Chats list. */
function typingInChatsList(): boolean {
  const el = document.activeElement
  return el instanceof HTMLInputElement && el.closest('.ap-chats-pop') !== null
}

/** MOT-2: when the site pane appears or goes, the chat view changes width in one native step and the column inside it would jump (centred in
 *  1440, then 24px from the pane's edge in 659). The column slides instead: its container starts where the column WAS and ends where it is,
 *  200ms on the page's own curve. Reduced motion: it just moves. Only a split change does this (a window being dragged does not). */
const SPLIT_GLIDE_MS = 200
function useSplitGlide(): void {
  useEffect(() => {
    const side = (): number | null => { const head = document.querySelector('.ap-app[data-surface="page"] > .ap-pagehead'); return head ? parseFloat(getComputedStyle(head).paddingLeft) || 0 : null }
    let last = side()
    let splitAt = 0
    let pending: { dx: number; at: number } | undefined
    const glide = (dx: number) => {
      const scale = Number.parseFloat((document.getElementById('root') ?? document.documentElement).style.getPropertyValue('--motion-scale'))
      const reduce = (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) || document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true'
      if (reduce || (Number.isFinite(scale) && scale === 0)) return
      for (const el of document.querySelectorAll<HTMLElement>('.ap-app[data-surface="page"] > :is(.ap-pagehead, .ap-main)')) {
        if (typeof el.animate === 'function') el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: SPLIT_GLIDE_MS * (Number.isFinite(scale) && scale >= 0 ? scale : 1), easing: 'cubic-bezier(.2, 0, 0, 1)' })
      }
    }
    const measure = () => {
      const now = side()
      const before = last
      last = now
      if (before == null || now == null || Math.abs(before - now) < 2) return
      if (Date.now() - splitAt < 800) glide(before - now) // the split message came first
      else pending = { dx: before - now, at: Date.now() } // the view resized first: the split message that explains it follows
    }
    let wasSplit = appStore.get().split === true
    let surface = appStore.get().surface
    const offApp = appStore.subscribe(() => {
      // the page's header exists only on the chat page: take the starting position once it is on screen (two frames after the surface changed)
      if (appStore.get().surface !== surface) { surface = appStore.get().surface; requestAnimationFrame(() => requestAnimationFrame(() => { last = side() })) }
      const split = appStore.get().split === true
      if (split === wasSplit) return
      wasSplit = split
      splitAt = Date.now()
      if (pending && splitAt - pending.at < 800) { glide(pending.dx); pending = undefined }
      else requestAnimationFrame(measure)
    })
    window.addEventListener('resize', measure)
    return () => { offApp(); window.removeEventListener('resize', measure) }
  }, [])
}

/** 96 §4.3: beside a page the agent is driving, the side panel shows THAT run's chat (the chat page tab keeps its own). A draft being typed is never left. */
function useFollowDrivenTab(): void {
  const surface = useApp(s => s.surface)
  const runId = useApp(s => { const id = s.pageContext?.tabId; return id ? s.tabs.find(t => t.tabId === id)?.claim?.runId : undefined })
  useEffect(() => {
    if (surface !== 'side' || !runId) return
    const run = runsStore.get().runs[runId]
    const s = appStore.get()
    if (run?.chatId && run.chatId !== s.chatId && !s.prefs[s.chatId]?.draft) openChat(run.chatId)
  }, [surface, runId])
}

/** Does a layer lie over the chat? Every layer that `main` draws after the chat stands in this one list: a new one is added here, and the rule below holds for it. A layer that belongs to another chat is not drawn, so it covers nothing. */
function useLayerOverChat(): boolean {
  const sheet = useApp(s => !!s.activityRunId || !!s.rulesSheetChatId || !!s.shortcutsOpen || s.viewHelper?.chatId === s.chatId || (!!s.replayRunId && (!s.replayChatId || s.replayChatId === s.chatId) && !!getRegistry().ReplayView))
  const schedule = useStore(scheduleSheetStore, s => !!s.open)
  const insider = useInsiderAsks()
  return sheet || schedule || insider
}

/** 24 Dec 2026 (security review): the chat stays drawn under what lies over it, and until now it stayed live too: a press beside a sheet, a screen reader or the Tab key could reach a question nobody saw. One rule for all of them: while a layer lies
 *  over the chat, the chat is `inert`; the focus goes back to where it was when the layer has left (ui/useSheetFocus.ts). The box this adds has no place of its own in the layout. */
function UnderLayers({ children }: { children: ReactNode }) {
  return <div className="ap-under" style={{ display: 'contents' }} inert={useCovered(useLayerOverChat())}>{children}</div>
}

export function App() {
  useBootstrap()
  useFollowDrivenTab()
  useSplitGlide()
  const chatId = useApp(s => s.chatId)
  // AP-7: the shell asks which chat is on screen before it shows an OS notification for that chat's run (nobody needs a pop-up for what they are looking at)
  useEffect(() => { (window as unknown as { __aciraViewing?: string }).__aciraViewing = chatId }, [chatId])
  const view = useApp(s => s.view)
  const surface = useApp(s => s.surface)
  useLayoutEffect(() => surfaceArrives(), [surface])
  // 96 §2.1: on a chat page the chat on screen belongs to that tab (a new chat started there stays with it)
  const title = useChatTitle()
  // WP1: the side surface says which chat it shows too (main keeps it per tab, so the panel comes back on that tab with that chat)
  // UX pass FA (U1-19): while the All chats list is what the tab shows, the tab and the address say "All chats", not the title of the chat behind it
  const inAllChats = useAllChats() && surface === 'page'
  const identity = inAllChats ? tr("agent.chats.allChats") : (title ?? tr("agent.chats.newChat"))
  useEffect(() => { if (surface === 'page' || surface === 'side') void ipc().invoke('shell.expand', { showing: chatId, title: identity }).catch(() => undefined) }, [chatId, surface, identity])
  useApp(s => activeTab(s)?.tabId)
  // 96 §4.9 (H3): over the browser's own Settings page this view draws only the open Acira section's rows (the browser draws its nav and the title)
  if (surface === 'settings') return <div className="ap-app" data-surface="settings" data-view="settings"><SettingsSheet embedded /><Announcer /><ToastHost /></div>
  return (
    <div ref={headFlags} className="ap-app" data-surface={surface} data-view={view}>
      {surface === 'side' && <Ground />}
      {surface === 'side' && <PaneCover />}
      {surface === 'side' && <SideResizeHandle />}
      <ChatsColumn />
      <Header />
      {/* 14.12 clarity: the chat's schedule, under its name, while it has one */}
      <ScheduleLine />
      <GlobalBanner />
      <NeedsYouBanner />
      <main className="ap-main">
        <UnderLayers><ErrorBoundary label={tr("rs.sec.chat")} message="chat" fill><ChatView key={chatId} chatId={chatId} /></ErrorBoundary></UnderLayers>
        {/* 98 D13: Settings is the browser's Settings › Acira page (openSettings); no sheet opens over the chat */}
        <ActivityGate />
        <ReplaySheet />
        <SubagentSheet />
        <RulesSheet />
        <ScheduleSheet />
        <ShortcutsSheet />
        <InsiderLinkDialog />
      </main>
      <Announcer />
      <ToastHost />
      <TipHost />
      <MessageContextMenu />
    </div>
  )
}
