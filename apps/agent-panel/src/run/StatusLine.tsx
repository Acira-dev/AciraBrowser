// SPDX-License-Identifier: AGPL-3.0-only
// The status line sits directly above the composer for the states that need words and buttons there (in control, help, error, stopped
// and expired). While Acira works, the run's facts are LiveMeta under the thread's live line (98 D19); Stop is the composer's send slot.
// Hand back adapted from BrowserOS claw-app InControlBar.tsx @ a7e536e (AGPL-3.0-or-later, modified for Acira).
import { Hand, Play, RotateCcw } from '@/ui/icons'
import { tr, trRich, sayText } from '../ui/tr'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ipc } from '../ipc/client'
import { appStore, openSettings, selectedProvider, siteOf, useApp } from '../state/app'
import { activeRunOfChat, isTerminal, runsOfChat, runsStore, useRun, type RunView } from '../state/runs'
import { useStore } from '../state/store'
import { AgentLights, type AgentLightState } from '@/ui/Lights'
import { ProfileBadge } from '../ui/ProfileBadge'
import { stopChat } from '../chat/useAgentChat'
// S2: the sensitive-site list has one source in core (policy/sensitive-sites.ts); the panel asks main (rules.explain), never imports core code
import { useRecordingMode } from '../ipc/siteInfo'
import { formatCost, runCost } from './format'
import { statusLineFor } from './labels'
import { actedOnPage } from './acted'
import { StatusPreview } from './StatusPreview'
import { useRunClock } from './useElapsed'
import { withRoll } from '../ui/motion/c-Roll'
import { motionAllowed } from '../ui/usePresence'
import { pagesFeature } from './pagesFeature'
import { Tip } from '../tips/Tip'
import { dismissTip } from '../tips/tips'
import { ErrorCard, runErrorView } from '../chat/ChatError'
import { providerName } from '../features/model/providerTemplates'
import { AskCard } from '../approvals/AskCard'
import { useArmed } from '../approvals/arming'
import { useRestoreComposerFocus, userIsTyping } from '../approvals/focus'
import { comes, leaves } from '@browser/features/agent-ui/motion'
import { Icon } from '@browser/features/agent-ui/icons'
import { Key, TextButton } from '@browser/features/agent-ui/Parts'

/** The run whose state the line describes: the live one, else the latest if it ended in a state worth showing. */
export function statusRunOf(chatId: string): RunView | undefined {
  const s = runsStore.get()
  const live = activeRunOfChat(s, chatId)
  if (live) return live
  const last = runsOfChat(s, chatId).at(-1)
  if (!last) return undefined
  if (last.state === 'stopped' || last.state === 'error' || last.state === 'interrupted') return last
  if (last.state === 'done' && (last.receipt?.unknownOutcomes ?? 0) > 0) return last
  return undefined
}

export function claimedSite(run: RunView, tabs: ReturnType<typeof appStore.get>['tabs']): { site?: string; tabId?: string } {
  // FOLLOW: the run's working tab (the tab of its latest action) is THE tab; the last claim is only the fallback for a host that does not say
  const claimed = (run.workingTab && run.tabs[run.workingTab]) || Object.values(run.tabs).at(-1)
  // The latest step names the origin it acted on (StepEvent.origin); tabs.list only backs it up.
  const lastStep = [...run.timeline].reverse().find(t => t.kind === 'step' && t.step.origin)
  const fromStep = lastStep && lastStep.kind === 'step' ? siteOf(lastStep.step.origin) : undefined
  if (!claimed) return fromStep ? { site: fromStep } : {}
  // R101 W-UX: a new task in the same chat claims the chat's agent tab at once, still showing the LAST task's page: before this run has acted
  // anywhere, that page is not where it works ("Working on en.wikipedia.org" for a task about example.com)
  if (!fromStep && run.state === 'running') return { tabId: claimed.tabId }
  const tab = tabs.find(t => t.tabId === claimed.tabId)
  // A page without a web address has no site here, and the words say "the page": never its title, which the page writes itself (it could give the hand-over card its heading)
  // FOLLOW: the working tab's own address first (it moves the moment the agent goes to another site; the last step still names the previous site until the first step there)
  return { site: (run.workingTab === claimed.tabId ? siteOf(tab?.url) || undefined : undefined) ?? fromStep ?? (siteOf(tab?.url) || undefined), tabId: claimed.tabId }
}

