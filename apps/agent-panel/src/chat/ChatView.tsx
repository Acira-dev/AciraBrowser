// SPDX-License-Identifier: AGPL-3.0-only
// One chat: idle starters / first-run model card / transcript, plus the dock. Stays mounted while Settings is open so
// a streaming run, the draft and the pinned approval are never lost.
// Starters adapted from BrowserOS ChatEmptyState.tsx @ a7e536e (AGPL-3.0-or-later, modified for Acira).
import { FileText, Globe, Layers, ListChecks, Mail, Pencil, Search, ShoppingBag, Workflow, type LucideIcon } from '@/ui/icons'
import { IconButton } from '@browser/features/agent-ui/Parts'
import { usePagePicture } from '../ui/ground/pagePicture'
import { useFollowPlate } from '../ui/followPlate'
import { useSeesFailure } from '../chats/failed'
import { moves } from '@browser/features/agent-ui/motion'
import { noteStart, startArrives, startLeaves, startStood } from './startMotion'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { getRegistry, type StarterTask } from '../app/registry'
import { Onboarding } from '../app/onboarding/Onboarding'
import { ConnectEntry, useConnectHold } from './ConnectEntry'
import { finishOnboarding, useGuide } from '../state/guide'
import { ipc } from '../ipc/client'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { activeTab, appStore, hasModel, frontTabIsAgentLeftover, patchPrefs, prefsOf, siteOf, useApp } from '../state/app'
import { runsOfChat, runsStore, useActiveRun, useChatRunIds, useRun } from '../state/runs'
import { useStore } from '../state/store'
import { useSteppedBack } from '../ui/stepBack'
import { statusRunOf } from '../run/StatusLine'
import { Dock } from './Dock'
import { needsSignIn, runHasOwnWords } from './ChatError'
import { Messages } from './Messages'
import { PayStage } from './PayStage'
import { useEditSending } from './editSending'
import { registerEditedSender, useAgentChat } from './useAgentChat'
import { ArchivedFooter, useArchivedChat } from '../chats/imported'
import { accountGateStore, taskGateOf, useGateFeed, useGatePhase, useSignInFirst, useTaskGate } from '../features/account/gate'
import { GateWait, SignInFirst, askSignIn, clearSignInAsk, showNoneLeft, useSignInAsked } from '../features/account/TaskGateCards'
import { CONTINUE_TEXT } from '../run/StatusLine'

import { tr } from '../ui/tr'
import { currentLocale } from '@browser/i18n'
import { fromOutsideAgent } from './outsideAgent'
/** 98 D23 / §B: what the composer's send slot holds while a run of the chat lives. The plan card waits for the person (`awaiting_rules`):
 *  the slot is Send ("Tell Acira what to change"; Cancel is on the card, Esc still stops). Every other live state shows Stop. */
export function composerStops(state: string | undefined): boolean {
  return !!state && ['planning', 'running', 'quarantined', 'awaiting_approval', 'user_control', 'stopping'].includes(state)
}

/** What the side panel offers on a page: questions about the page itself (the person types, they never run by themselves). */
const ASK_ABOUT_PAGE: string[] = [tr("pn.onboarding.starters.summarizeThisPage"), tr("pn.chat.ChatView.whatAreTheKeyPoints")]

export function starters(site: string | undefined): string[] {
  return site
    ? [tr("pn.onboarding.starters.summarizeThisPage"), tr("pn.chat.ChatView.comparePricesForWhatI"), tr("pn.chat.ChatView.fillInThisFormAsk")]
    : [tr("pn.chat.ChatView.triageMyUnreadEmail"), tr("pn.chat.ChatView.draftRepliesForMyApproval"), tr("pn.chat.ChatView.comparePricesForThisProduct")]
}
/** A ready-made task wears the glyph of what it is about (mail, writing, shopping), else the generic workflow mark. */
const readyIcon = (title: string): LucideIcon => (/mail|inbox/i.test(title) ? Mail : /draft|reply|write|compose/i.test(title) ? Pencil : /price|shop|buy|cart|compare/i.test(title) ? ShoppingBag : Workflow)

