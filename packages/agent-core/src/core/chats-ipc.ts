// SPDX-License-Identifier: AGPL-3.0-only
// chats.* / tabs.list / audit.export / replay.get IPC over the Store and the runtime. Everything returned is what was
// recorded (templated events, UI messages); nothing here reads a page or a secret.

import { randomUUID } from 'node:crypto'
import type { AiHistoryImport, RunEvent, RunState, Store, TabId, TabInfo } from '../contracts'
import { buildReplay } from '../runtime/replay-of'
import { buildEvidenceHtml } from '../replay/evidence'
import type { ProtectedReplay } from '../replay/protected'
import type { FrameRow } from '../replay/recorder'
import type { ChunkEnvelope } from '../runtime/chunk-buffer'
import type { AgentRuntime } from '../runtime/types'
import { isStoredMessage, newId } from '../runtime/util'

interface ChatRow {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  homeProfileId?: string
  /** I5-B: an archived chat imported from another AI tool (Claude Code, Codex): read-only, no runs, never sent to a model. */
  readOnly?: boolean
  aiHistoryImport?: AiHistoryImport
  /** R101 UI-6 (N3): this chat is a fork of another one. The parent's chat id (the parent may be gone later: a dangling reference the lists tolerate), its title at that moment and when the fork was made. */
  forkOf?: string
  forkOfTitle?: string
  forkedAt?: number
  /** 24 Dec 2026: the run whose failure the person has seen. On the chat's own row, so it is gone with the chat; a new failure is another run and is told again. */
  failureSeen?: string
  /** B15: the chat's own choice, written by the panel on an explicit change (`chats.setCare`). An older version that opens the same data ignores the field. */
  care?: { posture: string; providerId?: string; modelId?: string; effort?: string; at: number }
}
interface RunRowLike {
  id: string
  chatId: string
  state: RunState
  startedAt: number
  endedAt?: number
  /** RULED 25 Dec 2026 (R3): it stopped at a step that needs the person, or at a limit. */
  ended?: string
  title?: string
  homeProfileId?: string
  principal?: unknown
  /** A skill's run: its posture is the skill's own, never the chat's choice (careOf passes it over). */
  fromSkill?: boolean
  /** What the run was started with (the chat's own choice at that send): see `careOf`. */
  posture?: string
  providerId?: string
  modelId?: string
  effort?: string
}
interface MessageRowLike {
  id: string
  chatId: string
  ord: number
  createdAt?: number
  ui: unknown
  /** Q-REL: a mid-turn save of a live run's assistant message (crash safety); the live stream already carries it. */
  partial?: boolean
  runId?: string
}

// SHOP4 (REAL39, Target: a toast "needs your OK" over a task that read Working): an isolated safety check that is still running ('quarantined') is the agent working (the toolbar, the tabs and the panel already say so; desktop/agent/continue-strip.cjs
// D45), not the person being needed. When the check asks something it is an approval (awaiting_approval, which outranks it). So it is not "needs you": that word drives the browser's toast and the chat list.
const NEEDS_YOU: ReadonlySet<RunState> = new Set<RunState>(['awaiting_approval', 'awaiting_rules', 'user_control'])
const MAX_EVENTS = 4000

/** HI-2: who is asking. `profileId` is set by the shell from the panel's own window (never from a payload); absent for in-process callers (tests, the phone), which see everything. */
export interface ChatsScope {
  profileId?: string
}

export interface ChatsIpcDeps {
  store: Store
  runtime: AgentRuntime
  listTabs(): Promise<TabInfo[]>
  /** Scrubs a JSON string (registered secrets, key-shaped values). */
  scrub(text: string): string
  /** The picture bytes of a stored frame (decrypted), for the evidence file. */
  readFrame?(runId: string, seq: number): Uint8Array | undefined
  /** RP-2: the stored, still sealed bytes of a protected frame (opened only by protectedReplay after the person verified). */
  readStoredFrame?(runId: string, seq: number): Uint8Array | undefined
  /** RP-2: protected frames (sensitive sites): the unlock window, the export verification. */
  protectedReplay?: ProtectedReplay
  appVersion?: string
  now?: () => number
}

/** Redacts string values only: scrubbing the JSON text itself would mangle numbers (timestamps look like card numbers). */
function scrubDeep(value: unknown, scrub: (t: string) => string): unknown {
  if (typeof value === 'string') return scrub(value)
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, scrub))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubDeep(v, scrub)]))
  return value
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
}

