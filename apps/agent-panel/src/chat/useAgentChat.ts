// SPDX-License-Identifier: AGPL-3.0-only
// useChat bound to the IPC transport. Main is the source of truth for messages: opening a chat loads its snapshot,
// replays the ledger events into the run store and re-attaches to an in-flight run.
import { useChat } from '@ai-sdk/react'
import type { FileUIPart, UIMessage } from 'ai'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ipc } from '../ipc/client'
import { normalizeSnapshot } from '../ipc/normalize'
import type { AttachmentRef, ChatSnapshot, SendRequest, SendSelection } from '../ipc/types'
import { sendOptionsFor } from '@browser/features/agent-choice/cardLight'
import { takeCardForce } from './cardForce'
import { guardReasonOf, isChatBusy } from './ChatError'
import { chosenModel, noteSentWith } from '../features/model/modelChoice'
import { activeTab, appStore, frontTabIsAgentLeftover, useApp, codingAgentProviderId, loadChats, patchPrefs, prefsOf, seedCare, selectedProvider, showToast, usesCodingAgent, type QueuedMessage } from '../state/app'
import { activeRunOfChat, ingestEvents, isBlockedOnPerson, isTerminal, recordMessageRun, runsOfChat, runsStore, settleClosedProposals } from '../state/runs'
import { beginEditSend, endEditSend } from './editSending'
import { restoreQueue } from '../state/queue'
import { sendFileOf, toFileParts } from './attachments'
import { withoutCarriedParts } from './carriedParts'
import { TAIL, withDeliveries, type DeliveredMessage, type PendingNote } from './deliveries'
import { aheadId, aheadMessage, withAhead, type Ahead } from './aheadMessage'
import { forgetSend } from './sendFly'
import { isStopPhrase } from './stopPhrases'
import { matchSchedules, readAgentWords, readScheduleWords } from './scheduleWords' // the panel's copy of the core's reader (the bundle split)
import { call } from '../features/agents/model'
import { normalizeSchedules } from '../features/schedules/model'
import { normalizeMemory } from '../features/memory/model'
import { ChunkRouter, IpcChatTransport, type SendContext } from './transport'

import { tr } from '../ui/tr'
import { noteFirstMessage } from '../state/draftTitle'
import { principalOfRun } from '../run/principal'
import { forgetTypedSend, noteTypedSend, wasTypedSend } from './typedSends'

const withoutMark = (q: QueuedMessage): QueuedMessage => { const { afterSchedule: _gone, ...rest } = q; return rest }
/** 14.12 clarity (FIX 4): the schedule and memory proposals the core still holds open; undefined when either list cannot be read (then nothing is settled). */
async function openProposals(): Promise<{ schedule: Set<string>; memory: Set<string> } | undefined> {
  const [s, m] = await Promise.all([call('schedules.list', {}).catch(() => undefined), call('memory.list', {}).catch(() => undefined)])
  if (!s?.ok || !m?.ok) return undefined
  return { schedule: new Set(normalizeSchedules(s).proposals.map(p => p.id)), memory: new Set(normalizeMemory(m).proposals.map(p => p.id)) }
}
let router: ChunkRouter | undefined
export function getRouter(): ChunkRouter {
  if (!router) {
    router = new ChunkRouter()
    router.attach(ipc())
  }
  return router
}

// `card`: R101 W-RULES A, what the card light asked for THIS message (the per-message posture and forceCard; sendOptionsFor), taken by the next send of the chat
const nextSend = new Map<string, { skillId?: string; selection?: SendRequest['selection']; replaces?: string; /** OPEN-2: the tray row this message was waiting as */ trayId?: string; /** agent review: the words the composer said the person typed (the transport sends the fact only with exactly these words) */ typedText?: string; card?: { posture: SendRequest['posture']; forceCard?: boolean } }>()

/** What the next send() carries: posture, model and the tabs the run may use. */
export function buildSendContext(chatId: string): SendContext {
  const s = appStore.get()
  const prefs = prefsOf(s, chatId)
  const provider = selectedProvider(s, chatId)
  // ACP-1: a coding agent the person chose runs the task (the core hosts it under Acira's gate); a provider picked in the model chip wins for that chat
  const coding = usesCodingAgent(s, chatId) ? s.codingAgent : undefined
  // "This page" is borrowed by main itself (attachActive); only @-attached tabs are listed.
  const attachments: AttachmentRef[] = [...prefs.attachments]
  const pending = nextSend.get(chatId)
  nextSend.delete(chatId)
  // MDL-1: the model picked in the chip goes out with the message (the provider's own model is the core's default, so nothing is sent unless the person chose one)
  const mine = coding ? prefs.providerId === codingAgentProviderId(coding.id) : provider?.id === prefs.providerId
  const picked = prefs.modelId && mine ? prefs.modelId : undefined
  // MODEL-MENU: the "Thinking" level picked in the model menu goes out with the message too (the core sends it on only when the model takes it)
  // FIX-MENU: a chat that picked nothing goes out with the stored default's level and Fast switch (what its chip shows)
  const pickedEffort = coding ? (prefs.effort && mine ? prefs.effort : undefined) : chosenModel(s, chatId).effort
  // R101 W-RULES A: a message the light switched (to a plan card, or from Act freely to Ask first) goes out with that; the next one goes back to the chosen mode
  return { posture: pending?.card?.posture ?? prefs.posture, ...(pending?.card?.forceCard ? { forceCard: true } : {}), ...(pending?.replaces ? { replaces: pending.replaces } : {}), ...(pending?.trayId ? { trayId: pending.trayId } : {}), ...(pending?.typedText ? { typedText: pending.typedText } : {}), providerId: coding ? codingAgentProviderId(coding.id) : provider?.id, model: picked, ...(pickedEffort ? { effort: pickedEffort } : {}), attachments, skillId: pending?.skillId ?? prefs.skill?.id, attachActive: !prefs.contextDismissed && !frontTabIsAgentLeftover(s, chatId), selection: pending?.selection }
}