export type StarterRow = { text: string; Icon: LucideIcon; ready?: boolean }
/** Premium pass (the founder, 10 Dec: "even the chat prompts"): what kind of page the person is on, from its address and title only (nothing of the page is
 *  read for this), so the starters beside it fit it. Pure. */
export type PageKind = 'mail' | 'shop' | 'form' | 'article' | 'page'
export function pageKind(url: string | undefined, title = ''): PageKind {
  let u: URL | undefined
  try { u = url ? new URL(url) : undefined } catch { u = undefined }
  if (!u || !/^https?:$/.test(u.protocol)) return 'page'
  const host = u.hostname.toLowerCase(), path = u.pathname.toLowerCase()
  if (/^(mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com|mail\.proton\.me|app\.fastmail\.com|www\.icloud\.com)$/.test(host) && (host !== 'www.icloud.com' || path.startsWith('/mail'))) return 'mail'
  if (/\b(inbox|posteingang)\b/.test(title.toLowerCase()) && /mail/.test(host)) return 'mail'
  if (/(\/checkout|\/apply|\/application|\/sign-?up|\/register|\/registration|\/booking|\/reservation|\/forms?\/|\/form$|\/contact)/.test(path)) return 'form'
  if (/(\/dp\/|\/gp\/product|\/products?\/|\/item\/|\/itm\/|\/p\/[\w-]+|\/cart|\/basket|\/shop\/)/.test(path) || /(^|\.)(shop|store)[\w-]*\./.test(host) || /^(www\.)?(amazon|ebay|etsy|bestbuy|walmart|target|ikea|zalando)\./.test(host)) return 'shop'
  if (/(\/article|\/articles|\/blog|\/news|\/story|\/stories|\/post|\/posts|\/wiki\/|\/\d{4}\/\d{2}\/)/.test(path) || /^[\w.-]*(medium|substack|wikipedia)\./.test(host)) return 'article'
  return 'page'
}
/** What the person can ask for NOW (R101 UI-10, R4): beside a page, about that page; with a mail connector switched on, the mail tasks; their ready-made tasks; and
 *  otherwise what the browser agent can always do safely with no account at all (search and read the web, compare shops, read the tabs they have open). Never a task
 *  that needs something they have not connected (no "Triage my unread email" without mail). Three rows at most. Pure. */
export type LibraryCard = { title: string; group?: string; startUrl?: string }
export function starterRows(input: { aboutPage: boolean; site?: string; mail: boolean; library: LibraryCard[]; webTabs: number; kind?: PageKind }): StarterRow[] {
  if (input.aboutPage) {
    // beside a page: about THAT page, fitted to its kind (a shop's product, a form, an article, a mailbox), else the page itself
    switch (input.kind) {
      case 'shop': return [{ text: tr("pn.chat.ChatView.comparePricesForThisProduct"), Icon: ShoppingBag }, { text: tr("pn.chat.ChatView.sumUpTheReviews"), Icon: ListChecks }]
      case 'form': return [{ text: tr("pn.chat.ChatView.whatDoesThisFormAsk"), Icon: ListChecks }, { text: tr("pn.chat.ChatView.fillInThisFormAsk"), Icon: Pencil }]
      case 'article': return [{ text: tr("pn.chat.ChatView.summarizeThisArticle"), Icon: FileText }, { text: ASK_ABOUT_PAGE[1], Icon: ListChecks }]
      case 'mail': return [{ text: tr("pn.chat.ChatView.triageMyUnreadEmail"), Icon: Mail }, { text: tr("pn.chat.ChatView.draftRepliesForMyApproval"), Icon: Pencil }]
      default: return [{ text: ASK_ABOUT_PAGE[0], Icon: FileText }, { text: ASK_ABOUT_PAGE[1], Icon: ListChecks }]
    }
  }
  const rows: StarterRow[] = []
  if (input.site) rows.push({ text: tr("pn.onboarding.starters.summarizeThisPage"), Icon: FileText })
  if (input.mail) rows.push({ text: tr("pn.chat.ChatView.triageMyUnreadEmail"), Icon: Mail }, { text: tr("pn.chat.ChatView.draftRepliesForMyApproval"), Icon: Pencil })
  // ready-made tasks that work now: an inbox task only with mail; the ones that need no page of their own first; two at most
  // (the library's task names exist only in English: in another language the translated rows below stand in, so the list is never half English)
  const usable = currentLocale() !== 'en' ? [] : input.library.filter(card => card.title && (card.group !== 'inbox' || input.mail))
  const ready = [...usable.filter(card => !card.startUrl), ...usable.filter(card => !!card.startUrl)].slice(0, 2)
  for (const card of ready) rows.push({ text: card.title, Icon: readyIcon(card.title), ready: true })
  if (input.webTabs > 1) rows.push({ text: tr("pn.chat.ChatView.sumUpThePagesI"), Icon: Layers })
  rows.push({ text: tr("pn.chat.ChatView.researchATopicAndSum"), Icon: Search }, { text: tr("pn.chat.ChatView.comparePricesForAProduct"), Icon: ShoppingBag })
  const seen = new Set<string>()
  return rows.filter(r => !seen.has(r.text) && seen.add(r.text)).slice(0, 3)
}
/** A switched-on connector that reaches mail (its name or address says so). */
export const reachesMail = (connectors: Array<{ name?: string; url?: string; enabled?: boolean }>): boolean => connectors.some(c => c.enabled !== false && /\b(g?mail|outlook|inbox|imap|fastmail|proton)\b/i.test(`${c.name ?? ''} ${c.url ?? ''}`))