const LIGHTS: Partial<Record<string, AgentLightState>> = { approval: 'needs', rules: 'needs', checking: 'reading', preparing: 'working', stopping: 'working' }

export const CONTINUE_TEXT = tr("pn.run.StatusLine.continueWhereYouStopped")

/** D11: a failed run is drawn in the composer's own frame (Dock puts its card in the slot, like an approval). True while there is one to draw. */
export function useStatusErrorShown(chatId: string, hideError?: boolean): boolean {
  const runId = useStore(runsStore, () => statusRunOf(chatId)?.runId)
  const run = useRun(runId)
  return !!run && run.state === 'error' && !hideError
}

/** ERR-2..5: a failed run is ONE plain-language card with the one action that works (never "Something went wrong: <error text>"). */
export function StatusError({ chatId, onRetry, onContinue }: { chatId: string; onRetry?: () => void; onContinue?: () => void }) {
  const runId = useStore(runsStore, () => statusRunOf(chatId)?.runId)
  const run = useRun(runId)
  const provider = useApp(s => (run ? selectedProvider(s, run.chatId) : undefined))
  if (!run || run.state !== 'error') return null
  // AC-16: a transient provider error that used up the automatic resumes keeps what was done: Continue picks up from the last checkpoint
  const resumable = run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && ((t.event.tpl === 'notice.run_failed' && t.event.values?.resumable === true) || t.event.tpl === 'notice.content_stop'))
  return <ErrorCard view={runErrorView(run, provider ? providerName(provider.kind, provider.label) : undefined)} onRetry={onRetry} onContinue={onContinue} resumable={resumable} role="status" {...(run.endedAt !== undefined ? { at: run.endedAt } : {})} />
}

/**
 * RP-2: while a task runs and recording is on, the person sees that it is recording. On banking, health and other sensitive sites (or ones on their own
 * list) the snapshots are protected: kept locked until they verify it's them at this PC. Only where nothing can be protected is a site not recorded.
 */
/** DSNB10 5: how long the word "Recording" stays beside the dot at the start of a run before it fades to the dot alone (milliseconds); the fade itself takes FADE_MS. */
export const REC_WORD_MS = 4000
export const REC_FADE_MS = 400
/**
 * DSNB10 5 (the team, 15 Dec 2026): the word of the recording dot is said once, for the first seconds of the run (it counts from the moment the WORK starts (DSNB11 1: the first working state after a plan card's Run, not the moment the message was sent), so a panel opened on a run that has been going for a while shows the dot
 * alone), then it fades to the dot (its words stay as the tooltip and for the screen reader). For a person who asked for less motion nothing fades: the word stays until the next state of the run, then it is gone.
 * 'on' = the word is drawn, 'fade' = it is going, undefined = the dot alone.
 */
export function useRecordingWord(since: number | undefined, stateKey: string, spent = false): 'on' | 'fade' | undefined {
  // `spent`: the run has already stopped for the person once since the work began (DSNB11 1): the word was said at the start, it is not said again when the work goes on
  const [phase, setPhase] = useState<'on' | 'fade' | 'dot'>(() => (!spent && (since === undefined || Date.now() - since < REC_WORD_MS) ? 'on' : 'dot'))
  const first = useRef(stateKey)
  const animate = motionAllowed()
  useEffect(() => {
    if (phase !== 'on' || !animate) return undefined
    const left = since === undefined ? REC_WORD_MS : Math.max(0, REC_WORD_MS - (Date.now() - since))
    const t = setTimeout(() => setPhase('fade'), left)
    return () => clearTimeout(t)
  }, [phase, animate, since])
  useEffect(() => {
    if (phase !== 'fade') return undefined
    const t = setTimeout(() => setPhase('dot'), REC_FADE_MS)
    return () => clearTimeout(t)
  }, [phase])
  useEffect(() => { if (!animate && phase === 'on' && stateKey !== first.current) setPhase('dot') }, [animate, phase, stateKey])
  return phase === 'dot' ? undefined : phase
}

