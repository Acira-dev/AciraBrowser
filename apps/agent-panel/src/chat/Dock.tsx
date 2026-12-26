// SPDX-License-Identifier: AGPL-3.0-only
// The bottom dock: pinned needs-you card, status line, context chips, composer and chip row.
// Context chips adapted from BrowserOS ChatAttachedTabs.tsx @ a7e536e (AGPL-3.0-or-later, modified for Acira).
import { useCardLight } from '@browser/features/agent-choice/cardLight'
import { setCardForce, useCardForce } from './cardForce'
import { Globe } from '@/ui/icons'
import { usePagePicture } from '../ui/ground/pagePicture'
import { TextButton, Item } from '@browser/features/agent-ui/Parts'
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { useFlagOn } from '../ui/stateFlags'
import { PendingApproval } from '../approvals/PendingApproval'
import { Coach, COACH_TEXT } from '../app/Coach'
import { useBehaviour } from '../features/behaviour/useBehaviour'
import { getRegistry } from '../app/registry'
import { ipc } from '../ipc/client'
import { openRulesSheet, openSettings, showToast, type QueuedMessage } from '../state/app'
import { QueueTray } from './QueueTray'
import { providerName } from '../features/model/providerTemplates'
import type { AttachmentRef, TabsListItem } from '../ipc/types'
import { CONTINUE_TEXT, StatusError, StatusLine, useHandoverShown, useStatusErrorShown } from '../run/StatusLine'
import { ChatError, guardReasonOf } from './ChatError'
import { WaitingNote } from './WaitingNote'
import { useAskingReport } from '../approvals/asking'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { useSteppedBack } from '../ui/stepBack'
import { useCareWait } from '../state/careWait'
import { activeTab, appStore, frontTabIsAgentLeftover, patchPrefs, prefsOf, rememberCare, selectedProvider, siteOf, useApp } from '../state/app'
import { stripReordering } from '../ui/safeText'
import type { ApprovalRequest } from '@contracts'
import { shapeOf } from '../approvals/shape'
import { activeRunOfChat, isTerminal, pendingApprovalIds, runsOfChat, runsStore, runWithProposal, type RunView } from '../state/runs'
import { principalOfRun } from '../run/principal'
import { EditingRow } from './editMessage'
import { useStore } from '../state/store'
import { ModeButton, ModeSheet, RulesChip, TabsChip } from './ChipRow'
import { AiButton, AiSheet } from '../features/model/ModelChip'
import { Box } from './Box'
import { PageBeside } from '../features/pages/PageBeside'
import { PageButton, PageSheet, useCanTakeOver, useWorkPage } from '../features/pages/PageSheet'
import { ProgressBar, takeOverNow } from './workRow'
import { setPlanPlace, useIsOver } from './boxState'
import { CardLight, useCardForceReset } from './CardLight'
import { Chip, SelectionChip } from './AttachmentChips'
import { MAX_SELECTION_CHARS, readFiles } from './attachments'
import { Composer, type ComposerHandle, type SkillItem } from './Composer'
import { RecordingChoice } from '../features/replay/RecordingChoice'
import { Tip } from '../tips/Tip'
import { dismissTip } from '../tips/tips'
import { openRulesCardOf, stopChat } from './useAgentChat'
import { PausedBar } from '../features/enterprise/PausedBar'
import { LowTasksLine, TaskGateCards, useSignInAsked } from '../features/account/TaskGateCards'
import { useTaskGate } from '../features/account/gate'