/** R101 E6: take a waiting message out of the tray. Only one that has not been handed to main can be taken back. */
export function removeQueued(chatId: string, id: string): void {
  patchPrefs(chatId, p => ({ queued: p.queued.filter(q => q.id !== id || q.sent) }))
}

/** R101 E6: Edit puts the waiting words back in the composer (before what is typed there) and takes the row away. */
export function editQueued(chatId: string, id: string): void {
  const item = prefsOf(appStore.get(), chatId).queued.find(q => q.id === id)
  if (!item || item.sent) return
  patchPrefs(chatId, p => ({
    queued: p.queued.filter(q => q.id !== id),
    draft: p.draft.trim() ? `${item.text}\n${p.draft}` : item.text,
    ...(item.files?.length ? { files: [...item.files, ...p.files].slice(0, 5) } : {}),
    ...(item.selection && !p.selection ? { selection: item.selection } : {}),
  }))
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.ap-composer__input')?.focus())
}

/**
 * PENCIL2 (SEC-R108): how many times the person has pressed a Stop that reaches a chat (per chat) or every chat (Stop all). An edited task that is about to go out as a new message reads this after its own Stop and again
 * right before it sends: a Stop pressed in between (composer, pill, toolbar, shortcut, Stop all) means the person does not want anything to start, so nothing is sent.
 */
const stopCounts = new Map<string, number>()
let stopAllCount = 0
export const stopStampOf = (chatId: string): string => `${stopAllCount}:${stopCounts.get(chatId) ?? 0}`
export function noteStop(chatId: string): void { stopCounts.set(chatId, (stopCounts.get(chatId) ?? 0) + 1) }

/** Stop the chat's active run. Idempotent in main; the stream closes when the run reports stopped. */
export async function stopChat(chatId: string, reason?: 'edit'): Promise<void> {
  noteStop(chatId) // raised in the press itself, before anything is awaited
  const run = activeRunOfChat(runsStore.get(), chatId)
  // `edit`: the stop of an edit of the plan card (the core records it as not the person's Stop: a Stop of the person's own that comes while it ends is recorded as theirs)
  await ipc().invoke('stop', { runId: run?.runId, chatId, ...(reason ? { reason } : {}) }).catch(() => undefined)
}

/** The reasons a run ends that are the person's own Stop (the panel, the toolbar, the pill, the shortcut, the phone; the app closing, signing out, deleting the chat). */
const PERSON_STOP_REASONS: ReadonlySet<string> = new Set(['user', 'phone', 'chat_deleted', 'signed_out', 'shutdown'])
/** PENCIL3: the core says the person stopped this run (whatever button they used). */
const stoppedByPerson = (runId: string | undefined): boolean => { const r = runId ? runsStore.get().runs[runId]?.stateReason : undefined; return r !== undefined && PERSON_STOP_REASONS.has(r) }

/** PENCIL1: the chat that is on screen says how an edited task goes out (its own gated submit: the same account / credits gate as the Send button), so a card deep in the thread can reach it. */
const editedSenders = new Map<string, { send: (text: string, replaces?: string, cancelled?: () => boolean, typed?: true, message?: true) => Promise<void>; original: () => UIMessage | undefined }>()
export function registerEditedSender(chatId: string, send: (text: string, replaces?: string, cancelled?: () => boolean, typed?: true, /** 14.12 clarity (C1): a sent message the person edited (not the plan card's task) */ message?: true) => Promise<void>, original: () => UIMessage | undefined = () => undefined): () => void {
  const entry = { send, original }
  editedSenders.set(chatId, entry)
  return () => { if (editedSenders.get(chatId) === entry) editedSenders.delete(chatId) }
}

/** PENCIL1: what rode with the last message sent here that lives only in memory (the composer cleared it on send): the chosen skill and the selected text as the panel had it. Recorded by every send, read by an edit of that message. */
const rides = new Map<string, { text: string; skillId?: string; selection?: SendSelection }>()
export function rememberRide(chatId: string, text: string, ride: { skillId?: string; selection?: SendSelection }): void {
  rides.set(chatId, { text, ...(ride.skillId ? { skillId: ride.skillId } : {}), ...(ride.selection ? { selection: ride.selection } : {}) })
}
const textOfMessage = (m: UIMessage | undefined): string => (m?.parts ?? []).map(p => (p.type === 'text' ? p.text : '')).join('\n').trim()

/**
 * PENCIL1: what goes along with the edited words. The words are new, what belonged to the ORIGINAL message is not: its files (they stay on it, as data) and the text the person selected on the page (kept on it by the core, or
 * as the panel sent it), and the chosen skill. The tabs attached with @, the page chip, the mode, the model and its thinking level are the chat's own settings and ride on every send. `lost` = something of the original
 * cannot be sent again (a file the core did not keep, a selection whose text is no longer known): the card says so BEFORE the save, and the words still go (without it).
 */