/** R101 D2 / K4 / UI-10 R4 / W9 (spec 2.5, board 05): the empty chat is ONE group on ONE left axis, the pane's text edge (--ap-gutter): the question alone in the browser's title
 *  style (no mark, nothing above it) and up to three starting rows (the browser's 30px menu rows: a 16 glyph column, then the words, the hover plate inset 8; they fill the draft and
 *  hand the keyboard to the composer, they never run by themselves). It sits at the optical centre of the free space above the composer (r101-shell.css). There is no hint line:
 *  typing "/" opens the ready-made tasks and the + menu has its "Use a ready-made task..." row, which is the discoverable door. */
/** R101 W-GLIDE (e): what the starting rows were built from the last time, kept across the chat's re-mount. "New chat" mounts a new EmptyState; its rows were built from two
 *  replies that arrive a frame AFTER the first paint, so the group grew by a row and the composer under it jumped up 88px one frame after it had been put in place. The new
 *  chat starts from the last answer (the read still runs and replaces it), so the group is the size it will stay from its first frame. Forgotten when the profile changes. */
const starterMemory: { library: LibraryCard[] | null; mail: boolean | null } = { library: null, mail: null }
export function forgetStarters(): void { starterMemory.library = null; starterMemory.mail = null }
const libraryOf = (r?: { cards?: LibraryCard[] } | null): LibraryCard[] => (r?.cards ?? []).filter(c => c && typeof c.title === 'string' && c.title).map(c => ({ title: c.title, group: c.group, startUrl: c.startUrl }))
/** The panel's start reads the two answers once, so even the FIRST empty chat that is swapped in (the first "New chat" of a session) has its rows complete in its first frame. */
export function primeStarters(): void {
  if (getRegistry().SkillRunForm && starterMemory.library === null) void ipc().invoke<{ cards?: LibraryCard[] }>('skills.list', { library: true }).then(r => { if (starterMemory.library === null) starterMemory.library = libraryOf(r) }).catch(() => undefined)
  if (starterMemory.mail === null) void ipc().invoke<{ connectors?: Array<{ name?: string; url?: string; enabled?: boolean }> }>('connectors.list', {}).then(r => { if (starterMemory.mail === null) starterMemory.mail = reachesMail(r?.connectors ?? []) }).catch(() => undefined)
}