import { tr, trRich } from '../ui/tr'
export function ContextChips({ chatId, pageShown, workTab }: { chatId: string; /** the start above the box already names the page, with its own way to leave it out */ pageShown?: boolean; /** 22 Dec 2026 (the drawing): the tab the live task works in; its page chip in the box names it already, so the same page is not named twice */ workTab?: string }) {
  const tabs = useApp(s => s.tabs)
  const prefs = useApp(s => prefsOf(s, chatId))
  const picture = usePagePicture() // the front page's small picture (main hands it over; never a private page)
  const active = useApp(s => activeTab(s))
  // POLISH: a page Acira opened for an earlier chat and left in front is not this chat's page (attach it by hand with @ if wanted)
  const leftover = useApp(s => frontTabIsAgentLeftover(s, chatId))
  const chips: Array<{ tab: TabsListItem; context: boolean; allow: boolean }> = []
  // 90 §2: a New Tab or any acira:// page is never attached and never shown
  const real = (t?: TabsListItem) => !!t && /^(https?|file):/i.test(t.url ?? '')
  if (active && real(active) && !prefs.contextDismissed && !leftover) chips.push({ tab: active, context: true, allow: true })
  const contextShown = chips.length > 0
  for (const a of prefs.attachments) {
    const tab = tabs.find(t => t.tabId === a.tabId)
    if (tab && !(contextShown && tab.tabId === active?.tabId)) chips.push({ tab, context: false, allow: a.allowActions })
  }
  if ((pageShown || (workTab !== undefined && chips[0]?.tab.tabId === workTab)) && chips[0]?.context) chips.shift()
  if (chips.length === 0) return null
  const toggleActions = (tabId: string) => patchPrefs(chatId, p => ({ attachments: p.attachments.map(a => (a.tabId === tabId ? { ...a, allowActions: !a.allowActions } : a)) }))
  return (
    <div className="ap-context" aria-label={tr("pn.chat.Dock.pagesAciraCanUse")}>
      {chips.map(({ tab, context, allow }) => (
        <Chip key={tab.tabId} data-context={context ? 'true' : undefined} icon={context && picture ? <img className="au-chip__pic" src={picture} alt="" draggable={false} /> : <Globe size={16} aria-hidden="true" />} title={tab.url} removeLabel={tr("pn.chat.Dock.remove", { tab: tab.title || 'tab' })}
          onRemove={() => (context ? patchPrefs(chatId, { contextDismissed: true }) : patchPrefs(chatId, p => ({ attachments: p.attachments.filter(a => a.tabId !== tab.tabId) })))}
          act={!context && (
            <button type="button" className="au-chip__act" aria-pressed={allow} title={allow ? tr("pn.chat.Dock.aciraMayActOnThis") : tr("pn.chat.Dock.readOnlyClickToAllow")} onClick={() => toggleActions(tab.tabId)}>{allow ? tr("pn.chat.Dock.canAct") : tr("setup.care.readOnly")}</button>
          )}>{tab.title || siteOf(tab.url) || tab.url}</Chip>
      ))}
    </div>
  )
}

/** "Use selected text": the page selection (pushed by the shell) is offered as a chip; using it takes a snapshot that rides with the next message. */
function SelectionRow({ chatId }: { chatId: string }) {
  const ctx = useApp(s => s.pageContext)
  const prefs = useApp(s => prefsOf(s, chatId))
  const text = ctx?.selection ? stripReordering(ctx.selection).trim().slice(0, MAX_SELECTION_CHARS) : ''
  const offered = !!text && !prefs.selection && prefs.selectionDismissed !== text
  if (!offered && !prefs.selection) return null
  return (
    <div className="ap-context" aria-label={tr("pn.chat.Dock.selectedText")}>
      <SelectionChip
        offered={offered ? text : undefined}
        included={prefs.selection}
        onUse={() => patchPrefs(chatId, { selection: { text, tabId: ctx?.tabId ?? null, url: ctx?.url ?? '' } })}
        onDismiss={() => patchPrefs(chatId, p => (p.selection ? { selection: undefined, selectionDismissed: p.selection.text } : { selectionDismissed: text }))}
      />
    </div>
  )
}

/** How many earlier asks of the same action class on the same site this task were answered "Allow once". */
export function repeatAsks(run: RunView, current: ApprovalRequest): number {
  return Object.values(run.approvals).filter(a => a.request.id !== current.id && a.request.actionClass === current.actionClass && a.request.origin === current.origin && a.resolved?.choice === 'allow_once').length
}