export function editCarryOf(chatId: string, original: UIMessage | undefined): { files: FileUIPart[]; selection?: SendSelection; skillId?: string; lost: boolean } {
  const parts = (original?.parts ?? []).filter((p): p is FileUIPart => p.type === 'file')
  const files = parts.filter(p => sendFileOf(p) !== undefined)
  const ride = rides.get(chatId)
  const same = !!ride && !!original && ride.text === textOfMessage(original)
  const stored = (original?.metadata as { selection?: { text?: unknown; url?: unknown } } | undefined)?.selection
  const selection: SendSelection | undefined = same && ride.selection ? ride.selection : stored && typeof stored.text === 'string' && stored.text ? { text: stored.text, tabId: null, url: typeof stored.url === 'string' ? stored.url : '' } : undefined
  return { files, ...(selection ? { selection } : {}), ...(same && ride.skillId ? { skillId: ride.skillId } : {}), lost: files.length < parts.length || (stored !== undefined && selection === undefined) }
}

/** PENCIL1: does the edit of this chat's task leave something of the original message behind (see editCarryOf)? Read when the pencil opens, to say so before the save. */
export function editLoses(chatId: string): boolean {
  const e = editedSenders.get(chatId)
  return e ? editCarryOf(chatId, e.original()).lost : false
}

/** How long an edited task waits for the old proposal's run to end after its Stop (the core settles a stop in about 1.5 s). */
const EDIT_STOP_WAIT_MS = 6000
function whenChatIdle(chatId: string, ms: number): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    if (!activeRunOfChat(runsStore.get(), chatId)) return resolve(true)
    let off: () => void = () => undefined
    const timer = setTimeout(() => { off(); resolve(false) }, ms)
    off = runsStore.subscribe(() => { if (!activeRunOfChat(runsStore.get(), chatId)) { clearTimeout(timer); off(); resolve(true) } })
  })
}

/**
 * PENCIL1 (the plan card's pencil): the words the person edited ARE the task. The sites and rules on the card were proposed for the OLD words, so that proposal ends here (Stop: nothing has run, and the run
 * cannot go on from the old card) and the edited words go out as a NEW message of the same chat through the normal send path, which raises a fresh card with sites and rules for THEM. The chat is named by them,
 * as the pencil always did. Resolves false when nothing was done that the person must undo: the proposal's run did not end (it is still waiting on its card) or no chat is on screen to send through.
 */
let lastTrace: Array<[string, number]> = []
/** The steps of the last edit that went out, with the ms each took from the save (for a real run to read). */
export const lastEditTrace = (): Array<[string, number]> => lastTrace
/** `typed` (agent review, 17 Dec 2026): the person typed the edit in the field (nothing pasted, dropped or filled) of words that went out typed (typedSends): the edited task keeps the composer's typed fact. */
export async function sendEditedTask(chatId: string, text: string, replaces?: string, typed?: true, /** 14.12 clarity (C1): a sent, answered message was edited: nothing works to stop, the chat keeps its name, and no plan card is forced */ message?: true): Promise<'sent' | 'failed' | 'stopped'> {
  const send = editedSenders.get(chatId)?.send
  if (!send) return 'failed'
  const oldRun = replaces ?? activeRunOfChat(runsStore.get(), chatId)?.runId
  const stopping = message ? Promise.resolve() : stopChat(chatId, 'edit') // raises the count in this very line: what is read next is the count WITH this Stop
  const stamp = stopStampOf(chatId)
  // a Stop of the person since (this panel's count, or what the core reports of the run: the person's reason on it, from any button, the phone or another window)
  const stopped = (): boolean => stopStampOf(chatId) !== stamp || stoppedByPerson(oldRun)
  // REAL53: from the save on the chat is "sending an edit": the composer offers Stop at once and the old turn is its one quiet line, until the new run is known (or the edit ends without one)
  beginEditSend(chatId, oldRun)
  // the time of each step (ms from the save), kept for the next real run: where the seconds go is read from here (console.debug '[edit-send]', and lastEditTrace())
  const t0 = Date.now()
  const trace: Array<[string, number]> = []
  const mark = (step: string): void => { trace.push([step, Date.now() - t0]) }
  let handedOver = false
  try {
    await stopping
    mark('stop answered')
    if (!(await whenChatIdle(chatId, EDIT_STOP_WAIT_MS))) { mark('old run did not end'); return stopped() ? 'stopped' : 'failed' }
    mark('old run ended')
    if (stopped()) return 'stopped'
    if (!message) await ipc().invoke('chats.rename', { chatId, title: text.replace(/\s+/g, ' ').trim().slice(0, 120) }).catch(() => undefined) // C1: an edited later message does not rename the chat
    mark('chat renamed')
    if (stopped()) return 'stopped' // the person pressed Stop while this waited: nothing starts (checked directly before the send, with nothing awaited between)
    // not awaited: the promise of a send is the whole answer. A refusal comes the way every refused send does (the error card, the words back in the box). The send checks `stopped` again right before it goes out.
    handedOver = true
    let over = false
    let off: () => void = () => undefined
    const done = (): void => { if (over) return; over = true; off(); clearTimeout(limit); endEditSend(chatId); lastTrace = trace; try { console.debug('[edit-send]', JSON.stringify(trace)) } catch { /* no console */ } }
    const limit = setTimeout(done, 60_000)
    off = runsStore.subscribe(() => { const a = activeRunOfChat(runsStore.get(), chatId); if (a && a.runId !== oldRun) { mark('new run known'); done() } }) // the new run is known: its own states take over
    mark('handed over')
    // no trailing undefined: the plan card's edit sends exactly what it always sent; only an edited message (C1) adds its flag
    void (message ? send(text, replaces, stopped, typed, message) : typed ? send(text, replaces, stopped, typed) : send(text, replaces, stopped)).catch(() => undefined).finally(done)
    return 'sent'
  } finally {
    if (!handedOver) endEditSend(chatId)
  }
}

export async function stopAllChats(): Promise<void> {
  stopAllCount += 1
  await ipc().invoke('stopAll').catch(() => undefined)
}