/** HI-3: search text folded to one code point per code point (lower case, no accents), so a match position in the folded text is the position in the original. */
export function foldForSearch(text: string): string {
  let out = ''
  for (const ch of text) {
    const base = ch.normalize('NFD')[0] ?? ch
    out += Array.from(base.toLowerCase())[0] ?? base
  }
  return out
}

/** The words a person typed, folded; at most 8, each at least 1 character. */
export function searchWords(query: string): string[] {
  return foldForSearch(query).split(/\s+/).filter(Boolean).slice(0, 8)
}

/** The text parts of a stored UI message: what the person typed and what the agent answered (never tool payloads or file bytes). */
export function messageText(ui: unknown): string {
  const parts = obj(ui).parts
  if (!Array.isArray(parts)) return ''
  return parts
    .map((p) => (obj(p).type === 'text' && typeof obj(p).text === 'string' ? (obj(p).text as string) : ''))
    .filter(Boolean)
    .join(' ')
}

/** About 90 characters of `text` around the first of `words` (found in the folded copy), on one line. */
export function snippetAround(text: string, words: readonly string[]): string {
  const folded = foldForSearch(text)
  let at = -1
  for (const w of words) {
    const i = folded.indexOf(w)
    if (i >= 0 && (at < 0 || i < at)) at = i
  }
  const start = Math.max(0, at < 0 ? 0 : at - 30)
  const raw = text.slice(start, start + 90).replace(/\s+/g, ' ').trim()
  return (start > 0 ? '... ' : '') + raw + (start + 90 < text.length ? ' ...' : '')
}

/** A stored time as a number: a damaged one (a string, null) counts as 0. */
const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** LIST1: the longest the list is built without giving the event loop back. */
const LIST_SLICE_MS = 8
const SEARCH_MAX_CHATS = 2000
const SEARCH_MAX_STEP_CHATS = 200
const SEARCH_DEFAULT_LIMIT = 30

/** The three words of how careful a chat is (the box's own). */
const CARE_POSTURES: ReadonlySet<string> = new Set(['read_only', 'ask_first', 'skip_confirmations'])
/** A model or thinking level as a name: short, plain characters (the panel checks it against what is connected when it reads it back). */
const CARE_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+ -]{0,119}$/

