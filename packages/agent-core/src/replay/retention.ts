// SPDX-License-Identifier: AGPL-3.0-only
// HI-3: how long the detailed activity of a FINISHED run (its events: steps, decisions, approvals, receipt) is kept. The chat's messages stay until the person deletes the chat;
// recordings (screenshots) have their own picker. The activity is never kept for a shorter time than the recordings it explains (a replay needs both), so this is tied to
// the recording retention: the effective time is the longer of the two.

import type { RunState, Store } from '../contracts'

const DAY_MS = 24 * 60 * 60 * 1000

/** Choices offered in Settings; 0 means "until I delete it". */
export const EVENT_RETENTION_CHOICES = [0, 30, 90, 365] as const
export const DEFAULT_EVENT_RETENTION_DAYS = 90

/** The stored setting as one of the offered choices (anything else falls back to the default). */
export function eventRetentionDays(value: unknown): number {
  // a real number only: null, '' and false would read as 0 ("keep forever"), which an unset or broken setting must never mean
  const days = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return (EVENT_RETENTION_CHOICES as readonly number[]).includes(days) ? days : DEFAULT_EVENT_RETENTION_DAYS
}

/** Milliseconds finished runs keep their events, or undefined for "forever". Never shorter than the recordings' own retention. */
export function eventRetentionMs(eventDays: number, recordingDays: number): number | undefined {
  if (!(eventDays > 0)) return undefined
  const recording = Number.isFinite(recordingDays) && recordingDays > 0 ? recordingDays : 0
  return Math.max(eventDays, recording) * DAY_MS
}

interface RunRow {
  id: string
  state: RunState
  startedAt: number
  endedAt?: number
}

const FINISHED: ReadonlySet<RunState> = new Set<RunState>(['done', 'stopped', 'error', 'interrupted'])

/** What an AgentStore offers beyond contracts.Store (duck-typed: absent on the in-memory test store). */
interface EventStoreExt {
  deleteEvents?(runId: string): number
}

/**
 * Deletes the events of finished runs older than `retentionMs` (by the time they ended). The run row and the chat's messages stay, so the conversation still reads;
 * only the step-by-step detail is gone. A run that is still going, or one the caller names in `live`, is never touched. Returns how many runs lost their events.
 */
export function sweepEvents(store: Store, o: { retentionMs: number | undefined; now: number; live?: ReadonlySet<string> }): number {
  if (o.retentionMs === undefined) return 0
  const ext = store as unknown as EventStoreExt
  if (typeof ext.deleteEvents !== 'function') return 0
  const cutoff = o.now - o.retentionMs
  let pruned = 0
  for (const run of store.repo<RunRow>('runs').list()) {
    if (!FINISHED.has(run.state) || o.live?.has(run.id)) continue
    if ((run.endedAt ?? run.startedAt) >= cutoff) continue
    try {
      if (ext.deleteEvents(run.id) > 0) pruned++
    } catch {
      /* one run's rows failing never stops the sweep */
    }
  }
  return pruned
}