/** The permission card that is open for the person to refine (draft, for this task): free text typed while it is open edits IT (CH-2). */
export function openRulesCardOf(run: ReturnType<typeof activeRunOfChat>): { cardId: string } | undefined {
  if (!run || run.state !== 'awaiting_rules') return undefined
  const open = Object.values(run.cards).filter(c => c.state === 'draft' && c.target !== 'saved').at(-1)
  return open ? { cardId: open.cardId } : undefined
}

/** 14.11 (review): the quiet line a message handed to the agent waits under, from what the run is doing now: the plan card is still open (it is read when the task starts), a question waits for the person
 *  (read when they answer it), or the task works (read after this step). */
export function waitNoteOf(run: ReturnType<typeof activeRunOfChat>): Exclude<PendingNote, 'plan' | 'notSent'> {
  if (openRulesCardOf(run)) return 'start'
  return run && isBlockedOnPerson(run) ? 'answer' : 'step'
}
const sameWords = (a: string, b: string): boolean => { const n = (x: string) => x.replace(/\s+/g, ' ').trim().slice(0, 120); return n(a) === n(b) }
/** The person's words as their own bubble at once, where they were typed: after what the agent had written (inside its live message), else at the end of the thread (under the plan card). */
/** 14.11 Insider 2: do the words control one of the person's schedules? (a schedule word always; otherwise only words that are all one schedule's own, read from the live list) */
async function namesSchedule(text: string): Promise<boolean> {
  // the agent's other own things too (founder: "remove stuff like schedules etc from the chat"): the running task, a saved skill, its settings
  if (readAgentWords(text)) return true
  const words = readScheduleWords(text)
  if (!words) return false
  if (words.anchored) return true
  const out = await call('schedules.list', {})
  if (!out.ok) return false
  return !!matchSchedules(words, normalizeSchedules(out).schedules.map(s => ({ id: s.id, title: s.title, prompt: s.prompt, enabled: s.enabled })))
}

