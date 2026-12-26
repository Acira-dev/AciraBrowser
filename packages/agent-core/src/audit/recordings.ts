// SPDX-License-Identifier: AGPL-3.0-only
// Recordings (R101 W-REC, founder note W5): every recorded run of every chat in one place, and the way to delete them. Settings > Acira > Audit log > Recordings.
//
//   recordings.list      {query?, filters: {site, chatId}, cursor?, limit?, facets?} -> {ok, recordings, nextCursor?, total, facets?}   newest first
//   recordings.usage     {}                                                         -> {ok, runs, frames, bytes, retentionDays}
//   recordings.delete    {runIds: string[]}                                         -> {ok, runs, frames, bytes, skipped, usage}
//   recordings.deleteAll {}                                                         -> {ok, runs, frames, bytes, skipped, usage}
//
// A recording is the flight recorder's pictures of one run (replay/recorder.ts). The list is the Audit log's sessions that have one (the same numbers on both tabs) with what the pictures
// add: how many, how much room, and the first picture as a thumbnail. Masking never loosens here: a picture that was taken while a filled field was on screen (masked) is never recorded at all,
// and a PROTECTED snapshot (a sensitive site) is listed only as a lock: its first picture is never offered as a thumbnail, whatever the person's settings. Deleting a recording removes the pictures
// (bytes overwritten first) and their rows; the text of the run (its steps, decisions, approvals) stays in the history until the chat is deleted or the history's own retention ends.
// Panel only (compose.ts). Scoped to the asking window's browser profile like chats, replay and the Audit log; a run that is still going is never touched.

import type { RunState, Store } from '../contracts'
import type { ChatsScope } from '../core/chats-ipc'
import type { ProtectedReplay } from '../replay/protected'
import type { FrameRow } from '../replay/recorder'
import type { AuditSession, createAuditLog } from './audit-log'

export interface RecordingRow {
  runId: string
  chatId: string
  chatTitle: string
  startedAt: number
  endedAt?: number
  durationMs: number
  steps: number
  sites: string[]
  /** Recorded pictures of the run and the room they take on this computer. */
  frames: number
  bytes: number
  /** The first picture, when it is an ordinary one. Never set for a protected snapshot. */
  thumb?: { seq: number }
  /** The first picture is a protected snapshot (a sensitive site): the panel draws a lock, not a picture. */
  locked: boolean
  protectedFrames: number
  /** The run is still going: its recording cannot be deleted yet. */
  live: boolean
}

export interface RecordingsUsage { runs: number; frames: number; bytes: number; retentionDays: number }
export type SkipReason = 'busy' | 'not_found'
export interface DeleteResult { ok: true; runs: number; frames: number; bytes: number; skipped: Array<{ runId: string; reason: SkipReason }>; usage: RecordingsUsage }

export interface RecordingsDeps {
  store: Store
  log: ReturnType<typeof createAuditLog>
  /** The person's "keep snapshots for" choice, in days. */
  retentionDays(): number
  protectedReplay?: Pick<ProtectedReplay, 'release' | 'rotate'>
  onError?(where: string, error: unknown): void
}

interface ChatLike { id: string; homeProfileId?: string }
interface RunLike { id: string; chatId: string; state: RunState; startedAt: number; homeProfileId?: string }
interface FrameStore { deleteFrames?(filter?: { runId?: string; before?: number; wipe?: boolean }): number; frameCount?(runId?: string): number }

const LIVE: ReadonlySet<RunState> = new Set<RunState>(['planning', 'awaiting_rules', 'running', 'awaiting_approval', 'quarantined', 'user_control', 'stopping'])
const DELETE_MAX = 500
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