export function createChatsIpc(deps: ChatsIpcDeps) {
  const { store, runtime } = deps
  const now = deps.now ?? Date.now
  const chats = store.repo<ChatRow>('chats')
  const runsRepo = store.repo<RunRowLike>('runs')
  const messages = store.repo<MessageRowLike>('messages')

  const runsOf = (chatId: string): RunRowLike[] => runsRepo.list({ chatId }).filter((r) => r.chatId === chatId).sort((a, b) => a.startedAt - b.startedAt)

  /**
   * B15 ("How careful" was lost on every restart): what the person chose in this chat lives WITH the chat, not in the view. The panel keeps its per-chat choices in memory only, so a chat opened after a restart, a
   * reload, in a second view or in the full page fell back to the default (Read only came back as Ask first; a default of Act freely made every old chat act freely). The last run of the person's own agent in
   * this chat carries what that send was made with (posture, provider, model, thinking level): `chats.get` hands it over and the panel opens the chat with it. A chat that never ran has none.
   */
  const careOf = (chatId: string): { posture: string; providerId?: string; modelId?: string; effort?: string } | undefined => {
    // the chat's own field first (an explicit choice, also one made without sending, and a fork's), then what its last send was made with
    const own = chats.get(chatId)?.care
    if (own && CARE_POSTURES.has(own.posture)) return { posture: own.posture, ...(own.providerId ? { providerId: own.providerId } : {}), ...(own.modelId ? { modelId: own.modelId } : {}), ...(own.effort ? { effort: own.effort } : {}) }
    const last = runsOf(chatId).filter((r) => (r.principal as { kind?: string } | undefined)?.kind === 'agent' && r.fromSkill !== true && CARE_POSTURES.has(String(r.posture))).at(-1)
    if (!last) return undefined
    return { posture: last.posture!, ...(last.providerId ? { providerId: last.providerId } : {}), ...(last.modelId ? { modelId: last.modelId } : {}), ...(last.effort ? { effort: last.effort } : {}) }
  }

  /**
   * LIST1 (profile: the panel and the browser ask for the list on every run end and edit; reading every run row of every chat each time held the main process for ~250 ms): what a list row needs from a
   * chat's runs (its latest run, and the profile the latest run that has one was recorded with) is read once and kept until a run of that chat is written (the store's change feed). The list is then
   * the chat rows plus these facts; one recompute per changed chat, however many callers ask. A store without the feed (a test double) is read each time, as before.
   */
  interface RunFacts {
    last?: { id: string; state: RunState; startedAt: number; endedAt?: number; ended?: string }
    home?: string
  }
  const runFacts = new Map<string, RunFacts>()
  const factsFromRows = (chatId: string): RunFacts => {
    // without the rows themselves where the store can say it (a chat with many heavy runs is read in milliseconds); the same order as `runsOf`: written order, then by start (a stable sort)
    const rows = store.runBriefs?.(chatId)?.sort((a, b) => a.startedAt - b.startedAt) ?? runsOf(chatId)
    const last = rows.at(-1)
    const home = [...rows].reverse().find((r) => r.homeProfileId)?.homeProfileId
    return {
      ...(last ? { last: { id: last.id, state: last.state, startedAt: last.startedAt, ...(last.endedAt !== undefined ? { endedAt: last.endedAt } : {}), ...(last.ended ? { ended: last.ended } : {}) } } : {}),
      ...(home ? { home } : {}),
    }
  }
  const feed = typeof store.onChange === 'function'
  const factsOf = (chatId: string): RunFacts => {
    if (!feed) return factsFromRows(chatId)
    let facts = runFacts.get(chatId)
    if (!facts) {
      facts = factsFromRows(chatId)
      runFacts.set(chatId, facts)
    }
    return facts
  }
  if (feed) {
    // a run row written or deleted: that chat is read again next time (no chat id: a deleted run or a rolled-back transaction, so every chat is)
    store.onChange!('runs', ({ chatId }) => { if (chatId) runFacts.delete(chatId); else runFacts.clear() })
    // a chat row written (a rename, a pin) changes nothing about its runs; a chat that is gone leaves nothing behind; no id: a transaction was rolled back
    store.onChange!('chats', ({ id }) => { if (!id) runFacts.clear(); else if (!chats.get(id)) runFacts.delete(id) })
  }

  /**
   * HI-2: the browser profile a chat belongs to: its recorded home profile, else the profile its latest run was recorded with (older rows predate the column on the chat).
   * A row with no recorded profile at all cannot be attributed and stays visible everywhere.
   */
  const homeOf = (chat: ChatRow): string | undefined => chat.homeProfileId ?? factsOf(chat.id).home
  // HI-2 migration (once per start, idempotent): a chat saved before the profile was recorded on it takes the profile its latest run recorded.
  for (const chat of chats.list()) {
    if (chat.homeProfileId) continue
    const recorded = factsOf(chat.id).home
    if (recorded) chats.put({ ...chat, homeProfileId: recorded })
  }
  // The chat list marks a chat whose last task failed until the person has opened it (chats.failureSeen). What failed before Acira first kept this counts as seen: no list full of old marks after an update.
  const kept = store.repo<{ id: string; since: number }>('settings')
  const since = kept.get('chats.failures')?.since
  const failuresSince = typeof since === 'number' && Number.isFinite(since) ? since : now()
  if (failuresSince !== since) kept.put({ id: 'chats.failures', since: failuresSince })
  const failedUnseen = (chat: ChatRow, last: RunFacts['last']): boolean => last?.state === 'error' && chat.failureSeen !== last.id && Math.max(finite(last.endedAt), finite(last.startedAt)) > failuresSince

  /** True when the asking profile may see this chat. */
  const visible = (chat: ChatRow, scope?: ChatsScope): boolean => {
    if (!scope?.profileId) return true
    const home = homeOf(chat)
    return home === undefined || home === scope.profileId
  }
  const chatOfRun = (runId: string): ChatRow | undefined => {
    const run = runsRepo.get(runId)
    return run ? chats.get(run.chatId) : undefined
  }

  // RP-2: runs whose protected frames were opened in the current unlock window (each gets one history line per window); cleared when it locks.
  const protectedSeen = new Set<string>()
  if (deps.protectedReplay) {
    const previous = deps.protectedReplay.onLock
    deps.protectedReplay.onLock = () => {
      protectedSeen.clear()
      previous?.()
    }
  }
  /** Writes "protected snapshots were opened" into the run's history: when (the event time), which run, how (view in Acira / evidence export), how verified. */
  const auditUnlock = (runId: string, scope: 'view' | 'export', method?: string): void => {
    try {
      runtime.emitRunEvent(runId, { type: 'notice', level: 'info', tpl: 'notice.replay_unlocked', values: { scope, ...(method ? { method: method.slice(0, 20) } : {}) } } as never)
    } catch {
      /* the history line must not block the person; the unlock itself already happened */
    }
  }

  const liveRun = (chatId: string) => runtime.listRuns().find((r) => r.chatId === chatId && !['done', 'stopped', 'error', 'interrupted'].includes(r.state))

  /** The live run of each chat (the first one the runtime lists, as `liveRun` finds it), built once per call. */
  const liveRuns = (): Map<string, ReturnType<typeof liveRun>> => {
    const out = new Map<string, ReturnType<typeof liveRun>>()
    for (const r of runtime.listRuns()) if (!['done', 'stopped', 'error', 'interrupted'].includes(r.state) && !out.has(r.chatId)) out.set(r.chatId, r)
    return out
  }

  const summary = (chat: ChatRow, liveMap?: Map<string, ReturnType<typeof liveRun>>) => {
    const live = liveMap ? liveMap.get(chat.id) : liveRun(chat.id)
    const last = factsOf(chat.id).last
    const state: RunState | undefined = live?.state ?? last?.state
    return {
      id: chat.id,
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: Math.max(finite(chat.updatedAt), finite(last?.endedAt), finite(last?.startedAt)), // one damaged time made it NaN, and a NaN in the sort scrambled the order of the whole list
      ...(state ? { state } : {}),
      ...(live ? { runId: live.runId } : last ? { runId: last.id } : {}),
      needsYou: state ? NEEDS_YOU.has(state) : false,
      ...(!live && (last?.ended === 'needs_you' || last?.ended === 'limit' || last?.ended === 'away') ? { ended: last.ended } : {}), // RULED 25 Dec 2026 (R3): the list never calls such a chat done
      ...(!live && failedUnseen(chat, last) ? { failedUnseen: true } : {}),
      ...(chat.readOnly === true ? { readOnly: true } : {}),
      ...(chat.aiHistoryImport ? { aiHistoryImport: chat.aiHistoryImport } : {}),
      // R101 UI-6 (N3): a fork says whose it is (the id may be dangling after the parent was deleted; the title is the parent's when the fork was made)
      ...(chat.forkOf ? { forkOf: chat.forkOf, ...(chat.forkOfTitle ? { forkOfTitle: chat.forkOfTitle } : {}), ...(chat.forkedAt ? { forkedAt: chat.forkedAt } : {}) } : {}),
    }
  }

  /** "Title", then "Title 2", "Title 3" ...: the first free number among this parent's other forks (a fork the person renamed or deleted frees its number). */
  const forkTitle = (parent: ChatRow): string => {
    const taken = new Set(chats.list().filter((c) => c.forkOf === parent.id).map((c) => c.title))
    const base = parent.title.replace(/\s+/g, ' ').trim() || 'Chat'
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : ` ${n}`
      const title = base.slice(0, 120 - suffix.length).trimEnd() + suffix
      if (!taken.has(title)) return title
    }
  }

  /**
   * Removes chats with their runs, events, frames and messages (one chat, "delete all history"). In the real store that is everything kept under the chat's id, in every table, in the settings and in the copies beside
   * the database (store/erase.ts); SEC-REAL-2: the write-ahead log is emptied too, so a deleted chat's text is not left readable in it.
   */
  const removeChats = (ids: readonly string[]): void => {
    if (!ids.length) return
    for (const id of ids) runtime.deleteChat(id)
    const real = store as unknown as { eraseChats?(ids: readonly string[]): unknown }
    if (real.eraseChats) {
      real.eraseChats(ids)
      return
    }
    // a store that keeps rows only (a test double)
    const ext = store as unknown as { deleteRun?(runId: string): void }
    for (const id of ids) {
      for (const run of runsOf(id)) {
        ext.deleteRun?.(run.id)
        runsRepo.delete(run.id)
      }
      for (const m of messages.list({ chatId: id }).filter((x) => x.chatId === id)) messages.delete(m.id)
      chats.delete(id)
    }
  }

  function eventsOfChat(chatId: string): RunEvent[] {
    const out: RunEvent[] = []
    for (const run of runsOf(chatId)) out.push(...store.events(run.id))
    return out.length > MAX_EVENTS ? out.slice(out.length - MAX_EVENTS) : out
  }

  return {
    'chats.list': async (_payload?: unknown, scope?: ChatsScope) => {
      const liveMap = liveRuns()
      const out: Array<ReturnType<typeof summary>> = []
      // the first read of many chats (nothing kept yet) gives the main process back every few milliseconds instead of holding it for the whole list
      let sliceStart = now()
      for (const chat of chats.list()) {
        if (!visible(chat, scope)) continue
        out.push(summary(chat, liveMap))
        if (now() - sliceStart >= LIST_SLICE_MS) {
          await new Promise<void>((resolve) => setImmediate(resolve))
          sliceStart = now()
        }
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt)
    },

    'chats.get': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const chatId = typeof p.chatId === 'string' ? p.chatId : ''
      const chat = chats.get(chatId)
      if (!chat || !visible(chat, scope)) return null
      const rows = messages.list({ chatId }).filter((m) => m.chatId === chatId).sort((a, b) => a.ord - b.ord)
      const live = liveRun(chatId)
      // Whenever a run is live (started by the panel, a skill's Run now, a schedule or an external MCP session) the panel gets
      // the chunks streamed so far in the same reply, so it attaches and keeps streaming without having started the run.
      let buffered: ChunkEnvelope[] | undefined
      if (live && p.withBuffer !== false) {
        buffered = []
        const sink = buffered
        // replays everything buffered so far synchronously, then the subscription is dropped again
        runtime.attach(chatId, 0, (e) => sink.push(e))()
      }
      return {
        chat: { ...chat },
        // Q-REL: a live run's mid-turn save is left out (the buffered stream rebuilds that same message; both would show it twice).
        // After a crash the run is no longer live and the saved part of the turn shows as history.
        messages: rows.filter((m) => !(live && m.partial === true && m.runId === live.runId) && isStoredMessage(m.ui)).map((m) => m.ui), // a row that is not a message (damaged) is left out: the panel was handed `null`
        events: eventsOfChat(chatId),
        ...((): { care?: ReturnType<typeof careOf> } => { const care = careOf(chatId); return care ? { care } : {} })(),
        ...(live ? { activeRunId: live.runId } : {}),
        ...(buffered ? { buffered } : {}),
      }
    },

    /**
     * B15: the person changed how careful this chat is, or its model or thinking level (or forked a chat: the fork starts with the parent's shown choice). It is kept WITH the chat, so it holds without a
     * send and in every view. Only the three known words for the posture; a provider only when it is one this profile has (or a coding agent: `acp:`); a model and level only as plain short names; only for a chat
     * of the asking profile; the panel's channel only (never an outside agent, a schedule or a page). It writes the chat row's `care` and nothing else: no update time, no run, no rule.
     */
    'chats.setCare': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const chat = chats.get(String(p.chatId ?? ''))
      if (!chat || !visible(chat, scope)) throw new Error('not_found: That chat does not exist.')
      if (chat.readOnly === true) return { ok: false }
      if (typeof p.posture !== 'string' || !CARE_POSTURES.has(p.posture)) throw new Error('invalid: Choose Read only, Ask first or Act freely.')
      const providerId = typeof p.providerId === 'string' && p.providerId ? p.providerId.slice(0, 120) : undefined
      const knownProvider = providerId !== undefined && (/^acp:[a-z0-9._-]{1,60}$/i.test(providerId) || !!store.repo<{ id: string }>('providers').get(providerId))
      const name = (v: unknown): string | undefined => (typeof v === 'string' && CARE_NAME.test(v) ? v : undefined)
      const modelId = knownProvider ? name(p.modelId) : undefined
      const effort = knownProvider ? name(p.effort) : undefined
      chats.put({ ...chat, care: { posture: p.posture, ...(knownProvider ? { providerId } : {}), ...(modelId ? { modelId } : {}), ...(effort ? { effort } : {}), at: now() } })
      return { ok: true }
    },

    'chats.delete': async (payload: unknown, scope?: ChatsScope) => {
      const chatId = String(obj(payload).chatId ?? '')
      const mine = chats.get(chatId)
      if (!mine) return { ok: true }
      if (!visible(mine, scope)) throw new Error('not_found: That chat does not exist.') // another profile's chat: no answer that confirms it exists
      removeChats([mine.id])
      return { ok: true }
    },

    /**
     * HI-3: "Delete all history". Every chat this profile may see goes (messages, runs, events, recordings); a chat with a run still going is kept and counted, so
     * nothing is deleted under a running task. The panel asks first and the channel is panel-only (compose.ts).
     */
    'chats.deleteAll': async (_payload?: unknown, scope?: ChatsScope) => {
      const mine = chats.list().filter((c) => visible(c, scope))
      const gone = mine.filter((c) => !liveRun(c.id)).map((c) => c.id)
      removeChats(gone)
      const deleted = gone.length
      const skipped = mine.length - deleted
      return { ok: true, deleted, skipped }
    },

    /**
     * HI-3: search what was SAID, not only the titles. Every word must appear (accents and case ignored) in the same chat, in the messages first, then in the step
     * summaries ("Clicked Place order on shop.example") of the most recent chats. Returns the chat, where it matched and a short scrubbed snippet.
     */
    'chats.search': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const words = searchWords(typeof p.query === 'string' ? p.query.slice(0, 200) : '')
      if (words.join('').length < 2) return []
      const limit = Math.max(1, Math.min(100, Math.trunc(Number(p.limit)) || SEARCH_DEFAULT_LIMIT))
      const all = chats
        .list()
        .filter((c) => visible(c, scope))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, SEARCH_MAX_CHATS)
      const hits: Array<{ id: string; title: string; updatedAt: number; where: 'message' | 'step'; snippet: string }> = []
      const hasAll = (text: string): boolean => {
        const folded = foldForSearch(text)
        return words.every((w) => folded.includes(w))
      }
      const rest: ChatRow[] = []
      for (const chat of all) {
        const texts = messages
          .list({ chatId: chat.id })
          .filter((m) => m.chatId === chat.id)
          .sort((a, b) => a.ord - b.ord)
          .map((m) => messageText(m.ui))
          .filter(Boolean)
        const single = texts.find(hasAll)
        const spread = !single && hasAll(texts.join(' ')) ? texts.find((t) => words.some((w) => foldForSearch(t).includes(w))) : undefined
        const best = single ?? spread
        if (best !== undefined) hits.push({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt, where: 'message', snippet: snippetAround(best, words) })
        else rest.push(chat)
      }
      for (const chat of rest.slice(0, SEARCH_MAX_STEP_CHATS)) {
        const summaries: string[] = []
        for (const run of runsOf(chat.id)) for (const e of store.events(run.id)) if (e.type === 'step' && e.step.summary) summaries.push(e.step.summary)
        const found = summaries.find(hasAll) ?? (hasAll(summaries.join(' ')) ? summaries.find((t) => words.some((w) => foldForSearch(t).includes(w))) : undefined)
        if (found !== undefined) hits.push({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt, where: 'step', snippet: snippetAround(found, words) })
      }
      return hits
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit)
        .map((h) => ({ ...h, title: deps.scrub(h.title), snippet: deps.scrub(h.snippet) }))
    },

    'chats.failureSeen': async (payload: unknown, scope?: ChatsScope) => {
      const chat = chats.get(String(obj(payload).chatId ?? ''))
      const last = chat && visible(chat, scope) ? factsOf(chat.id).last : undefined
      if (chat && last && failedUnseen(chat, last)) chats.put({ ...chat, failureSeen: last.id })
      return { ok: true }
    },

    'chats.rename': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const chat = chats.get(String(p.chatId ?? ''))
      if (!chat || !visible(chat, scope)) throw new Error('not_found: That chat does not exist.')
      const title = String(p.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
      // UX pass FA (U1-18): renaming a chat is not activity in it: it keeps its place in the list and its "2 h ago" (the title is all that changes)
      if (title) chats.put({ ...chat, title })
      return { ok: true }
    },

    /**
     * R101 UI-6 (N3): a fork is a NEW chat that carries the conversation so far (the whole chat, or up to and including `uptoMessageId`) so the person can try another
     * way without losing this one. It copies only what the model reads to continue: the messages (new ids, same order, same times). It never copies a run, an
     * event, a recording, an approval, a grant, a task card or its rules, a page claim, a pending question or the queue: those live in the runs / events / approvals
     * tables and in the runtime's memory, none of which this touches, so the fork starts with no power of its own and a new task there raises its own card. A
     * message an external agent wrote keeps its "not the person's words" mark (it travels in the message). An imported chat is an archive and cannot be forked (its
     * text must never become model history). The parent is untouched and may be deleted later: the fork keeps its `forkOf` as a reference the lists tolerate.
     * Returns the new chat's id.
     */
    'chats.fork': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const sourceId = typeof p.chatId === 'string' ? p.chatId : ''
      const source = sourceId ? chats.get(sourceId) : undefined
      if (!source || !visible(source, scope)) throw new Error('not_found: That chat does not exist.')
      if (source.readOnly === true || source.aiHistoryImport) throw new Error('read_only: This chat was imported from another app and is read-only. Start a new chat to ask Acira.')
      const upto = p.uptoMessageId
      if (upto !== undefined && upto !== null && (typeof upto !== 'string' || !upto)) throw new Error('invalid_args: Which message?')
      const live = liveRun(sourceId)
      // the same rows chats.get shows: a live run's mid-turn save is the message still being written, not part of the conversation yet
      const rows = messages
        .list({ chatId: sourceId })
        .filter((m) => m.chatId === sourceId && !(live && m.partial === true && m.runId === live.runId))
        .sort((a, b) => a.ord - b.ord)
      let keep = rows
      if (typeof upto === 'string') {
        const idx = rows.findIndex((m) => m.id === upto || obj(m.ui).id === upto)
        if (idx < 0) throw new Error('not_found: That message is not in this chat.')
        keep = rows.slice(0, idx + 1)
      }
      const at = now()
      const id = randomUUID()
      const home = homeOf(source) ?? scope?.profileId
      const copies = keep.map((m, ord) => {
        const ui = JSON.parse(JSON.stringify(m.ui ?? {})) as Record<string, unknown>
        const msgId = newId('msg')
        ui.id = msgId
        // an answer carries {runId, chatId} of the turn that wrote it (the panel pairs the turn with that run's steps, replay and Activity): the fork has none of those runs, so the link is cut
        if (ui.metadata && typeof ui.metadata === 'object') {
          const { runId: _run, chatId: _chat, ...rest } = ui.metadata as Record<string, unknown>
          if (Object.keys(rest).length > 0) ui.metadata = rest
          else delete ui.metadata
        }
        return { id: msgId, chatId: id, role: typeof ui.role === 'string' ? ui.role : undefined, ord, createdAt: m.createdAt ?? at, ui }
      })
      store.transaction(() => {
        chats.put({
          id,
          title: forkTitle(source),
          createdAt: at,
          updatedAt: at,
          ...(home ? { homeProfileId: home } : {}),
          forkOf: source.id,
          forkOfTitle: source.title,
          forkedAt: at,
        })
        for (const copy of copies) messages.put(copy as unknown as MessageRowLike)
      })
      runtime.forkChatContent?.(source.id, id) // R101 SEC-L1: the fork holds the same content that stays on this computer
      return { chatId: id }
    },

    'tabs.list': async () =>
      (await deps.listTabs()).map((tab) => {
        const claim = runtime.tabClaim(tab.tabId as TabId)
        const openedByChat = runtime.tabOpenedByChat?.(tab.tabId as TabId)
        return { ...tab, active: tab.visible, ...(claim ? { claim } : {}), ...(openedByChat ? { openedByChat } : {}) }
      }),

    'replay.get': async (payload: unknown, scope?: ChatsScope) => {
      const runId = String(obj(payload).runId ?? '')
      if (!runId) throw new Error('invalid_run: Which run?')
      const owner = chatOfRun(runId)
      if (owner && !visible(owner, scope)) throw new Error('not_found: That run does not exist.') // screenshots of another profile's sites stay with that profile
      return buildReplay(store, runId)
    },

    // RP-2: protected frames (sensitive sites). One fresh OS verification opens them for a short window; every unlock, and every other run whose
    // protected frames are opened in that window, is written to that run's history. The compose layer allows these from the panel only.
    'replay.unlock': async (payload: unknown, scope?: ChatsScope) => {
      const runId = String(obj(payload).runId ?? '')
      const run = runId ? runsRepo.get(runId) : undefined
      const owner = run ? chats.get(run.chatId) : undefined
      if (!run || !owner || !visible(owner, scope)) throw new Error('not_found: That run does not exist.')
      const pr = deps.protectedReplay
      if (!pr) return { ok: false, code: 'unavailable', message: "Protected snapshots can't be opened on this PC." }
      const result = await pr.unlock()
      if (!result.ok) return result
      protectedSeen.clear()
      protectedSeen.add(runId)
      auditUnlock(runId, 'view', result.method)
      return { ok: true, until: result.until, remainingMs: pr.remainingMs() }
    },
    'replay.lock': async () => {
      deps.protectedReplay?.lock()
      protectedSeen.clear()
      return { ok: true }
    },
    'replay.protectedStatus': async () => ({ ok: true, unlocked: deps.protectedReplay?.isUnlocked() === true, remainingMs: deps.protectedReplay?.remainingMs() ?? 0 }),
    'replay.protectedFrame': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const runId = String(p.runId ?? '')
      const seq = Number(p.seq)
      const owner = runId ? chatOfRun(runId) : undefined
      if (!owner || !visible(owner, scope) || !Number.isInteger(seq) || seq < 0) throw new Error('not_found: That snapshot does not exist.')
      const pr = deps.protectedReplay
      if (!pr || !pr.isUnlocked()) return { ok: false, code: 'locked' }
      const row = store.repo<FrameRow>('frames').get(`${runId}:${seq}`)
      if (!row || row.runId !== runId || !row.protected) return { ok: false, code: 'not_found' }
      const sealed = deps.readStoredFrame?.(runId, seq)
      if (!sealed) return { ok: false, code: 'not_found' }
      let picture: Uint8Array
      try {
        picture = pr.open(sealed, runId, seq)
      } catch (error) {
        return { ok: false, code: String((error as Error)?.message) === 'locked' ? 'locked' : 'unreadable' }
      }
      if (!protectedSeen.has(runId)) {
        protectedSeen.add(runId)
        auditUnlock(runId, 'view')
      }
      return { ok: true, src: `data:image/jpeg;base64,${Buffer.from(picture).toString('base64')}`, remainingMs: pr.remainingMs() }
    },

    'audit.export': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      // One run as a self-contained evidence page (transcript, steps, decisions with rule ids, approvals with their screenshots, receipt): {runId, format:'html'} -> {ok, fileName, mediaType, html, frames, bytes, sha256}
      if (p.format === 'html') {
        const runId = typeof p.runId === 'string' ? p.runId : ''
        const run = runId ? runsRepo.get(runId) : undefined
        const chat = run ? chats.get(run.chatId) : undefined
        if (!run || !chat || !visible(chat, scope)) throw new Error('not_found: That run does not exist.')
        const rows = messages.list({ chatId: chat.id }).filter((m) => m.chatId === chat.id).sort((a, b) => a.ord - b.ord)
        const frameRows = store.repo<FrameRow>('frames').list({ runId: run.id }).filter((f) => f.runId === run.id)
        // RP-2: protected screenshots leave the PC only when the person verifies FOR THIS EXPORT ({includeProtected:true}); failed or cancelled = nothing exported
        let openProtected: ((row: FrameRow) => Uint8Array | undefined) | undefined
        let protectedVerifiedAt: number | undefined
        if (p.includeProtected === true && frameRows.some((f) => f.protected)) {
          const pr = deps.protectedReplay
          const opener = pr ? await pr.verifyForExport() : { ok: false as const, code: 'unavailable', message: "Protected snapshots can't be opened on this PC." }
          if (!opener.ok) return { ok: false, code: opener.code, message: opener.message }
          openProtected = (row) => {
            const sealed = deps.readStoredFrame?.(row.runId, row.seq)
            return sealed ? opener.open(sealed, row.runId, row.seq) : undefined
          }
          protectedVerifiedAt = now()
          auditUnlock(run.id, 'export', opener.method)
        }
        const file = buildEvidenceHtml({
          run: { id: run.id, chatId: run.chatId, state: run.state, startedAt: run.startedAt, endedAt: run.endedAt, ...(run.title ? { title: run.title } : {}), ...(run.principal ? { principal: run.principal as never } : {}) },
          chatTitle: chat.title,
          messages: rows.map((m) => m.ui as never),
          events: store.events(run.id),
          frames: frameRows,
          ...(deps.readFrame ? { readFrame: deps.readFrame } : {}),
          ...(openProtected ? { openProtected, protectedVerifiedAt } : {}),
          scrub: deps.scrub,
          now: now(),
          ...(deps.appVersion ? { appVersion: deps.appVersion } : {}),
        })
        return { ok: true, fileName: file.fileName, mediaType: 'text/html', html: file.html, frames: file.frames, bytes: file.bytes, sha256: file.sha256, protectedIncluded: file.protectedIncluded, protectedLeftOut: file.protectedLeftOut }
      }
      const mine = chats.list().filter((c) => visible(c, scope) && !c.aiHistoryImport) // an imported chat is somebody else's history, not something Acira's agent did
      const wanted = typeof p.chatId === 'string' ? mine.filter((c) => c.id === p.chatId) : mine
      const selected = typeof p.runId === 'string' ? wanted.filter((c) => runsOf(c.id).some((r) => r.id === p.runId)) : wanted
      // HI-3 "Export all": {messages:true} adds what was said in each chat (text only: no file bytes, no tool payloads)
      const withMessages = p.messages === true
      const out = {
        version: 1,
        exportedAt: now(),
        chats: selected.map((chat) => ({
          chat: { id: chat.id, title: chat.title, createdAt: chat.createdAt },
          ...(withMessages
            ? {
                messages: messages
                  .list({ chatId: chat.id })
                  .filter((m) => m.chatId === chat.id)
                  .sort((a, b) => a.ord - b.ord)
                  .map((m) => ({ role: String(obj(m.ui).role ?? ''), text: messageText(m.ui), ...(m.createdAt ? { at: m.createdAt } : {}) }))
                  .filter((m) => m.text),
              }
            : {}),
          runs: runsOf(chat.id)
            .filter((r) => typeof p.runId !== 'string' || r.id === p.runId)
            .map((run) => ({ run, events: store.events(run.id) })),
        })),
      }
      return scrubDeep(out, deps.scrub)
    },
  }
}