export function putBubble(chatId: string, live: ReadonlyArray<{ id: string; role: string; parts: unknown[] }>, text: string, note: PendingNote): string {
  const id = `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const last = live.at(-1)
  const at = last && last.role === 'assistant' ? { anchorId: last.id, afterParts: last.parts.length } : { anchorId: TAIL, afterParts: 0 }
  patchPrefs(chatId, p => ({ delivered: [...(p.delivered ?? []), { id, text, ...at, note, mine: true }] }))
  return id
}
const setBubbleNote = (chatId: string, id: string, note: PendingNote | undefined): void => patchPrefs(chatId, p => ({ delivered: (p.delivered ?? []).map(d => (d.id === id ? { ...d, note } : d)) }))
const dropBubble = (chatId: string, id: string): void => patchPrefs(chatId, p => ({ delivered: (p.delivered ?? []).filter(d => d.id !== id) }))

/** LAG-CHAT: how often a streaming answer may redraw the thread (ms); a token arriving inside it waits for the next redraw, never longer. */
export const STREAM_THROTTLE_MS = 32

export function useAgentChat(chatId: string) {
  const transport = useMemo(
    () => new IpcChatTransport({ ipc: ipc(), router: getRouter(), getSendContext: buildSendContext }),
    [],
  )
  // LAG-CHAT (24 Dec): the thread renders at most about 30 times a second while an answer streams, however fast the tokens come (the default re-rendered on every token)
  const chat = useChat<UIMessage>({ id: chatId, transport, throttle: STREAM_THROTTLE_MS })
  const { setMessages, resumeStream } = chat
  const chatRef = useRef(chat)
  chatRef.current = chat
  // build 36 (b): the person's message shown at once while the last answer's stream is still closing (chat/aheadMessage.ts)
  const [ahead, setAhead] = useState<Ahead | null>(null)
  // build 37: is the request in flight a send of this hook's own (a new message it has just put in the thread)? "Try again" (chat.regenerate) and an edit are not: their message was already there.
  const ownSend = useRef(false)

  // R101 E6: what was waiting in this chat's tray before the panel was reloaded or another tab's panel was shown comes back (state/queue.ts)
  useEffect(() => { void restoreQueue(chatId) }, [chatId])

  const load = useCallback(async () => {
    // 14.12 clarity (FIX 4): the proposals still open are read with the chat, so a card whose proposal is gone (answered before answers were recorded, or gone with a restart) is settled in the
    // same moment the events are replayed: it never shows as waiting
    const readAt = Date.now()
    const [raw, open] = await Promise.all([ipc().invoke<unknown>('chats.get', { chatId }).catch(() => null), openProposals()])
    const n = normalizeSnapshot(raw)
    if (!n) return null
    for (const [messageId, runId] of n.messageRuns) recordMessageRun(messageId, runId)
    ingestEvents(n.snapshot.events)
    if (open) settleClosedProposals(chatId, open, readAt)
    seedCare(chatId, n.snapshot.care) // B15: the chat's own choice (posture, model) comes back from the core with the chat
    return n.snapshot
  }, [chatId])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      // A run started outside the panel (New Tab composer) may not be persisted yet: retry briefly while events say it exists.
      for (let attempt = 0; attempt < 8 && !cancelled; attempt++) {
        const snap = await load()
        if (cancelled) return
        if (snap) {
          setMessages(snap.messages ?? [])
          if (snap.activeRunId) void resumeStream()
          return
        }
        if (!activeRunOfChat(runsStore.get(), chatId)) return
        await new Promise(r => setTimeout(r, 250))
      }
    })()
    return () => { cancelled = true }
  }, [chatId, load, setMessages, resumeStream])

  // A run that starts in this chat without our send (a ready-made task, a schedule, the New Tab composer): load the chat
  // and attach to its chunk stream so the answer still streams in.
  useEffect(() => {
    const tried = new Set<string>()
    const check = () => {
      const active = activeRunOfChat(runsStore.get(), chatId)
      if (!active || transport.attached.has(active.runId) || tried.has(active.runId)) return
      if (chatRef.current.status === 'streaming' || chatRef.current.status === 'submitted') return
      tried.add(active.runId)
      void load().then(snap => {
        if (!snap) return
        setMessages(snap.messages ?? [])
        if (snap.activeRunId) void resumeStream()
      })
    }
    check()
    return runsStore.subscribe(check)
  }, [chatId, load, resumeStream, setMessages, transport])

  const submit = useCallback(async (text: string, opts?: { skillId?: string; toAgent?: boolean; /** 14.11: the bubble the words already have in the thread (typed at the plan card): it takes the line of a handed-over message instead of a second bubble */ bubbleId?: string; /** agent review (17 Dec 2026): the composer says the person typed these words (Composer typedOnly); a new task carries it to the core */ typed?: true; /** agent review: Run again / Ask again of the last message (typed only if these words went out typed in this panel) */ again?: true; /** R101 E6: a message released from the tray (it brings its own files and selected text). */ held?: QueuedMessage; /** PENCIL1: the person's edit of the task on the plan card (sendEditedTask): a new message whose plan card comes again; what is in the composer (words, files, selection, skill, light) is not part of it and stays. `replaces` = the run of the proposal it ends (that turn is drawn as one quiet line once this message stands after it). */ edited?: boolean; /** 14.12 clarity (C1): the edit is of a sent message, not the plan card's task (no forced card) */ editedMessage?: true; replaces?: string; /** PENCIL3: true once the person pressed Stop after the save: the edited message does not go out (checked again right before it does) */ cancelled?: () => boolean }) => {
    const body = text.trim()
    if (!body) return
    lastBody.current = body
    const s = appStore.get()
    const prefs = prefsOf(s, chatId)
    const active = activeRunOfChat(runsStore.get(), chatId)
    const held = opts?.held
    const edited = opts?.edited === true
    if (edited && opts?.cancelled?.()) return
    // 14.12 clarity (C1): the person pressed Edit on their latest message and sends from the box: the words go out in that message's place (its turn folds, the core leaves its answer out)
    const editingNow = !edited && !held && !opts?.toAgent && opts?.again !== true ? prefs.editing : undefined
    if (editingNow) {
      patchPrefs(chatId, { editing: undefined, draft: '' })
      void sendEditedTask(chatId, body, editingNow.runId, opts?.typed === true ? true : undefined, true)
      return
    }
    const editedMessage = edited && opts?.editedMessage === true
    const carry = edited ? editCarryOf(chatId, [...chatRef.current.messages].reverse().find(m => m.role === 'user')) : undefined
    // R101 W-RULES A (the card light): the person's click on the light belongs to the words in the box: this message takes it (and clears it), whatever way it goes
    const clicked = !held && !edited && !opts?.toAgent ? takeCardForce(chatId) : false
    // CH-2: while the permission card is open, what the person types is about the card ("also never let it send emails"), not a message that waits for the agent.
    // Nothing applies until Run; a sentence that cannot be turned into a rule change says so and offers to send it to the agent instead.
    const open = opts?.toAgent || held ? undefined : openRulesCardOf(active)
    if (open && !prefs.tag) {
      patchPrefs(chatId, { draft: '' })
      try {
        const out = await ipc().invoke<{ understood?: boolean; notes?: Array<{ text?: string }> } | undefined>('card.discuss', { cardId: open.cardId, text: body })
        if (out && out.understood === false) {
          // 14.11: words that are not a change to the rules are the person's own bubble with one plain line (nothing has started, no model is called); the toast can still hand them to the agent, which keeps the bubble
          const bubbleId = putBubble(chatId, chatRef.current.messages, body, 'plan')
          showToast(tr("pn.chat.pending.sendOffer"), { label: tr("pn.chat.useAgentChat.sendToTheAgent"), run: () => void submit(body, { toAgent: true, bubbleId }) })
        }
      } catch {
        patchPrefs(chatId, { draft: body })
        showToast(tr("pn.chat.useAgentChat.couldnTChangeTheRules"))
      }
      return
    }
    if (prefs.tag?.kind === 'discuss') {
      const tag = prefs.tag
      patchPrefs(chatId, { tag: undefined, draft: '' })
      await ipc().invoke('card.discuss', { cardId: tag.cardId, ruleId: tag.ruleId, text: body })
      return
    }
    // Files and the selected text ride with this message only: take them now, clear them from the composer (a message released from the tray brings its own, the composer's stay).
    const files = held ? held.files ?? [] : edited ? [] : prefs.files
    const selection = held ? held.selection : edited ? carry?.selection : prefs.selection
    const attached = held || edited ? {} : { files: [] as typeof files, selection: undefined, selectionDismissed: selection?.text ?? prefs.selectionDismissed }
    if (active && !isTerminal(active.state)) {
      // R101 plat r2: an exact stop phrase ("stop", "stop please", "cancel" ... in the 13 languages) is the person pressing Stop: it goes straight to the core, which stops the run through the real Stop path
      // and shows his words as a bubble; it never waits in the tray.
      if (!held && !opts?.toAgent && isStopPhrase(body)) {
        noteStop(chatId) // a typed "stop" is the person's Stop: an edited task that waits to go out does not
        patchPrefs(chatId, { draft: '' })
        await ipc().invoke('send', { chatId, text: body, queued: true, ...buildSendContext(chatId) } satisfies SendRequest)
        return
      }
      // 14.11 Insider 2: the person's typed words about a schedule ("stop the hourly thing" in the schedule's own chat while it works) go straight to the core, which answers them at once in this chat;
      // in the tray they would go out later as an ordinary task, with a plan card
      if (!held && !opts?.toAgent && opts?.typed === true && body === prefs.draft.trim() && files.length === 0 && await namesSchedule(body)) {
        if (readAgentWords(body)?.area === 'task') noteStop(chatId) // "stop the task" is the person's Stop, as a typed "stop"
        patchPrefs(chatId, { draft: '' })
        await ipc().invoke('send', { chatId, text: body, queued: true, typed: true, ...buildSendContext(chatId) } satisfies SendRequest)
        return
      }
      if (!held && !opts?.toAgent) {
        // R101 E6: typing during a run puts the message in the tray above the composer. Nothing has left the panel: Send now hands it to main (read before its next step),
        // otherwise the next one goes out when the run finishes (the run-end effect below).
        forgetSend() // the words go into the tray, not into a bubble
        const id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
        // review CL-1 follow-up: behind a schedule's run the row carries the run it waits for (stored at once with the tray): if Acira closes first, it comes back as a draft that never goes by itself
        const afterSchedule = principalOfRun(active)?.kind === 'schedule' ? active.runId : undefined
        patchPrefs(chatId, p => ({ draft: '', queued: [...p.queued, { id, text: body, at: Date.now(), ...(files.length > 0 ? { files } : {}), ...(selection ? { selection } : {}), ...(afterSchedule ? { afterSchedule } : {}) }], ...attached }))
        return
      }
      // Send now (or "Send to the agent" from the card's toast): main reads it before its next step; the tray keeps a released row (quiet, "Sent") until the run ends, and if main refuses it is live again
      // the row leaves the tray in the same frame (it never lingers as "Sent"); the thread shows it when the agent reads it (the core says when). If the core refuses it, the row comes back.
      if (held) patchPrefs(chatId, p => ({ queued: p.queued.filter(q => q.id !== held.id) }))
      const sendFiles = toFileParts(files).map(sendFileOf).filter((f): f is NonNullable<typeof f> => !!f)
      // 14.11: it is the person's bubble in the thread now, with one quiet line until the agent has read it (the core says when: notice.queue_delivered); the line follows what the task is doing
      const hand = waitNoteOf(active)
      const bubble = opts?.bubbleId && (prefsOf(appStore.get(), chatId).delivered ?? []).some(d => d.id === opts.bubbleId) ? opts.bubbleId : undefined
      if (bubble) setBubbleNote(chatId, bubble, hand)
      const bubbleId = bubble ?? putBubble(chatId, chatRef.current.messages, body, hand)
      try {
        await ipc().invoke('send', { chatId, text: body, queued: true, ...(sendFiles.length > 0 ? { files: sendFiles } : {}), ...buildSendContext(chatId), ...(selection ? { selection } : {}), ...(held ? { trayId: held.id } : {}) } satisfies SendRequest)
      } catch (e) {
        if (bubble) setBubbleNote(chatId, bubble, 'plan'); else dropBubble(chatId, bubbleId)
        if (held) patchPrefs(chatId, p => ({ queued: [held, ...p.queued.filter(q => q.id !== held.id)] }))
        throw e
      }
      return
    }
    // The skill is read when the transport builds the request, after prefs are cleared: hand it over explicitly.
    const skillId = opts?.skillId ?? (held ? undefined : edited ? carry?.skillId : prefs.skill?.id)
    // the card light: only for the words typed in the box (never a held, "Continue" or skill-form message), reading the page the run would read; the core recomputes the same reading and wins
    // PENCIL1: the edited task is asked for a plan card again (forced: the person was shown one for the words it replaces; more caution only, as the light's own click)
    const at = activeTab(s)
    const page = at && /^https?:/i.test(at.url ?? '') && !prefs.contextDismissed && !frontTabIsAgentLeftover(s, chatId) ? at.url : undefined
    const card = !held && !opts?.toAgent && (edited || body === prefs.draft.trim()) ? sendOptionsFor(body, prefs.posture, { forced: clicked || (edited && !editedMessage), ...(page ? { currentUrl: page } : {}) }) : undefined
    const replaces = edited ? opts?.replaces : undefined
    // agent review: only the words typed in the box right now, or a plan-card edit typed in its field of words that went out typed (never a held, "Continue" or skill-form message), carry the typed fact
    // "Run again" (again) carries it only for words this panel saw go out typed; an edit only as the plan card decided (typed in its field, of words that went out typed)
    const typed = opts?.typed === true && !held && !opts?.toAgent && (edited || (opts?.again === true ? wasTypedSend(chatId, body) : body === prefs.draft.trim()))
    if (typed) noteTypedSend(chatId, body)
    else forgetTypedSend(chatId, body) // the same words without the fact: a later retry or edit of them is not typed (the core forgets them too)
    if (skillId || selection || card?.forceCard || replaces || held || typed) nextSend.set(chatId, { skillId, selection, ...(replaces ? { replaces } : {}), ...(held ? { trayId: held.id } : {}), ...(typed ? { typedText: body } : {}), ...(card?.forceCard ? { card } : {}) })
    if (!held) patchPrefs(chatId, edited ? {} : { draft: '', skill: undefined, ...attached })
    // release reds (19 Dec 2026): a row released here (Send now in the moment the task has just ended, or the run-end flush) leaves the tray before it goes out, so the flush never sends it a second time
    else patchPrefs(chatId, p => ({ queued: p.queued.filter(q => q.id !== held.id) }))
    // What the bubble shows about the selection (the engine gets the full text through `send.selection`).
    const metadata = selection ? { selection: { preview: selection.text.slice(0, 160), chars: selection.text.length, url: selection.url } } : undefined
    const parts = edited ? carry!.files : toFileParts(files)
    // The previous stream may still be closing (400 ms grace after a terminal state).
    const closing = (): boolean => chatRef.current.status === 'streaming' || chatRef.current.status === 'submitted'
    // build 36 (b): while it closes, the person's message is already in the thread: the very message that goes out after the wait (same id, same parts), so nothing is swapped when it does.
    // Not for an edit (its message replaces an older one in place).
    const own = !edited && closing() ? aheadMessage(aheadId(), parts, body, metadata) : undefined
    if (own) setAhead({ chatId, message: own })
    try {
      for (let i = 0; i < 40 && closing(); i++) await new Promise(r => setTimeout(r, 25))
      if (edited && opts?.cancelled?.()) { nextSend.delete(chatId); return } // a Stop came during the wait: nothing goes out
      if (!held) noteFirstMessage(chatId, body)
      void loadChats()
      if (edited && opts?.replaces) { const gone = opts.replaces; patchPrefs(chatId, p => ({ editedRuns: [...(p.editedRuns ?? []), gone] })) }
      rememberRide(chatId, body, { skillId, selection })
      ownSend.current = !edited
      noteSentWith(chatId) // another AI than the last message went to: the line stands before this message does
      if (own) await chatRef.current.sendMessage(own as Parameters<typeof chatRef.current.sendMessage>[0])
      else await chatRef.current.sendMessage({ text: body, ...(parts.length > 0 ? { files: parts } : {}), ...(metadata ? { metadata } : {}) })
    } finally {
      if (own) setAhead(a => (a?.message.id === own.id ? null : a))
    }
  }, [chatId])

  // When a run ends, main's persisted messages win (a message handed over with Send now was delivered by main between steps), and the tray moves on: what was
  // handed over leaves it, and when the task FINISHED the first message still waiting goes out as the next message (a stopped or failed task keeps the tray as it is).
  const submitRef = useRef(submit)
  submitRef.current = submit
  useEffect(() => {
    let wasActive = !!activeRunOfChat(runsStore.get(), chatId)
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      const kept = prefsOf(appStore.get(), chatId).queued.filter(q => !q.sent)
      const ended = runsOfChat(runsStore.get(), chatId).at(-1)
      const afterSchedule = !!ended && principalOfRun(ended)?.kind === 'schedule'
      // review CL-1 follow-up: a scheduled run cut off by Acira closing (interrupted) sends nothing: what waited for it stays as a draft ("Not sent yet")
      if (afterSchedule && ended.state === 'interrupted') {
        patchPrefs(chatId, { queued: kept.map(q => (q.afterSchedule === ended.runId ? { ...withoutMark(q), closed: true as const } : q)) })
        return
      }
      // review CL-1 (23 Dec 2026): a schedule's run never took the tray's words; however it ended (done, Stop, a failure), the first one now goes as the person's own task. A draft a restart left
      // (`closed`) never goes by itself.
      const finished = (ended?.state === 'done' || afterSchedule) && !activeRunOfChat(runsStore.get(), chatId)
      const next = finished ? kept.find(q => !q.closed) : undefined
      // the rest now wait like any row (for the person's own task), without the scheduled run's mark
      const rest = (next ? kept.filter(q => q.id !== next.id) : kept).map(q => (afterSchedule && q.afterSchedule === ended.runId ? withoutMark(q) : q))
      patchPrefs(chatId, { queued: rest })
      if (next) void submitRef.current(next.text, { held: next }).catch(() => patchPrefs(chatId, p => ({ queued: [next, ...p.queued] })))
    }
    const off = runsStore.subscribe(() => {
      const now = !!activeRunOfChat(runsStore.get(), chatId)
      if (wasActive && !now) {
        timer = setTimeout(() => {
          void load().then(snap => {
            if (snap && (snap.messages?.length ?? 0) >= chatRef.current.messages.length) { setMessages(snap.messages ?? []); patchPrefs(chatId, { delivered: [] }) }
            flush()
          })
        }, 350)
      }
      wasActive = now
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [chatId, load, setMessages])

  // R101 plat r2: the core says when the agent read a message that was handed over while it worked (the words, and how many parts its live message had): the bubble goes into the thread there.
  const seenDelivered = useRef(new Set<string>())
  useEffect(() => {
    seenDelivered.current = new Set()
    const look = (): void => {
      // the newest run of the chat, also one that has just ended (a stop phrase ends the run in the same breath as it is delivered)
      const run = runsOfChat(runsStore.get(), chatId).at(-1)
      if (!run) return
      for (const item of run.timeline) {
        if (item.kind !== 'event' || item.event.type !== 'notice' || item.event.tpl !== 'notice.queue_delivered') continue
        const v = item.event.values ?? {}
        const id = typeof v.id === 'string' ? v.id : ''
        const text = typeof v.text === 'string' ? v.text : ''
        if (!id || !text || seenDelivered.current.has(id)) continue
        seenDelivered.current.add(id)
        const live = chatRef.current.messages
        const anchor = [...live].reverse().find(m => m.role === 'assistant')
        // 14.11: the words already stand in the thread as the person's bubble where they were typed (with a quiet line): the agent has read them now, the line goes and the bubble stays put; only one that had no place yet (the end of the thread) takes the place it was read at
        const mine = (prefsOf(appStore.get(), chatId).delivered ?? []).find(d => d.note && d.note !== 'plan' && d.note !== 'notSent' && sameWords(d.text, text))
        if (mine) {
          const readAt = mine.anchorId === TAIL && anchor ? { anchorId: anchor.id, afterParts: typeof v.afterParts === 'number' ? v.afterParts : anchor.parts.length } : {}
          patchPrefs(chatId, p => ({ queued: p.queued.filter(q => q.text !== text || !q.sent), delivered: (p.delivered ?? []).map(d => (d.id === mine.id ? { ...d, ...readAt, note: undefined } : d)) }))
          continue
        }
        if (!anchor) continue // nothing of the agent's is on screen yet to sit in: the saved transcript shows the bubble when the run ends
        const afterParts = typeof v.afterParts === 'number' ? v.afterParts : anchor.parts.length
        patchPrefs(chatId, p => ({ queued: p.queued.filter(q => q.text !== text || !q.sent), delivered: [...(p.delivered ?? []), { id, text, anchorId: anchor.id, afterParts }] }))
      }
    }
    // 14.11: the quiet line of a message that waits follows what the task does (the plan card ran or closed: the words typed there were not sent; the question was answered: after this step)
    const lines = (): void => {
      const cur = prefsOf(appStore.get(), chatId).delivered
      if (!cur || !cur.some(d => d.note)) return
      const act = activeRunOfChat(runsStore.get(), chatId)
      const next = cur.map((d): DeliveredMessage => {
        if (d.note === 'plan') return openRulesCardOf(act) ? d : { ...d, note: 'notSent' }
        if (d.note === 'start' || d.note === 'step' || d.note === 'answer') { const n = waitNoteOf(act); return n === d.note || !act ? d : { ...d, note: n } }
        return d
      })
      if (next.some((d, i) => d !== cur[i])) patchPrefs(chatId, { delivered: next })
    }
    look()
    lines()
    return runsStore.subscribe(() => { look(); lines() })
  }, [chatId])
  const delivered = useApp(s => prefsOf(s, chatId).delivered)
  // 14.10: a retry turn after a provider failure is a new message that carries the parts before it (carriedParts.ts); they are shown once, and before the delivered bubbles are placed (their part counts are the new turn's)
  const messages = useMemo(() => withAhead(withDeliveries(withoutCarriedParts(chat.messages), delivered), chat.messages, ahead, chatId), [chat.messages, delivered, ahead, chatId])
  // the live list holds it now (the same id): the message shown ahead is done at once, so a later reload of the list from main (other ids) can never bring it back as a second bubble
  useEffect(() => { if (ahead && chat.messages.some(m => m.id === ahead.message.id)) setAhead(null) }, [ahead, chat.messages])

  // MOTION-A5: Stop pressed while the message was still in the check with Acira's safety server (core: `start_stopped`). It is the person's own Stop, not a failure: no error card; the unsent message
  // leaves the thread and its words go back into the box (unless something else was typed), so the composer is usable again and nothing ran, was charged or reached a model.
  useEffect(() => {
    const e = chat.error
    const stopped = !!e && /start_stopped|stopped before it started/i.test(e.message)
    // build 36 (d): the chat refused a second worker (the core's `acp_busy`): the message was never sent. Its bubble leaves the thread (nobody would answer it) and its words go back into the box,
    // as for a Stop; the card stays, it says why ("This chat is still working").
    const refused = !!e && isChatBusy(e.message)
    const mine = ownSend.current
    if (e) ownSend.current = false
    if (!e || (!stopped && !refused)) return
    // build 37: only a send of its own takes its bubble back. "Try again" (chat.regenerate) resends a message that is already in the chat and stored: refused as busy, or stopped by the person
    // while it was starting, it stays where it is (after a restart its words could not even be given back) and the box is left alone. A refusal keeps its card, which says why; the person's own Stop
    // is no failure and shows none, as before.
    if (!mine) { if (stopped) chat.clearError(); return }
    const words = lastBody.current
    setMessages(prev => {
      const i = prev.map(m => m.role).lastIndexOf('user')
      // refused: the bubble taken back is the very one this send put there (its words are the words that go back into the box)
      if (i < 0 || (refused && !sameWords(prev[i]!.parts.map(p => (p.type === 'text' ? p.text : '')).join(''), words))) return prev
      return prev.filter((_, k) => k !== i)
    })
    if (stopped) chat.clearError()
    if (words && !prefsOf(appStore.get(), chatId).draft.trim()) patchPrefs(chatId, { draft: words })
  }, [chat.error, chatId]) // eslint-disable-line react-hooks/exhaustive-deps
  // When the current error arrived: an older run's error card must not sit under a newer one (ChatView compares this with the run's own end time).
  const [errorAt, setErrorAt] = useState(0)
  // FLOW2: a refused start keeps the person's words: they go back into the box (nothing lost) unless something else has been typed meanwhile
  const lastBody = useRef('')
  useEffect(() => {
    const e = chat.error
    if (!e || !lastBody.current || guardReasonOf(e.message) === undefined) return
    const words = lastBody.current
    if (!prefsOf(appStore.get(), chatId).draft.trim()) patchPrefs(chatId, { draft: words })
  }, [chat.error, chatId])
  const seenError = useRef<Error | undefined>(undefined)
  useEffect(() => {
    if (!chat.error) { seenError.current = undefined; return }
    if (chat.error !== seenError.current) { seenError.current = chat.error; setErrorAt(Date.now()) }
  }, [chat.error])
  return { messages, status: chat.status, error: chat.error, errorAt, submit, retry: () => { ownSend.current = false; return chat.regenerate() }, clearError: chat.clearError }
}