function RecordingTag({ site, since, stateKey, spent }: { site?: string; /** when the run began (the word is said for its first seconds) */ since?: number; /** the run's state: with reduced motion the word stays until it changes */ stateKey?: string; /** the run has stopped for the person once since the work began: no word again */ spent?: boolean }) {
  const word = useRecordingWord(since, stateKey ?? '', spent)
  const on = useApp(s => s.settings.recordingEnabled === true)
  const excluded = useApp(s => s.settings.recordingExcludedSites)
  const host = (site ?? '').toLowerCase()
  const mode = useRecordingMode(host || undefined, Array.isArray(excluded) ? excluded.join(',') : '')
  if (!on) return null
  const skipped = mode === 'skipped'
  const title = skipped
    ? tr("pn.run.StatusLine.thisSiteCanTBe")
    : mode === 'protected'
      ? tr("pn.run.StatusLine.snapshotsOfThisSiteAre")
      : tr("pn.run.StatusLine.aciraIsSavingSnapshotsOf")
  return (
    <span className="ap-status__rec" data-skipped={skipped || undefined} data-protected={mode === 'protected' || undefined} data-testid="recording-tag" data-word={word} title={title}>
      <span className="ap-status__recdot" aria-hidden="true" /><span className="ap-status__recword">{skipped ? tr("pn.run.StatusLine.notRecordingThisSite") : mode === 'protected' ? tr("pn.run.StatusLine.recordingProtected") : tr("al.recording")}</span>
    </span>
  )
}

/**
 * 98 D19: the run bar is retired. While Acira works its facts are ONE meta line under the thread's live line, at the 24 inset:
 * where · how long · Recording (RP-2: always visible while recording is on) · Using <account> (only another profile) · Revoke <access>
 * for every grant of the run (always visible), then Take over and Watch on intent. The helpers' rows (each with its own Stop) are the Subagents block under the progress checklist (RunBlock), not here.
 * Stop stays the composer's send slot (one Stop per surface).
 */
export function LiveMeta({ run, liveText, head }: { run: RunView; /** the live sentence above (DSNB1, DSN2 2.5): a site it already names is not said again here */ liveText?: string; /** DSNB9: the right end of the live line's own row: the recording dot (its words are the tooltip, and shown where there is room) and the clock; where Acira works is in the sentence and in the tab picture */ head?: boolean }) {
  const tabs = useApp(s => s.tabs)
  // THR-2: one clock, the working time: it stops while the run waits for the person
  const clock = useRunClock(run)
  const elapsed = clock.worked
  const { site, tabId } = claimedSite(run, tabs)
  const m = statusLineFor(run, site, elapsed)
  if (m.kind !== 'running' && m.kind !== 'checking' && m.kind !== 'preparing') return null
  const cost = runCost(run.budget)
  const profile = ((run.workingTab && run.tabs[run.workingTab]) || Object.values(run.tabs).at(-1))?.profile
  const costLine = m.kind === 'running' && (cost?.includedIn
    ? <span className="ap-sr-only" data-testid="status-cost" title={tr("pn.run.StatusLine.yourSubscriptionPaysForThis")}>{trRich("pn.run.StatusLine.includedInYour", { includedIn: cost.includedIn })}</span>
    : cost?.unknown
      ? <span className="ap-sr-only" data-testid="status-cost-unknown" title={tr("pn.run.StatusLine.aciraHasNoPriceFor")}>{tr("pn.run.StatusLine.costUnknownForThisModel")}</span>
      : cost?.usd !== undefined ? <span className="ap-sr-only" data-testid="status-cost" title={tr("pn.run.StatusLine.anEstimateOfTheModel")}>{trRich("pn.run.StatusLine.soFarEstimate", { usd: formatCost(cost.usd) })}</span> : null)
  return (
    <>
      <div className="ap-livemeta" data-kind={m.kind} data-testid="live-meta" role="status" aria-live="polite">
        <span className="ap-sr-only">{m.text}</span>{/* U1-04: no page is involved yet: not "Working on the page" */}
        <span className="ap-livemeta__facts">
          {/* THR-1: "Starting" is never a label; with no site yet the line is just the clock */}
          {/* SMOOTH 31: ONE clock on screen, the one in the "Working ·" line; this line never shows a bare or second clock (the screen reader still has it above) */}
          {!head && site && !(liveText && liveText.toLowerCase().includes(site.toLowerCase())) ? <span aria-hidden="true">{site}</span> : null}
          {(m.kind === 'running' || m.kind === 'checking') && <RecordingTag site={site} since={run.workStartedAt ?? run.startedAt} stateKey={run.state} spent={run.workPausedAt !== undefined} />}
          {head && <span className="ap-livemeta__clock" aria-hidden="true">{withRoll(elapsed, elapsed)}</span>}
        </span>
        {costLine}
      </div>
      {/* GRT-5: which account is working, and the way to take its access away, on their own small row (not crowded into the grey meta line) */}
      {m.kind === 'running' && ((profile && profile.home !== true && profile.name) || run.grants.length > 0) && (
        <div className="ap-livemeta-who" data-testid="live-who">
          {profile && profile.home !== true && profile.name && <span className="ap-livemeta-who__name">{trRich("pn.run.StatusLine.using", { name: profile.name })}</span>}
          {run.grants.map(g => (
            <button key={g.id} type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-livemeta-who__revoke" data-testid="revoke-grant" onClick={() => void ipc().invoke('grants.revoke', { grantId: g.id }).catch(() => undefined)} aria-label={tr("pn.accounts.GrantsList.revokeAccessTo", { name: g.name })} title={tr("pn.run.StatusLine.takeAwayThisTaskS", { name: g.name })}>
              {trRich("pn.run.StatusLine.revoke", { name: g.name })}</button>
          ))}
        </div>
      )}
    </>
  )
}

