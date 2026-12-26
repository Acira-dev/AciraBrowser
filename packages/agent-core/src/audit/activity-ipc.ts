// SPDX-License-Identifier: AGPL-3.0-only
// The activity.* IPC channels (list, get, export) over the read-only activity index. Panel-only (compose.ts): an external agent, the phone and a remote channel cannot
// read the person's whole history. Every reply is template-only and scrubbed, exactly as audit.export is; nothing here writes or decides anything.

import type { ChatsScope } from '../core/chats-ipc'
import { type ActivityDeps, createActivityIndex, entriesToCsv } from './activity'

export interface ActivityIpcDeps extends ActivityDeps {
  /** One run's full scrubbed ledger (the existing audit.export {runId}); used for "this task" as JSON. */
  exportRun(runId: string, scope?: ChatsScope): Promise<unknown>
}

const MAX_EXPORT_ENTRIES = 20_000

function scrubDeep(value: unknown, scrub: (t: string) => string): unknown {
  if (typeof value === 'string') return scrub(value)
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, scrub))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubDeep(v, scrub)]))
  return value
}

const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export function createActivityIpc(deps: ActivityIpcDeps) {
  const index = createActivityIndex(deps)
  const now = deps.now ?? Date.now
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

  const handlers = {
    'activity.list': async (payload: unknown, scope?: ChatsScope) => index.list(payload, scope),

    'activity.get': async (payload: unknown, scope?: ChatsScope) => {
      const id = typeof obj(payload).id === 'string' ? (obj(payload).id as string).slice(0, 200) : ''
      const found = id ? index.get(id, scope) : undefined
      if (!found) throw new Error('not_found: That entry does not exist (it may have been deleted).')
      return { ok: true, entry: found.entry, detail: found.detail }
    },

    /** {runId, format?} = one task; {from, to, format?} = a date range. JSON (the scrubbed ledger of the task, or the entries of the range) or CSV (the entries). */
    'activity.export': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const format = p.format === 'csv' ? 'csv' : 'json'
      const runId = typeof p.runId === 'string' && p.runId ? p.runId.slice(0, 200) : undefined
      const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
      const from = num(p.from)
      const to = num(p.to)
      if (!runId && from === undefined && to === undefined) throw new Error('invalid_export: Choose a task or a date range to export.')
      const entries = index.forExport({ ...(runId ? { runId } : {}), ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) }, scope)
      if (entries.length > MAX_EXPORT_ENTRIES) entries.length = MAX_EXPORT_ENTRIES
      const exportedAt = now()
      if (runId && format === 'json') {
        const full = await deps.exportRun(runId, scope)
        return { ok: true, fileName: `acira-activity-${runId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60)}.json`, mediaType: 'application/json', text: JSON.stringify(full, null, 2), count: entries.length }
      }
      if (format === 'csv') {
        return { ok: true, fileName: `acira-activity-${runId ? runId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60) : stamp(exportedAt)}.csv`, mediaType: 'text/csv', text: entriesToCsv(entries), count: entries.length }
      }
      const body = { version: 1, exportedAt, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}), entries }
      return { ok: true, fileName: `acira-activity-${stamp(from ?? exportedAt)}-${stamp(to ?? exportedAt)}.json`, mediaType: 'application/json', text: JSON.stringify(scrubDeep(body, deps.scrub), null, 2), count: entries.length }
    },
  }
  return { handlers, index }
}

export type ActivityIpc = ReturnType<typeof createActivityIpc>
