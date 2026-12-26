// SPDX-License-Identifier: AGPL-3.0-only
// The Audit log's channels (audit.sessions, audit.steps, audit.export with a scope) and the saving of an export through the shell's Save dialog.
import { ipc } from '../../ipc/client'
import { saveFileViaShell, saveMessage } from '../../ipc/saveFile'
import { showToast } from '../../state/app'
import { tr } from '../../ui/tr'
import type { AuditFilterState, RecordingsDeleted, RecordingsResult, RecordingsUsage, SessionsResult, StepsResult } from './model'

export const SESSIONS_PAGE = 50
export const STEPS_PAGE = 500
/** The most rows one session view loads (the core caps a run at 5000 as well). */
export const STEPS_MAX = 5000

const filtersOf = (f: AuditFilterState): Record<string, string[]> => ({
  ...(f.sites.length ? { site: f.sites } : {}),
  ...(f.groups.length ? { kind: f.groups } : {}),
  ...(f.decisions.length ? { decision: f.decisions } : {}),
  ...(f.chats.length ? { chatId: f.chats } : {}),
})

export function listSessions(req: { query: string; filters: AuditFilterState; cursor?: string; facets?: boolean }): Promise<SessionsResult> {
  return ipc().invoke<SessionsResult>('audit.sessions', {
    ...(req.query.trim() ? { query: req.query.trim() } : {}),
    filters: filtersOf(req.filters),
    ...(req.cursor ? { cursor: req.cursor } : {}),
    ...(req.facets ? { facets: true } : {}),
    limit: SESSIONS_PAGE,
  })
}

/** The Recordings view (R101 W-REC): the sessions that have a recording, with their pictures' size and first picture. */
export function listRecordings(req: { query: string; filters: AuditFilterState; cursor?: string; facets?: boolean }): Promise<RecordingsResult> {
  return ipc().invoke<RecordingsResult>('recordings.list', {
    ...(req.query.trim() ? { query: req.query.trim() } : {}),
    filters: filtersOf({ ...req.filters, groups: [], decisions: [] }),
    ...(req.cursor ? { cursor: req.cursor } : {}),
    ...(req.facets ? { facets: true } : {}),
    limit: SESSIONS_PAGE,
  })
}
export const recordingsUsage = (): Promise<RecordingsUsage> => ipc().invoke<RecordingsUsage>('recordings.usage', {})
export const deleteRecordings = (runIds: readonly string[]): Promise<RecordingsDeleted> => ipc().invoke<RecordingsDeleted>('recordings.delete', { runIds: [...runIds] })
export const deleteAllRecordings = (): Promise<RecordingsDeleted> => ipc().invoke<RecordingsDeleted>('recordings.deleteAll', {})

export function listSteps(req: { runId: string; query: string; filters: AuditFilterState; quiet: boolean; cursor?: string }): Promise<StepsResult> {
  return ipc().invoke<StepsResult>('audit.steps', {
    runId: req.runId,
    ...(req.query.trim() ? { query: req.query.trim() } : {}),
    filters: filtersOf({ ...req.filters, chats: [] }),
    includeQuiet: req.quiet,
    ...(req.cursor ? { cursor: req.cursor } : {}),
    limit: STEPS_PAGE,
  })
}

export type ExportScope = { all: true } | { runIds: string[] } | { run: { runId: string; query: string; filters: AuditFilterState; quiet: boolean } }
export type ExportFormat = 'json' | 'csv'

/** ENTERPRISE control 1b: the tamper-evident export for a company's monitoring tools (newline-delimited JSON with a hash chain; `scripts/verify-audit-export.mjs` checks it). `from` / `to`: the date range, milliseconds. */
export async function exportMonitoring(range: { from?: number; to?: number }, onBuilt?: () => void): Promise<boolean> {
  let out: { ok?: boolean; text?: string; fileName?: string; count?: number } | undefined
  try {
    out = await ipc().invoke('audit.export', { format: 'ndjson', range })
  } catch {
    showToast(tr('al.x.fail'))
    return false
  }
  if (!out || typeof out.text !== 'string' || !out.text) { showToast(tr('al.x.fail')); return false }
  onBuilt?.()
  const name = out.fileName || 'acira-audit.ndjson'
  const outcome = await saveFileViaShell(name, 'application/x-ndjson', out.text)
  const message = saveMessage(outcome, name)
  if (message) showToast(outcome.kind === 'saved' ? tr('al.x.saved', { rows: tr('al.n.row', { count: out.count ?? 0 }) }) : message)
  return outcome.kind === 'saved'
}

/** Builds the export in the core (template-only, scrubbed) and saves it where the person chooses. Resolves true when a file was written. `onBuilt`: the file is ready and the Save dialog comes now. */
export async function exportAudit(scope: ExportScope, format: ExportFormat, onBuilt?: () => void): Promise<boolean> {
  const wire = 'run' in scope ? { run: { runId: scope.run.runId, ...(scope.run.query.trim() ? { query: scope.run.query.trim() } : {}), filters: filtersOf(scope.run.filters), includeQuiet: scope.run.quiet } } : scope
  let out: { ok?: boolean; text?: string; fileName?: string; mediaType?: string; count?: number; truncated?: boolean } | undefined
  try {
    out = await ipc().invoke('audit.export', { scope: wire, format })
  } catch {
    showToast(tr('al.x.fail'))
    return false
  }
  if (!out || typeof out.text !== 'string' || !out.text) {
    showToast(tr('al.x.fail'))
    return false
  }
  onBuilt?.()
  const name = out.fileName || `acira-audit-log.${format}`
  const outcome = await saveFileViaShell(name, out.mediaType || (format === 'csv' ? 'text/csv' : 'application/json'), out.text)
  const message = saveMessage(outcome, name)
  if (message) showToast(outcome.kind === 'saved' ? tr(out.truncated ? 'al.x.savedRecent' : 'al.x.saved', { rows: tr('al.n.row', { count: out.count ?? 0 }) }) : message)
  return outcome.kind === 'saved'
}