/** The Rules chip: C's live count when the rules feature is registered, else the rows of the latest task card. */
const noCount = (_chatId: string, _runId?: string): number | undefined => undefined
function RulesChipWithCount({ chatId, runId, fallback }: { chatId: string; runId?: string; fallback?: number }) {
  // The hook identity is fixed for the life of the app (the registry is static), so the hook order never changes.
  const useCount = getRegistry().useRulesChipCount ?? noCount
  const live = useCount(chatId, runId)
  return <RulesChip chatId={chatId} runId={runId} count={live || fallback} />
}

/** One pinned G card (lease / memory / schedule) with the count of the ones waiting behind it. */
function PinnedCard({ run, cards, chatId }: { run: RunView; cards: RunView['pendingCards']; chatId: string }) {
  const pending = cards[0]
  const Pinned = pending && (getRegistry().eventRenderers[pending.event.type] as ComponentType<any> | undefined)
  if (!pending || !Pinned) return null
  return (
    <div className="ap-pinned" data-pinned-kind={pending.kind}>
      <ErrorBoundary label={tr("pn.chat.Dock.thisRequest")}><Pinned event={pending.event} chatId={chatId} runId={run.runId} pinned runState={run.state} /></ErrorBoundary>
      {cards.length > 1 && <p className="ap-muted">{trRich("pn.chat.Dock.moreWaitingAfterThisOne", { value: cards.length - 1 })}</p>}
    </div>
  )
}

function usePinnedNeeds(chatId: string): ReactNode {
  const run = useStore(runsStore, s => activeRunOfChat(s, chatId))
  const proposalRun = useStore(runsStore, s => runWithProposal(s, chatId))
  // NG-4: once the run is over nothing else is pending, but a memory / schedule proposal waits for its answer (the core keeps it), so it stays pinned
  if (!run || isTerminal(run.state)) {
    return proposalRun ? <PinnedCard run={proposalRun} cards={proposalRun.pendingCards.filter(c => c.kind === 'memory' || c.kind === 'schedule')} chatId={chatId} /> : null
  }
  // an approval goes first: it takes the composer's place (PendingApproval); the other requests wait behind it, as before
  if (pendingApprovalIds(run).length > 0) return null
  const grant = run.pendingGrant
  const Consent = getRegistry().eventRenderers['grant.requested']
  if (grant && Consent) return <div className="ap-pinned"><ErrorBoundary label={tr("pn.chat.Dock.thisRequest")}><Consent event={grant} chatId={chatId} runId={run.runId} pinned runState={run.state} /></ErrorBoundary></div>
  // G's lease / memory / schedule cards: pinned while unanswered, unpinned when answered (or the run ends).
  return run.pendingCards.length > 0 ? <PinnedCard run={run} cards={run.pendingCards} chatId={chatId} /> : null
}

/** The included AI went away (credits out, signed out): say so in plain words and name what is used instead. */
function IncludedAiLost({ chatId }: { chatId: string }) {
  const lost = useApp(s => s.includedAiLost)
  const provider = useApp(s => selectedProvider(s, chatId))
  if (!lost) return null
  return (
    <p className="ap-muted ap-lostai" role="status" data-testid="acira-lost">
      {trRich("pn.chat.Dock.includedAiIsNotAvailable", { label: provider ? `. Using ${providerName(provider.kind, provider.label)}.` : '.', button: <button type="button" className="ap-link-btn" onClick={() => openSettings('plan')}>{tr("pn.chat.Dock.planAndUsage")}</button> })}</p>
  )
}

// R101 W-UX: the STP-1 "Task stopped · Resume" toast was removed. The thread's own stopped line (RunBlock StoppedLine) carries the ONE next
// step; a second, floating next step over the composer contradicted it ("Stopped before it started · Run again" next to "Resume").

/** 14.10 (INPUT1 in the real panel): a reply typed under a decision opens the field to its words; pressing the decision's own button (Allow once, Deny and send note, More) moved focus out of the field, the field fell back
 *  to one line on the press and the card's buttons dropped by the lines it lost, so the release missed the button and nothing happened. Focus that moves from the field to another control of the SAME decision keeps it open. */
