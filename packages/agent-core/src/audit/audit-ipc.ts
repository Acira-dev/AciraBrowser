// SPDX-License-Identifier: AGPL-3.0-only
// The audit.* IPC channels of the Audit log (R101 UI-9): audit.sessions, audit.steps and the scoped audit.export. Panel-only (compose.ts): an external agent, the phone and a remote channel
// cannot read the person's whole history. Every reply is template-only and scrubbed exactly as audit.export (one run) is; nothing here writes or decides anything.

import type { ChatsScope } from '../core/chats-ipc'
import { auditToCsv, createAuditLog, type AuditDeps } from './audit-log'

function scrubDeep(value: unknown, scrub: (t: string) => string): unknown {
  if (typeof value === 'string') return scrub(value)
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, scrub))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubDeep(v, scrub)]))
  return value
}

const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/** True for an audit.export payload that asks for the audit log (it has a `scope`); the older {runId, format} payloads are the evidence export. */
export const isAuditLogExport = (payload: unknown): boolean => 'scope' in obj(payload)

export function createAuditIpc(deps: AuditDeps) {
  const log = createAuditLog(deps)
  const now = deps.now ?? Date.now

  /** R101 S2 (R2): what the hash chain over the history says now (audit/chain.ts); never blocks the page. */
  const integrity = () => {
    try {
      return deps.store.verifyAuditChain?.()
    } catch {
      return undefined
    }
  }

  const handlers = {
    'audit.sessions': async (payload: unknown, scope?: ChatsScope) => {
      const chain = integrity()
      return { ok: true, ...log.sessions(payload, scope), ...(chain ? { integrity: chain } : {}) }
    },

    'audit.steps': async (payload: unknown, scope?: ChatsScope) => {
      const out = log.steps(payload, scope)
      if (!out) throw new Error('not_found: That session does not exist (it may have been deleted).')
      return { ok: true, ...out }
    },

    /** {scope: {runIds} | {all: true} | {run: {runId, query, filters, includeQuiet}}, format: 'json' | 'csv'} -> a file (text) the shell saves through the Save dialog. */
    'audit.exportLog': async (payload: unknown, scope?: ChatsScope) => {
      const p = obj(payload)
      const format = p.format === 'csv' ? 'csv' : 'json'
      const { sessions, truncated } = log.forExport(p.scope, scope)
      const count = sessions.reduce((n, s) => n + s.rows.length, 0)
      if (sessions.length === 0) throw new Error('invalid_export: Choose a session to export.')
      const exportedAt = now()
      const one = sessions.length === 1 ? sessions[0]!.session.runId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) : undefined
      const base = `acira-audit-log-${one ?? stamp(exportedAt)}`
      if (format === 'csv') return { ok: true, fileName: `${base}.csv`, mediaType: 'text/csv', text: auditToCsv(sessions), count, ...(truncated ? { truncated: true } : {}) }
      const chain = integrity()
      const body = { version: 1, kind: 'audit-log', exportedAt, count, ...(truncated ? { truncated: true } : {}), ...(chain ? { integrity: chain } : {}), sessions }
      return { ok: true, fileName: `${base}.json`, mediaType: 'application/json', text: JSON.stringify(scrubDeep(body, deps.scrub), null, 2), count, ...(truncated ? { truncated: true } : {}) }
    },
  }
  return { handlers, log }
}

export type AuditIpc = ReturnType<typeof createAuditIpc>