function EmptyState({ chatId, leaving }: { chatId: string; onStart: (t: StarterTask) => void; /** the copy of the start that goes as the first message goes out */ leaving?: boolean }) {
  const tab = useApp(s => activeTab(s))
  const page = tab && /^(https?|file):/i.test(tab.url ?? '') ? siteOf(tab.url) : undefined
  const webTabs = useApp(s => s.tabs.filter(t => /^https?:/i.test(t.url ?? '')).length)
  const [library, setLibrary] = useState<LibraryCard[]>(() => starterMemory.library ?? [])
  const [mail, setMail] = useState(() => starterMemory.mail ?? false)
  const canRun = !!getRegistry().SkillRunForm // ready-made tasks are offered only where they can be run (as the / menu)
  useEffect(() => { if (!canRun) return; let live = true; void ipc().invoke<{ cards?: LibraryCard[] }>('skills.list', { library: true }).then(r => { const next = libraryOf(r); starterMemory.library = next; if (live) setLibrary(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next)) }).catch(() => undefined); return () => { live = false } }, [canRun])
  useEffect(() => { let live = true; void ipc().invoke<{ connectors?: Array<{ name?: string; url?: string; enabled?: boolean }> }>('connectors.list', {}).then(r => { const next = reachesMail(r?.connectors ?? []); starterMemory.mail = next; if (live) setMail(next) }).catch(() => undefined); return () => { live = false } }, [])
  // UX pass FA (U1-13): beside a page the rows are about THAT page (no ready-made email or other tasks that have nothing to do with it)
  const aboutPage = useApp(s => s.surface === 'side') && !!page
  const rows = starterRows({ aboutPage, site: page, mail, library, webTabs, kind: pageKind(tab?.url, tab?.title) })
  const fill = (draft: string) => { patchPrefs(chatId, { draft }); requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.ap-composer__input')?.focus()) }
  const pageTitle = (tab?.title ?? '').trim()
  const picture = usePagePicture()
  const inUse = useApp(s => !prefsOf(s, chatId).contextDismissed && !frontTabIsAgentLeftover(s, chatId)) // the page goes with the message, unless the person left it out here
  // 24 Dec 2026 (the founders): one group in the middle of what is free, and nothing above the question: unfinished chats are in the chat list. It arrives as one piece and leaves the way it came (startMotion.ts)
  const start = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null), texts = rows.map(r => r.text).join('\n')
  useLayoutEffect(() => { if (leaving) startLeaves(start.current); else startArrives(start.current) }, [leaving, texts])
  useLayoutEffect(() => { const el = start.current; return leaving ? undefined : () => noteStart(el) }, [leaving])
  useFollowPlate(list, '.ap-starter')
  return (
    <div className="ap-empty ap-start" ref={start}>
      <h2>{tr("pn.au.start")}</h2>
      {aboutPage && page && inUse && <div className="ap-start__page">
        <span className="ap-start__pic" aria-hidden="true" style={picture ? { backgroundImage: `url("${picture}")` } : undefined}>{!picture && <Globe size={16} />}</span>
        <span><b dir="auto">{pageTitle || page}</b>{tr("pn.au.thisPage")}</span>
        <IconButton icon="x" aria-label={tr("pn.chat.Dock.remove", { tab: pageTitle || page })} onClick={() => patchPrefs(chatId, { contextDismissed: true })} />
      </div>}
      <div className="ap-starters" ref={list}>
        {rows.map(({ text, Icon, ready: lib }) => (
          <button key={text} type="button" className="ap-starter" {...(lib ? { 'data-ready-made': '' } : {})} onClick={() => fill(lib ? `/${text}` : text)}>
            <Icon size={16} aria-hidden="true" /><span>{text}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** UX2: true once `on` has held for `ms` (a send whose task start waits for Acira's server shows life within a second; a normal start, well under that, shows nothing extra). */
export function useAfter(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!on) { setLate(false); return }
    const t = setTimeout(() => setLate(true), ms)
    return () => clearTimeout(t)
  }, [on, ms])
  return late
}

/** The conversation. While a menu of the top line fades it (look.css) it is not live (ui/stepBack.ts); what stands in it is not drawn again for that. */
function Thread({ children }: { children: ReactNode }) { return <div className="ap-chat__body" inert={useSteppedBack()}>{children}</div> }

export function ChatView({ chatId }: { chatId: string }) {
  const chat = useAgentChat(chatId)
  useSeesFailure(chatId) // the chat list marks a failed chat only until it has been opened
  const archived = useArchivedChat(chatId) // I5-B: imported from Claude Code / Codex: read-only, no composer, nothing here can reach a model
  const providersLoaded = useApp(s => s.providersLoaded)
  const noProvider = useApp(s => s.providersLoaded && !hasModel(s)) // a coding agent the person chose (and that is ready) is a model too (ACP-1)
  const runIds = useChatRunIds(chatId)
  const active = useActiveRun(chatId)
  const busy = !!active
  const starting = useAfter(chat.status === 'submitted' && !active, 700)
  const editSend = useEditSending(chatId) // PENCIL3 (REAL53): the saved edit is on its way (the old run ends, the message goes out, the core starts it): Stop is there from Enter on, and works (the old run's own end is not what it is for)
  const stopping = active?.state === 'stopping' && editSend === undefined
  // MOTION-A5 (founder rule: Stop everywhere): from the moment a message is submitted (the check with Acira's safety server) the composer's button is Stop, and Stop cancels that start for real (core stopStartsOfChat)
  // ONE error card, the newest: the run's own error (status line) and the transport error (ChatError) can describe the same failure; whichever is newer is shown, the older one steps aside.
  const statusRunId = useStore(runsStore, () => statusRunOf(chatId)?.runId)
  const statusRun = useRun(statusRunId)
  const runErrorAt = statusRun?.state === 'error' ? (statusRun.endedAt ?? statusRun.startedAt) : 0
  // MOTION-A5: the pending start (message submitted, no run yet). A run of this chat that has ENDED since the submit (Stop, an error) ends the pending state even if the transport's status lags.
  const submittedAt = useRef(0)
  useEffect(() => { if (chat.status === 'submitted') submittedAt.current = Date.now() }, [chat.status])
  // DSNB2: the live line under the message says "Checking with Acira's safety server…" after a moment where the build has an account (it used to move to the dock, a screen away from the message): one live line, in the thread
  const accountConfigured = useStore(accountGateStore, s => s.configured)
  const pendingStart = (chat.status === 'submitted' && !active && !(statusRun?.endedAt && statusRun.endedAt >= submittedAt.current - 100)) || editSend !== undefined
  // R101 conn: when a hosted coding agent said its own turn failed, the run's card carries its sentence and what to do; the transport's generic "The task ended with an error" steps aside.
  // Agent UI pass (C01): the same for a task that stopped to keep pages on this computer, stopped unfinished or fell short: their cards have words in the person's language, the stream's error only the core's English reason
  // FIX17: and for a task that could not start because the model's sign-in needs renewing: the run's card names it and opens Settings > Model; the stream's generic line never replaces it
  const agentSaid = !!statusRun && statusRun.state === 'error' && (runHasOwnWords(statusRun) || needsSignIn(statusRun))
  const chatErrorNewest = !!chat.error && !noProvider && chat.errorAt >= runErrorAt && !agentSaid
  // a recovery (a later run that has not failed) takes an older error card away
  const recovered = useStore(runsStore, s => !!chat.error && runsOfChat(s, chatId).some(r => r.startedAt > chat.errorAt && r.state !== 'error'))
  useEffect(() => { if (recovered) chat.clearError() }, [recovered, chat])
  const hasContent = chat.messages.length > 0 || runIds.length > 0
  const lastUser = [...chat.messages].reverse().find(m => m.role === 'user')
  // the composer dock's Retry / Run again sends the last words as the person's own: not offered when an outside agent wrote them
  const lastFromOutside = fromOutsideAgent(lastUser)
  const lastUserText = lastFromOutside ? undefined : lastUser?.parts.map(p => (p.type === 'text' ? p.text : '')).join('').trim()
  const guideDone = useGuide(g => g.done)
  // However the first task started (a typed message, a starter, a ready-made card), onboarding is over once a model is connected.
  useEffect(() => { if (!guideDone && hasContent && !noProvider && providersLoaded) finishOnboarding() }, [guideDone, hasContent, noProvider, providersLoaded])
  // R101 D2: the Connect-your-AI block is shown while no AI is connected and stays until it says it is done (its connected state, with its Done button, must remain visible)
  const connectHold = useConnectHold()
  const onboardingStep = useGuide(g => g.step)
  const settingsLoaded = useApp(s => s.settingsLoaded)
  const onboarding = !guideDone && settingsLoaded && providersLoaded && !hasContent && (noProvider || onboardingStep !== undefined)
  // PAGE-2: the empty chat is the question with the composer under it (page.css); the first message docks the composer to the bottom
  const surface = useApp(s => s.surface)
  const showConnect = !archived && !hasContent && (noProvider || connectHold)
  const emptyChat = !archived && providersLoaded && settingsLoaded && !onboarding && !noProvider && !showConnect && !hasContent
  // An account is required to use the agent, and the month's tasks are counted: a NEW task does not start without an account or with none left (a message while a task runs, and a queued one, are not new tasks).
  // The typed words stay in the box; once the person is signed in they start by themselves. The server is the real counter: this only keeps the person from typing into a wall.
  useGateFeed()
  const gate = useTaskGate()
  const signInFirst = useSignInFirst()
  const gatePhase = useGatePhase()
  const signInAsked = useSignInAsked(chatId)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const submit = useCallback(async (text: string, opts?: Parameters<typeof chat.submit>[1]) => {
    const g = taskGateOf(accountGateStore.get().snapshot, accountGateStore.get().configured)
    if (g.kind === 'open' || busyRef.current || opts?.held) return opts === undefined ? chat.submit(text) : chat.submit(text, opts)
    // DSNB3 02 (RULED 14 Dec 2026, the team: one gate for the Send button, Enter, a starter, Run again and Continue; at zero credits nothing new starts): the credits are all used, so a NEW start is refused
    // here, before the device is asked. The words stay in the box, the no-credits card (TaskGateCards, above the composer) says why and when they come back. A message to a task that is running goes on (busy).
    if (g.kind === 'none_left') { showNoneLeft(); if (text !== CONTINUE_TEXT && !(appStore.get().prefs[chatId]?.draft ?? '').trim()) patchPrefs(chatId, { draft: text }); return }
    if (text !== CONTINUE_TEXT && !(appStore.get().prefs[chatId]?.draft ?? '').trim()) patchPrefs(chatId, { draft: text })
    if (g.kind === 'signin') askSignIn(chatId)
  }, [chat, chatId])
  useEffect(() => {
    if (!signInAsked || gate.kind === 'signin') return
    clearSignInAsk(chatId)
    const text = (appStore.get().prefs[chatId]?.draft ?? '').trim()
    if (gate.kind === 'open' && text) void chat.submit(text)
  }, [signInAsked, gate.kind, chatId, chat])
  const startTask = useCallback((t: StarterTask) => { void submit(t.prompt, { skillId: t.skillId }) }, [submit])
  // CH-1: a task sent from the New Tab before any model was connected runs as soon as one is (no second typing, no setup twice)
  const sendWhenConnected = useApp(s => s.prefs[chatId]?.sendWhenConnected === true)
  useEffect(() => {
    if (!sendWhenConnected || noProvider || !providersLoaded || busy) return
    const text = (appStore.get().prefs[chatId]?.draft ?? '').trim()
    patchPrefs(chatId, { sendWhenConnected: false })
    if (text) void submit(text) // through the account gate like every other send: a signed-out person gets the sign-in card alone, and the task runs after sign-in (was chat.submit: the main process refused it and a failure card showed beside the sign-in card)
  }, [sendWhenConnected, noProvider, providersLoaded, busy, chatId, submit])
  const runAgain = useCallback(() => { if (lastUserText) void submit(lastUserText, { typed: true, again: true }) }, [submit, lastUserText]) // agent review: the hook keeps the typed fact only for words that went out typed
  // PENCIL1: the plan card's edited task goes out through THIS gated submit (a card deep in the thread reaches it by chat id: sendEditedTask)
  const submitRef = useRef(submit)
  submitRef.current = submit
  const lastUserRef = useRef(lastUser)
  lastUserRef.current = lastUser
  useEffect(() => registerEditedSender(chatId, (text, replaces, cancelled, typed, message) => submitRef.current(text, { edited: true, ...(replaces ? { replaces } : {}), ...(cancelled ? { cancelled } : {}), ...(typed ? { typed } : {}), ...(message ? { editedMessage: true } : {}) }), () => lastUserRef.current), [chatId])
  // premium pass: the start becoming the conversation is ONE motion (ui/premium/ground.css): the reading sheet rises, and the conversation's words come in
  // once it has passed them. Marked only for that moment, never when a chat with content opens.
  const [rising, setRising] = useState(false), wasEmpty = useRef(emptyChat)
  useLayoutEffect(() => { // before the frame is drawn: the start is never gone for a frame and back
    const was = wasEmpty.current; wasEmpty.current = emptyChat
    if (!was || emptyChat || !hasContent || !moves()) return // reduced motion: the start is simply gone, no copy of it stays
    setRising(true)
  }, [emptyChat, hasContent])
  // DSNB8 P5: the end of the motion has its OWN timer, keyed on the motion itself: a change of the conversation's state during the 900 ms can no longer clear it and leave the empty-chat greeting (the ghost) on screen over a running task
  useEffect(() => {
    if (!rising) return
    const timer = setTimeout(() => setRising(false), 900)
    return () => clearTimeout(timer)
  }, [rising])
  useEffect(() => { if (rising && (emptyChat || !hasContent)) setRising(false) }, [rising, emptyChat, hasContent]) // back to an empty chat (a new chat in the same view): the motion is over at once

  // INS4 (founder ruling 13 Dec 2026): signed out on a build with an account service = the sign-in step first and nothing else of the agent (no composer, no connect-an-AI step, no onboarding).
  // The typed draft stays in the chat's prefs and starts once the person is signed in; an archived chat is only a record and is left as it is.
  // INS13: the account is not known yet (a first run still starting, or the first read failed): NOTHING of the agent is drawn, and unknown is never read as signed in. An archived chat is only a record.
  if (gatePhase !== 'ready' && !archived) return <div className="ap-chat" data-chat-id={chatId} data-account-phase={gatePhase}><div className="ap-chat__body"><GateWait phase={gatePhase} /></div></div>
  if (signInFirst && !archived) return <div className="ap-chat" data-chat-id={chatId} data-signin-first="true"><div className="ap-chat__body"><SignInFirst /></div></div>
  return (
    <div className="ap-chat" data-chat-id={chatId} data-empty={emptyChat || undefined} data-rising={rising || undefined}>
      {!archived && <PayStage chatId={chatId} />}
      {/* the chat stands on the box and rides with it (Box.tsx moves the inner part); what goes under the head fades here */}
      <div className="ap-chat__window">
      <Thread>
        {/* the start leaves the way it came, where it stood (startMotion.ts), while the message goes from the box into its bubble (sendFly.ts) */}
        {rising && <div className="ap-chat ap-chat--ghost" data-empty="" aria-hidden="true" inert style={{ paddingBottom: startStood() || undefined }}><EmptyState chatId={chatId} onStart={() => undefined} leaving /></div>}
        {/* RULED 14 Dec 2026 (founder: "the chat is literally blank, even though it is currently working"): a chat that has a conversation or a run draws it AT ONCE. It used to wait for the model list and the
            settings to load (up to 6 s with a coding agent as the only AI, and for as long as main was busy), while the composer and its Stop were already there: the thread was an empty area beside a working task. */}
        {archived ? <Messages chatId={chatId} messages={chat.messages} streaming={false} onRunAgain={() => undefined} /> : hasContent ? (
          <Messages chatId={chatId} messages={chat.messages} streaming={chat.status === 'streaming'} pending={pendingStart} starting={starting && accountConfigured && !(chatErrorNewest && !recovered)} onRunAgain={t => void submit(t)} />
        ) : !providersLoaded || !settingsLoaded ? null : showConnect ? <ConnectEntry /> : onboarding ? <Onboarding chatId={chatId} onStart={startTask} /> : <EmptyState chatId={chatId} onStart={startTask} />}
      </Thread>
      </div>
      {archived ? <ArchivedFooter chat={archived} /> : showConnect ? null : <Dock chatId={chatId} pageShown={emptyChat && surface === 'side' && providersLoaded && settingsLoaded && !onboarding} busy={(busy && composerStops(active?.state)) || pendingStart} starting={starting} stopping={stopping} noModel={noProvider} submit={submit} retry={lastFromOutside ? undefined : runAgain} hideStatusError={chatErrorNewest && !recovered} chatError={chatErrorNewest && !recovered ? chat.error ?? undefined : undefined} chatErrorAt={chat.errorAt} onChatErrorRetry={() => { chat.clearError(); chat.retry() }} />}
    </div>
  )
}