export function createRecordings(deps: RecordingsDeps) {
  const { store, log } = deps
  const chats = store.repo<ChatLike>('chats')
  const runs = store.repo<RunLike>('runs')
  const frames = store.repo<FrameRow>('frames')
  const ext = store as unknown as FrameStore

  /** The pictures a person recorded: an ephemeral frame (an approval card's, gone when the run ends) and a masked one are never a recording. */
  const recordedOf = (runId: string): FrameRow[] => frames.list({ runId }).filter((f) => f.runId === runId && !f.ephemeral && !f.masked).sort((a, b) => a.seq - b.seq)

  /** The browser profile a chat belongs to (chats-ipc.ts homeOf): its own, else the latest run's. */
  const homeOf = (chat: ChatLike): string | undefined => chat.homeProfileId ?? runs.list({ chatId: chat.id }).filter((r) => r.chatId === chat.id).sort((a, b) => b.startedAt - a.startedAt).find((r) => r.homeProfileId)?.homeProfileId

  /** May the asking window touch this run's recording? `busy`: the run is still going. `not_found`: another profile's (no answer that confirms it exists). */
  const verdict = (runId: string, scope?: ChatsScope): 'ok' | SkipReason => {
    const run = runs.get(runId)
    if (!run) return scope?.profileId ? 'not_found' : 'ok' // pictures of a run whose rows are gone: only an unscoped caller sweeps them
    const chat = chats.get(run.chatId)
    if (scope?.profileId) {
      const home = chat ? homeOf(chat) : run.homeProfileId
      if (home !== undefined && home !== scope.profileId) return 'not_found'
    }
    return LIVE.has(run.state) ? 'busy' : 'ok'
  }

  /** Every run that has recorded pictures, with how many and how big, for the runs the scope may see. */
  const tally = (scope?: ChatsScope): Map<string, { frames: number; bytes: number }> => {
    const out = new Map<string, { frames: number; bytes: number }>()
    const seen = new Map<string, boolean>()
    for (const f of frames.list()) {
      if (f.ephemeral || f.masked || typeof f.runId !== 'string') continue
      let visible = seen.get(f.runId)
      if (visible === undefined) {
        const v = verdict(f.runId, scope)
        visible = v !== 'not_found'
        seen.set(f.runId, visible)
      }
      if (!visible) continue
      const t = out.get(f.runId) ?? { frames: 0, bytes: 0 }
      t.frames += 1
      t.bytes += Number.isFinite(f.bytes) ? f.bytes : 0
      out.set(f.runId, t)
    }
    return out
  }

  const retentionDays = (): number => {
    const days = Number(deps.retentionDays())
    return Number.isFinite(days) && days > 0 ? days : 14
  }

  const usage = (scope?: ChatsScope): RecordingsUsage => {
    let frameTotal = 0
    let bytes = 0
    const all = tally(scope)
    for (const t of all.values()) { frameTotal += t.frames; bytes += t.bytes }
    return { runs: all.size, frames: frameTotal, bytes, retentionDays: retentionDays() }
  }

  const decorate = (s: AuditSession): RecordingRow => {
    const own = recordedOf(s.runId)
    const first = own[0]
    const run = runs.get(s.runId)
    const protectedFrames = own.filter((f) => f.protected).length
    // the first picture is shown as a thumbnail only when it is an ordinary one; a protected (sealed) snapshot is a lock, and its bytes are never requested
    const ordinary = first && !first.protected ? first : undefined
    return {
      runId: s.runId, chatId: s.chatId, chatTitle: s.chatTitle, startedAt: s.startedAt, ...(s.endedAt !== undefined ? { endedAt: s.endedAt } : {}), durationMs: s.durationMs, steps: s.steps, sites: [...s.sites],
      frames: own.length, bytes: own.reduce((n, f) => n + (Number.isFinite(f.bytes) ? f.bytes : 0), 0),
      ...(ordinary ? { thumb: { seq: ordinary.seq } } : {}), locked: !!first?.protected, protectedFrames,
      live: run ? LIVE.has(run.state) : false,
    }
  }

  const removeRun = (runId: string): { frames: number; bytes: number } => {
    const own = frames.list({ runId }).filter((f) => f.runId === runId)
    const bytes = own.reduce((n, f) => n + (Number.isFinite(f.bytes) ? f.bytes : 0), 0)
    const removed = typeof ext.deleteFrames === 'function' ? ext.deleteFrames({ runId, wipe: true }) : (own.forEach((f) => frames.delete(f.id)), own.length)
    try { deps.protectedReplay?.release(runId) } catch (error) { deps.onError?.('recordings.release', error) }
    return { frames: removed, bytes }
  }

  const done = (removed: string[], pictures: number, bytes: number, skipped: DeleteResult['skipped'], scope?: ChatsScope): DeleteResult => ({ ok: true, runs: removed.length, frames: pictures, bytes, skipped, usage: usage(scope) })

  const handlers = {
    'recordings.list': async (payload: unknown, scope?: ChatsScope) => {
      const out = log.sessions({ ...obj(payload), recorded: true }, scope)
      return { ok: true as const, recordings: out.sessions.map(decorate), ...(out.nextCursor ? { nextCursor: out.nextCursor } : {}), total: out.total, ...(out.facets ? { facets: out.facets } : {}) }
    },

    'recordings.usage': async (_payload?: unknown, scope?: ChatsScope) => ({ ok: true as const, ...usage(scope) }),

    /** {runIds}: those runs' recordings. The text of a run stays. A run that is still going, or one this profile cannot see, is skipped and named. */
    'recordings.delete': async (payload: unknown, scope?: ChatsScope): Promise<DeleteResult> => {
      const p = obj(payload)
      const asked = Array.isArray(p.runIds) ? p.runIds : typeof p.runId === 'string' ? [p.runId] : []
      const ids = [...new Set(asked.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 120))].slice(0, DELETE_MAX)
      if (!ids.length) throw new Error('invalid_run: Which recording?')
      const removed: string[] = []
      const skipped: DeleteResult['skipped'] = []
      let pictures = 0
      let bytes = 0
      for (const runId of ids) {
        const v = verdict(runId, scope)
        if (v !== 'ok') { skipped.push({ runId, reason: v }); continue }
        const r = removeRun(runId)
        removed.push(runId)
        pictures += r.frames
        bytes += r.bytes
      }
      return done(removed, pictures, bytes, skipped, scope)
    },

    /** Every recording this profile may see, except runs still going. With nothing left on the computer, pictures that no run row owns go too and the protected-snapshot key pair is destroyed. */
    'recordings.deleteAll': async (_payload?: unknown, scope?: ChatsScope): Promise<DeleteResult> => {
      const removed: string[] = []
      const skipped: DeleteResult['skipped'] = []
      let pictures = 0
      let bytes = 0
      // every run with any picture row (a run that only has ephemeral leftovers is not a recording, but its rows go with the rest when it is not live)
      const runIds = new Set<string>(frames.list().map((f) => f.runId).filter((id): id is string => typeof id === 'string'))
      for (const runId of runIds) {
        const v = verdict(runId, scope)
        if (v === 'not_found') continue
        if (v === 'busy') { skipped.push({ runId, reason: 'busy' }); continue }
        const r = removeRun(runId)
        if (r.frames > 0) removed.push(runId)
        pictures += r.frames
        bytes += r.bytes
      }
      if (!scope?.profileId && !skipped.length && typeof ext.deleteFrames === 'function') {
        try { ext.deleteFrames({ wipe: true }) } catch (error) { deps.onError?.('recordings.sweep', error) } // files that have no row
      }
      // the key pair of protected snapshots goes only when no picture is left on this computer (another profile's or a live run's would become unreadable)
      const left = typeof ext.frameCount === 'function' ? ext.frameCount() : frames.list().length
      if (left === 0) { try { deps.protectedReplay?.rotate() } catch (error) { deps.onError?.('recordings.rotate', error) } }
      return done(removed, pictures, bytes, skipped, scope)
    },
  }
  return { handlers, usage }
}

export type RecordingsIpc = ReturnType<typeof createRecordings>