export const staysInDecision = (to: EventTarget | null): boolean => to instanceof Element && !!to.closest('.ap-ask')
export const draftFocusOf = (target: EventTarget | null, was: boolean): boolean => target instanceof HTMLTextAreaElement || (was && staysInDecision(target))

export function Dock({ chatId, busy, starting, stopping, noModel, submit, retry, hideStatusError, pageShown, chatError, chatErrorAt, onChatErrorRetry }: {
  /** D11: the chat's own (transport) failure: drawn in the composer's frame, like a run that failed and like an approval. */
  chatError?: Error
  /** CARD1: when that error arrived */
  chatErrorAt?: number
  onChatErrorRetry?: () => void
  /** The start names the page itself: the box does not say it twice. */
  pageShown?: boolean
  /** A newer chat error card is shown: the status line's older error card steps aside. */
  hideStatusError?: boolean
  chatId: string
  busy: boolean
  /** UX2: the message was sent and the task has not started yet (the start waits for Acira's server): the composer shows the same light as an answer being written. */
  starting?: boolean
  stopping: boolean
  noModel: boolean
  submit: (text: string, opts?: { held?: QueuedMessage; /** agent review: the composer says the person typed these words */ typed?: true }) => Promise<void>
  /** Absent when the last words are not the person's to send again (an outside agent wrote them): no Retry / Run again. */
  retry?: () => void
}) {
  const prefs = useApp(s => prefsOf(s, chatId))
  const care = useCareWait(chatId) // B15: the chips of an old chat show nothing until its own choice is read back, then fade in (state/careWait.ts)
  const tabs = useApp(s => s.tabs)
  const run = useStore(runsStore, s => activeRunOfChat(s, chatId))
  // 14.12 clarity (C6): while the person holds the agent's tab, the browser's notice says so ("You have the tab · Give back", the B6 pair), not "Needs your OK": the same report a question card makes
  useAskingReport(run?.state === 'user_control' ? chatId : undefined, tr('pn.chat.takeover.asking'))
  // review CL-1 (23 Dec 2026): a schedule's run works in this chat: what the person types waits for it and then goes as their own task (the box says so; the tray has no Send now)
  const scheduledRun = !!run && !isTerminal(run.state) && principalOfRun(run)?.kind === 'schedule'
  // Q-UX: "Teach by showing" sits in the chip row only while the chat is new; after that "/teach" and Settings > Skills offer it (fewer chips)
  const freshChat = useStore(runsStore, s => runsOfChat(s, chatId).length === 0)
  const handle = useRef<ComposerHandle>(null)
  const [mentionOpen, setMentionOpen] = useState(false)
  const [skills, setSkills] = useState<SkillItem[]>([])
  const home = useApp(s => activeTab(s)?.profileId || s.tabs.find(t => t.visible)?.profileId)
  // @ lists tabs of the profile the person is in (other accounts are shared only through a consent card).
  const pickerTabs = home ? tabs.filter(t => t.profileId === home) : tabs
  const pending = !!run && pendingApprovalIds(run).length > 0
  const escStops = useBehaviour('behaviour.escStops')
  // D11: a failure takes the composer's frame the way an approval does: the card on top, THE divider, the reply field under it
  const statusError = useStatusErrorShown(chatId, hideStatusError)
  // FLOW2: a refused start (the typed `guard_<reason>`) is shown even while a card of this chat waits: the person's message must never leave nothing visible
  const refusedStart = !!chatError && guardReasonOf(chatError.message) !== undefined
  const notice = (!pending || refusedStart) && (!!chatError || statusError)
  // the hand-over (sign in, take over) is a card in the box like every other question; under it the box stays whole (its Stop, the page chip), as under an error
  const handover = useHandoverShown(chatId) && !pending && !notice
  const provider = useApp(s => selectedProvider(s, chatId))
  // a sheet is open in the box: the chat behind it dims and takes no press, and what it keeps free under itself does not change
  const [over, setOver] = useState(false), held = useIsOver()
  const planned = !!openRulesCardOf(run) && !pending
  // the hint is not part of the plan's leaving: it comes when that movement is over
  const hintDue = !!run && run.state === 'running' && run.steps > 0 && !pending, [hint, setHint] = useState(false)
  useEffect(() => { if (!hintDue) { setHint(false); return undefined } const t = window.setTimeout(() => setHint(true), 900); return () => window.clearTimeout(t) }, [hintDue])
  const page = useWorkPage(run?.runId), canTakeOver = useCanTakeOver(run?.runId)
  const [draftFocused, setDraftFocused] = useState(false)
  // KBD-6: the plan card waits for the person: it takes focus the way the approval card does (the card itself, not a button), unless they are typing
  const planWaiting = run?.state === 'awaiting_rules'
  useEffect(() => {
    if (!planWaiting) return
    const id = requestAnimationFrame(() => {
      if (prefsOf(appStore.get(), chatId).draft.trim()) return
      const card = document.querySelector<HTMLElement>('.au-plan')
      if (!card) return
      if (!card.hasAttribute('tabindex')) card.tabIndex = -1
      card.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(id)
  }, [planWaiting, run?.runId, chatId])
  // ATT-4: Teach by showing records the page in front; on a New Tab or a chat page there is none, so the row says why it is off
  const pageOpen = useApp(s => { const t = activeTab(s); return !!t && /^(https?|file):/i.test(t.url ?? '') })
  // R101 W-RULES A (the card light): the page "this page" would mean for the words being typed: the one in front, while it is lent to the run (the context chip is on)
  const pageUrl = useApp(s => { const t = activeTab(s); return t && /^https?:/i.test(t.url ?? '') && !prefsOf(s, chatId).contextDismissed ? t.url : undefined })
  // the light is about the message being typed: ASK3 (RULED 14 Dec 2026, founder): it stays while a run works too (the message goes to the queue and the button raises the full card for it); not while a card or a rule edit takes the words, not without a model
  const lightOn = !pending && !openRulesCardOf(run) && !noModel && !prefs.tag
  const forcedNow = useCardForce(chatId)
  const planLight = useCardLight(prefs.draft, prefs.posture, forcedNow, pageUrl)
  useCardForceReset(chatId, prefs.draft)
  // ATT-3: a file that cannot be attached says so under the composer, in plain words, not in a toast the composer may cover
  const [fileNote, setFileNote] = useState<string[]>([])
  useEffect(() => { if (fileNote.length === 0) return; const t = setTimeout(() => setFileNote([]), 9000); return () => clearTimeout(t) }, [fileNote])

  const reg = getRegistry()
  const RunForm = reg.SkillRunForm
  const [runCard, setRunCard] = useState<unknown>()
  const Teach = reg.TeachPanel
  const [teachOpen, setTeachOpen] = useState(false)

  /** /teach: start recording on the current tab (G's skills.save {teach:{action:'start'}}), then show the full panel with its Stop button. */
  const startTeach = async () => {
    if (!pageOpen) { showToast(tr("pn.chat.Dock.openAPageFirstThen")); return }
    setTeachOpen(true)
    try {
      const out = await ipc().invoke<{ ok?: boolean; message?: string; reason?: string } | undefined>('skills.save', { teach: { action: 'start' } })
      if (out && out.ok === false) showToast(out.message ?? out.reason ?? tr("pn.chat.Dock.couldnTStartRecordingOn"))
      else showToast(tr("pn.chat.Dock.recordingThisTabDoThe"))
    } catch (e) {
      showToast(e instanceof Error && e.message ? e.message : tr("pn.chat.Dock.couldnTStartRecordingOn"))
    }
  }

  // "/" menu: My skills first, then the ready-made tasks (only when the shell can open their form).
  useEffect(() => {
    let live = true
    void (async () => {
      const mine = await ipc().invoke<Array<{ id: string; name: string; description?: string }>>('skills.list').catch(() => [])
      const library = RunForm
        ? await ipc().invoke<{ ok?: boolean; cards?: Array<{ id: string; title: string; tagline?: string }> }>('skills.list', { library: true }).catch(() => undefined)
        : undefined
      if (!live) return
      const mySkills: SkillItem[] = (Array.isArray(mine) ? mine : []).map(s => ({ id: s.id, name: s.name, description: s.description }))
      const cards: SkillItem[] = (library?.cards ?? []).map(c => ({ id: `lib:${c.id}`, name: c.title, description: c.tagline ? `${tr("pn.skills.SkillsGallery.readyMade")} · ${c.tagline}` : tr("pn.skills.SkillsGallery.readyMade"), library: true, card: c }))
      // "/teach" comes first: show Acira a task once on this tab.
      const teach: SkillItem[] = Teach ? [{ id: 'teach', name: tr("pn.chat.Dock.teachByShowing"), description: tr("pn.chat.Dock.showAciraATaskOnce"), teach: true }] : []
      setSkills([...teach, ...mySkills, ...cards])
    })()
    return () => { live = false }
  }, [RunForm, Teach])

  // Files: paperclip, paste and drop anywhere on the panel. A stray drop must never navigate the panel to the file, so every
  // file drag is claimed here (and ignored when no model is connected).
  const [dropping, setDropping] = useState(false)
  const addFiles = useCallback(async (picked: File[]) => {
    const { added, errors } = await readFiles(picked, prefsOf(appStore.get(), chatId).files)
    if (added.length > 0) patchPrefs(chatId, p => ({ files: [...p.files, ...added].slice(0, 5) }))
    setFileNote(errors.slice(0, 3))
  }, [chatId])
  const removeFile = useCallback((id: string) => patchPrefs(chatId, p => ({ files: p.files.filter(f => f.id !== id) })), [chatId])
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth += 1; if (!noModel) setDropping(true) }
    const over = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = noModel ? 'none' : 'copy' }
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (depth === 0) setDropping(false) }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDropping(false)
      const dropped = Array.from(e.dataTransfer?.files ?? [])
      if (!noModel && dropped.length > 0) void addFiles(dropped)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop) }
  }, [addFiles, noModel])

  const toggleTab = (tab: TabsListItem) => patchPrefs(chatId, p => {
    const has = p.attachments.some(a => a.tabId === tab.tabId)
    const next: AttachmentRef[] = has ? p.attachments.filter(a => a.tabId !== tab.tabId) : [...p.attachments, { tabId: tab.tabId, allowActions: false }]
    return { attachments: next }
  })

  const needs = usePinnedNeeds(chatId), steppedBack = useSteppedBack()
  // BUILD 36: Esc leaves a card that WAITS on the person (a question, the plan card, a grant or a lease) and never stops the task then; a memory or schedule proposal does not pause the run and is not asking (security review)
  const asking = pending || planned || handover || (!!run && !isTerminal(run.state) && (!!run.pendingGrant || run.pendingCards.some(c => c.kind !== 'memory' && c.kind !== 'schedule')))
  const gate = useTaskGate(), signInAsked = useSignInAsked(chatId)
  const gated = (gate.kind === 'signin' && signInAsked && !busy) || (gate.kind === 'none_left' && !busy)
  // build 37: the dock's two states for the chat's sheet (ui/look.css .ap-chat[data-dock-over], ui/thread.css .ap-chat[data-asking]); they were .ap-chat:has(> .ap-dock[data-over]) and .ap-chat:has(.ap-ask)
  const dockEl = useRef<HTMLElement>(null)
  const askShown = !!(pending || notice || handover || planned || needs || gated)
  useFlagOn(dockEl, '.ap-chat', 'data-dock-over', over || held)
  useFlagOn(dockEl, '.ap-chat', 'data-asking', askShown)
  return (<>
    <PageBeside page={page} />
    <footer ref={dockEl} className="ap-dock" inert={steppedBack} data-over={over || held || undefined} aria-label={tr("pn.chat.Dock.messageAcira")} onFocusCapture={e => setDraftFocused(was => draftFocusOf(e.target, was))} onBlurCapture={e => { if (!staysInDecision(e.relatedTarget)) setDraftFocused(false) }}>
      {/* TIPS1: the first time a task runs, the Stop of the composer is explained (once; using Stop or Esc counts as seen) */}
      <Tip id="stop" relevant={!!run && run.state === 'running'} task={run?.runId} align="end">{tr('pn.tips.stop')}</Tip>
      <IncludedAiLost chatId={chatId} />
      {/* C15: not while an error card is on screen: two cards would compete exactly when there is something to act on */}
      {!notice && <RecordingChoice noModel={noModel} />}
      {!handover && <StatusLine chatId={chatId} onRetry={retry} hideError={hideStatusError} onContinue={() => void submit(CONTINUE_TEXT)} />}
      {Teach && teachOpen && (
        <div className="ap-pinned" data-teach-panel>
          <ErrorBoundary label={tr("pn.chat.Dock.teachByShowing")}>
            <Teach onSaved={name => { setTeachOpen(false); showToast(`Saved "${name}" as a skill.`) }} />
          </ErrorBoundary>
          <button type="button" className="ap-link-btn" onClick={() => setTeachOpen(false)}>{tr("taskmanager.close")}</button>
        </div>
      )}
      {RunForm && runCard !== undefined && (
        <div className="ap-pinned" data-skill-form>
          <ErrorBoundary label={tr("pn.chat.Dock.thisTask")}>
            <RunForm card={runCard} chatId={chatId} mode="run" onClose={() => setRunCard(undefined)} onDone={message => { setRunCard(undefined); showToast(message) }} />
          </ErrorBoundary>
        </div>
      )}
      {/* 98 §C.9 i: while an approval waits, it takes the composer's place: one surface, the card, THE divider, the reply field. The same
          element holds the composer either way, so the draft field is never remounted when the card comes and goes. */}
      {/* R101 W-UX (W14): `data-waiting` = the one "waiting for you" look (a soft accent glow around the whole docked unit, card + reply field) */}
      <WaitingNote chatId={chatId} />
      <Box over={over || held} className={askShown ? 'ap-slot ap-ask' : 'ap-slot'} data-testid={pending ? 'approval-slot' : undefined} data-notice={notice ? 'error' : handover ? 'handover' : undefined} data-waiting={pending && !notice ? '' : undefined} data-asking={asking ? '' : undefined}>
      {pending && <PendingApproval chatId={chatId} />}
      {needs}
      <TaskGateCards chatId={chatId} busy={busy} />
      <LowTasksLine />
      {notice && (chatError
        ? <ChatError error={chatError} quiet={busy || starting} {...(chatErrorAt !== undefined ? { errorAt: chatErrorAt } : {})} onRetry={onChatErrorRetry} onContinue={() => void submit(CONTINUE_TEXT)} providerName={provider ? providerName(provider.kind, provider.label) : undefined} />
        : <StatusError chatId={chatId} onRetry={retry} onContinue={() => void submit(CONTINUE_TEXT)} />)}
      {handover && <StatusLine chatId={chatId} />}
      <PausedBar />
      {/* the plan of a task that waits for its Run: the thread's own part draws it here (chat/boxState.ts, permissions/PermissionCard.tsx) */}
      <div ref={setPlanPlace} className="ap-planplace" />
      {/* D16 (inside the box, so nothing ever stands over the chat): the first-use line belongs to the first TASK (a run that has acted on a page), never to a plain question; it says how Esc stops it now */}
      <Coach id="first-run" show={hint}>{COACH_TEXT.firstRun(escStops)}</Coach>
      <Composer
        ref={handle}
        chatId={chatId}
        value={prefs.draft}
        onChange={draft => patchPrefs(chatId, { draft })}
        busy={busy}
        discussRules={!!openRulesCardOf(run)}
        stopping={stopping}
        disabled={noModel}
        // REVIEW H14: an error card is not a question waiting for an answer: the box stays whole under it (the page chip, +, the AI, the mode, Send), so another AI is one press away
        collapsed={(pending || planned || !!needs || gated) && !(draftFocused && prefs.draft.trim().length > 0)}
        onSubmit={submit}
        onStop={() => { dismissTip('stop'); void stopChat(chatId) }}
        tabs={pickerTabs}
        attached={prefs.attachments}
        onToggleTab={toggleTab}
        skills={skills}
        onPickSkill={s => (s.teach ? void startTeach() : s.library ? setRunCard(s.card) : patchPrefs(chatId, { skill: { kind: 'skill', id: s.id, name: s.name } }))}
        tag={prefs.tag}
        skill={prefs.skill}
        onClearTag={() => patchPrefs(chatId, { tag: undefined })}
        onClearSkill={() => patchPrefs(chatId, { skill: undefined })}
        onMentionOpenChange={setMentionOpen}
        files={prefs.files}
        onAddFiles={files => void addFiles(files)}
        onRemoveFile={removeFile}
        dropping={dropping}
        context={<><EditingRow chatId={chatId} /><ContextChips chatId={chatId} pageShown={pageShown} workTab={page && run ? page.tabId : undefined} /><SelectionRow chatId={chatId} /></>}
        followUp={!freshChat}
        onSheet={setOver}
        queue={<QueueTray chatId={chatId} submit={submit} scheduled={scheduledRun} />}
        waiting={pending}
        scheduled={scheduledRun}
        paying={pending && ['pay', 'money'].includes(shapeOf(run!.approvals[pendingApprovalIds(run!)[0]!]?.request.actionClass) ?? '')}
        answering={(!!run && run.state === 'running' && run.steps === 0) || starting === true}
        aiButton={p => <AiButton chatId={chatId} care={care} {...p} />}
        aiSheet={p => <AiSheet chatId={chatId} {...p} />}
        {...(page && run ? { pageButton: p => <PageButton page={page} {...p} />, pageSheet: p => <PageSheet run={run} page={page} {...p} /> } : {})}
        top={run && run.progress.length > 0 && !isTerminal(run.state) && <ProgressBar items={run.progress} />}
        rowEnd={canTakeOver && run && <span className="ap-takeover"><Tip id="takeover" relevant task={run.runId} align="end">{tr('pn.tips.takeOver')}</Tip><TextButton icon="hand" title={tr("agent.tip.takeOver")} onClick={() => takeOverNow(run.runId, page?.tabId ?? run.workingTab)}>{tr("agent.presence.takeOver")}</TextButton></span>}
        modeButton={p => <ModeButton posture={prefs.posture} care={care} {...p} planFirst={lightOn && planLight.card} onPlanFirst={lightOn && planLight.clickable ? () => setCardForce(chatId, !forcedNow) : undefined} />}
        onRules={() => openRulesSheet(chatId)}
        modeSheet={p => <ModeSheet posture={prefs.posture} onChange={posture => { patchPrefs(chatId, { posture, cared: true }); rememberCare(chatId) }} {...p} foot={opened => lightOn && <CardLight chatId={chatId} draft={prefs.draft} posture={opened} currentUrl={pageUrl} />} />}
        menuTop={<TabsChip count={prefs.attachments.length} open={mentionOpen} onClick={() => handle.current?.toggleTabMention()} />}
        menuMid={Teach && !teachOpen && freshChat ? pageOpen ? <ErrorBoundary label={tr("pn.chat.Dock.teachByShowing")}><Teach compact /></ErrorBoundary> : <Item disabled icon="teach" note={tr("pn.chat.Dock.openAPageFirst")} title={tr("pn.chat.Dock.openAPageFirst")} aria-label={tr("pn.chat.Dock.teachByShowingOpenA")}>{tr("pn.chat.Dock.teachByShowing")}</Item> : undefined}
        menuEnd={<>
        {getRegistry().composerChips.map((Chip, i) => <ErrorBoundary key={i} label={tr("pn.chat.Dock.thisChip")}><Chip chatId={chatId} /></ErrorBoundary>)}
        <RulesChipWithCount chatId={chatId} runId={run?.runId} fallback={run ? Object.values(run.cards).at(-1)?.rows.length : undefined} />
        </>}
      />
      </Box>
      {fileNote.length > 0 && <p className="ap-composer__note" role="status">{fileNote.join(' ')}</p>}
    </footer>
  </>)
}