/** The live tab card (Aside's live preview): only on a chat page too narrow for side by side, where no site is beside the chat. */
function LiveCard({ run }: { run: RunView }) {
  const surface = useApp(s => s.surface)
  const split = useApp(s => s.split === true)
  const tabs = useApp(s => s.tabs)
  if (surface !== 'page' || split || (typeof window !== 'undefined' && window.innerWidth >= 1000) || !actedOnPage(run)) return null
  const { site, tabId } = claimedSite(run, tabs)
  return (
    <div className="ap-livecard">
      <StatusPreview run={run} site={site} onWatch={tabId ? () => void ipc().invoke('tabs.activate', { tabId }).catch(() => undefined) : undefined} />
    </div>
  )
}

export function StatusLine({ chatId, onRetry, onContinue, hideError }: { chatId: string; onRetry?: () => void; /** A newer error card is on screen (ChatError): this older error state is not shown a second time. */ hideError?: boolean; /** Send CONTINUE_TEXT into this chat (AC-16: resume after a provider error). */ onContinue?: () => void }) {
  const runId = useStore(runsStore, () => statusRunOf(chatId)?.runId)
  const run = useRun(runId)
  const tabs = useApp(s => s.tabs)
  const clock = useRunClock(run)
  const elapsed = clock.worked
  const [note, setNote] = useState('')
  // AUTO1: while the countdown to an automatic continue runs, the seconds on the line tick
  const [, setTick] = useState(0)
  const counting = !!run?.takeover?.auto
  useEffect(() => {
    if (!counting) return undefined
    const timer = setInterval(() => setTick(n => n + 1), 250)
    return () => clearInterval(timer)
  }, [counting])
  if (!run) return null
  const { site, tabId } = claimedSite(run, tabs)
  const m = statusLineFor(run, site, elapsed)
  if (m.kind === 'idle' || m.kind === 'done') return null
  if (m.kind === 'error' && hideError) return null
  const watch = () => tabId && void ipc().invoke('tabs.activate', { tabId }).catch(() => undefined)
  // HUM-1: "Take over" and "Show me" bring the exact tab (its window and profile) to the front; the lock alone showed the person nothing.
  const helpTab = run.takeover?.tabId ?? tabId
  const show = () => helpTab && void ipc().invoke('tabs.activate', { tabId: helpTab }).catch(() => undefined)
  const handBack = () => { void ipc().invoke('takeover.handback', { runId: run.runId, tabId: run.takeover?.tabId ?? tabId, note: note.trim() || undefined }); setNote('') }
  // 98 D19: while Acira works the dock holds nothing of the run (its facts are the live line's meta line, LiveMeta); only a narrow chat
  // page keeps the live tab card, since no site is beside it.
  if (m.kind === 'running' || m.kind === 'checking' || m.kind === 'preparing') return <LiveCard run={run} />
  // A card asks (approval, rules); a stopped run says so once in the thread (its line with Resume / Run again, and Ask again after an unanswered
  // question): no dock line.
  if (m.kind === 'approval' || m.kind === 'rules' || m.kind === 'stopped' || m.kind === 'interrupted') return null
  // D11: a failed run is ONE plain-language card in the composer's own frame (StatusError, drawn by the Dock inside the slot)
  if (m.kind === 'error') return null
  if (m.kind === 'help' || m.kind === 'takeover') return <HandoverCard run={run} m={m} note={note} onNote={setNote} canOpen={!!helpTab} onShow={show} onOpen={() => { if (helpTab) void pagesFeature.openPage?.(helpTab) }} onHandBack={handBack} />
  return (
    <div className="ap-status" data-kind={m.kind} role="status" aria-live="polite">
      <div className="ap-status__main">
        {LIGHTS[m.kind] && <AgentLights state={LIGHTS[m.kind]} size={16} />}
        <span className="ap-status__text">{m.text}</span>
      </div>
      <div className="ap-status__actions">
        {m.controls.includes('continue') && onContinue && <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" onClick={onContinue}><Play size={14} /> {tr("setup.continue")}</button>}
        {m.controls.includes('retry') && onRetry && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={onRetry}><RotateCcw size={14} /> {tr("dl.retry")}</button>}
        {m.controls.includes('change_model') && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => openSettings('model')}>{tr("pn.chat.ChatError.changeModel")}</button>}
        {m.controls.includes('run_again') && onRetry && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={onRetry}><RotateCcw size={14} /> {tr("pn.run.RunBlock.runAgain")}</button>}
        {m.controls.includes('ask_again') && onRetry && <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" data-testid="ask-again" onClick={onRetry}><RotateCcw size={14} /> {tr("pn.run.RunBlock.askAgain")}</button>}
        {m.controls.includes('open_tab') && tabId && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={watch}>{tr("pn.run.StatusLine.openTab")}</button>}
      </div>
    </div>
  )
}

/** The sentences of a line. A stop counts only before a space (an address has stops of its own), or where the script writes no space after it. */
export const sentencesOf = (text: string): string[] => (text.match(/.+?(?:[.!?…।؟]+(?=\s|$)|[。！？]+|$)/gsu) ?? []).map(x => x.trim()).filter(Boolean)

/**
 * The hand-over: the agent needs the person on a page (a sign-in, a code, a check), or the person took its tab. The same card as every other question (approvals/AskCard.tsx): it stands in the box (the Dock puts it there),
 * comes out of it and goes back into it. What to do is the title; that the agent is paused and which site the page is REALLY on is the line under it; at most two keys, a third way out is a quiet word under them.
 * Nothing answers but a press on a key: Esc only leaves the card (app/keyboard.ts).
 */
function HandoverCard({ run, m, note, onNote, canOpen, onShow, onOpen, onHandBack }: { run: RunView; m: ReturnType<typeof statusLineFor>; note: string; onNote: (v: string) => void; canOpen: boolean; onShow: () => void; onOpen: () => void; onHandBack: () => void }) {
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { const n = card.current; comes(n); return () => leaves(n) }, [])
  // the focus rule of the question card: the card itself, never a key, and never while the person is typing; the tab the person took themselves is where they are, so nothing is taken from it
  const asks = m.kind === 'help'
  useEffect(() => { if (asks && !userIsTyping()) card.current?.focus({ preventScroll: true }) }, [asks])
  useRestoreComposerFocus()
  const t = run.takeover, tabId = t?.tabId ?? Object.keys(run.tabs)[0]
  const said = sentencesOf(m.text)
  // "The agent is paused. Please sign in on a.example, then give it back": what to do leads. A countdown and a site that refused start with what happened.
  const lead = asks && !t?.auto && !t?.refused ? said.length - 1 : 0
  const title = (said[lead] ?? m.text).replace(/[.。।]$/u, ''), rest = said.filter((_, i) => i !== lead).join(' ')
  // P1: the site the page is REALLY on, in the engine's words (read from the tab, never from the model or the page); a warning when it is not a site of the task
  const says = asks ? t?.says ?? [] : [], warn = says.some(s => s.id !== 'say.handover.on_site')
  const origin = says.map(s => sayText(s, '')).filter(Boolean).join(' ')
  const can = (c: typeof m.controls[number]) => m.controls.includes(c)
  // B6: where the run needs the person on a page the first key opens that page; without the pages feature it brings the tab to the front
  const open = (kind: 'main' | 'quiet') => pagesFeature.openPage ? <Key kind={kind} data-testid="open-page" disabled={!canOpen} onClick={onOpen}>{tr("pn.run.StatusLine.openThePage")}</Key> : <Key kind={kind} disabled={!canOpen} onClick={onShow}>{tr("signin.toastAction")}</Key>
  // this card can come up where the person has just pressed a key of the question before it, and its own keys change places when the page is ready: what lets the run go on waits its 300 ms like every other answer (opening the page needs none)
  const armed = useArmed([run.runId, m.kind, tabId, t?.reason, t?.ready, !!t?.auto, t?.refused].join(' ')), wait = { 'aria-disabled': !armed || undefined }, answer = (does: () => void) => () => { if (armed) does() }
  const back = (kind: 'main' | 'quiet') => <Key kind={kind} {...wait} onClick={answer(onHandBack)}>{tr("agent.handover.giveBack")}</Key>
  let keys: ReactNode, foot: ReactNode
  if (can('finish_without')) {
    keys = <>{open('quiet')}<Key kind="main" data-testid="answer-without" {...wait} onClick={answer(() => { void ipc().invoke('takeover.handback', { runId: run.runId, tabId, declined: true }) })}>{tr("pn.run.StatusLine.answerWithout", { site: t?.refused ?? '' })}</Key></>
    foot = <TextButton {...wait} onClick={answer(onHandBack)}>{tr("agent.handover.giveBack")}</TextButton>
  } else if (can('notyet')) {
    keys = <><Key kind="quiet" data-testid="auto-notyet" {...wait} onClick={answer(() => { void ipc().invoke('takeover.hold', { runId: run.runId, tabId }) })}>{tr("agent.handover.notYet")}</Key>{back('main')}</>
    foot = <TextButton data-testid="open-page" disabled={!canOpen} onClick={pagesFeature.openPage ? onOpen : onShow}>{pagesFeature.openPage ? tr("pn.run.StatusLine.openThePage") : tr("signin.toastAction")}</TextButton>
  } else keys = !asks ? back('main') : t?.ready ? <>{open('quiet')}{back('main')}</> : <>{back('quiet')}{open('main')}</>
  return (
    <AskCard ref={card} className="ap-handover" role="status" aria-live="polite" tabIndex={-1} data-kind={m.kind} title={title} keys={keys} foot={foot}
      line={asks ? <>{rest}{origin && !warn && <>{rest && ' '}<span data-testid="handover-origin" role="note">{origin}</span></>}</> : <span data-testid="handback-sees-tab" role="note">{tr("pn.run.StatusLine.aiSeesTabAgain")}</span>}>
      {origin && warn && <p className="ac-warn" data-testid="handover-origin" data-warn role="note"><Icon name="info" size={16} />{origin}</p>}
      <input className="ap-input" value={note} onChange={e => onNote(e.target.value)} aria-label={tr("pn.run.StatusLine.noteForAciraOptional")} placeholder={tr("pn.run.StatusLine.anythingAciraShouldKnowOptional")} />
    </AskCard>
  )
}

/** True while there is a hand-over to draw: the Dock puts its card in the box, like every other question. */
export function useHandoverShown(chatId: string): boolean {
  const runId = useStore(runsStore, () => statusRunOf(chatId)?.runId)
  const run = useRun(runId)
  return !!run && !isTerminal(run.state) && (run.takeover?.state === 'requested' || run.state === 'user_control')
}
