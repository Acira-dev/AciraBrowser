// SPDX-License-Identifier: AGPL-3.0-only
// Activity's channels (activity.list / activity.get / activity.export) and the saving of an export through the shell's Save dialog.
import { ipc } from '../../ipc/client'
import { saveFileViaShell, saveMessage } from '../../ipc/saveFile'
import { showToast } from '../../state/app'
import { kindsOf, type ActivityFilterState, type ActivityGet, type ActivityListResult } from './model'

import { tr } from '../../ui/tr'
export const PAGE_SIZE = 100

export interface ListRequest { query: string; filters: ActivityFilterState; cursor?: string; facets?: boolean }

/** One page of entries, newest first. A filter with no choice is left out of the request. */
export function listActivity(req: ListRequest): Promise<ActivityListResult> {
  const f = req.filters
  const kinds = kindsOf(f.actions)
  return ipc().invoke<ActivityListResult>('activity.list', {
    ...(req.query.trim() ? { query: req.query.trim() } : {}),
    filters: { ...(f.sites.length ? { site: f.sites } : {}), ...(kinds.length ? { kind: kinds } : {}), ...(f.decisions.length ? { decision: f.decisions } : {}), ...(f.tasks.length ? { chatId: f.tasks } : {}) },
    ...(req.cursor ? { cursor: req.cursor } : {}),
    ...(req.facets ? { facets: true } : {}),
    limit: PAGE_SIZE,
  })
}

export const getActivity = (id: string): Promise<ActivityGet> => ipc().invoke<ActivityGet>('activity.get', { id })

export type ExportScope = { runId: string } | { from: number; to: number }
export type ExportFormat = 'json' | 'csv'

/** Builds the export in the core (template-only, scrubbed) and saves it where the person chooses. Resolves true when a file was written. `onBuilt`: the file is ready and the Save dialog comes now. */
export async function exportActivity(scope: ExportScope, format: ExportFormat, onBuilt?: () => void): Promise<boolean> {
  let out: { ok?: boolean; text?: string; fileName?: string; mediaType?: string; count?: number } | undefined
  try {
    out = await ipc().invoke('activity.export', { ...scope, format })
  } catch {
    showToast(tr("al.x.fail"))
    return false
  }
  if (!out || typeof out.text !== 'string' || !out.text) {
    showToast(tr("al.x.fail"))
    return false
  }
  onBuilt?.()
  const name = out.fileName || `acira-activity.${format}`
  const outcome = await saveFileViaShell(name, out.mediaType || (format === 'csv' ? 'text/csv' : 'application/json'), out.text)
  const message = saveMessage(outcome, name)
  if (message) showToast(outcome.kind === 'saved' ? tr("pn.activity.api.savedPasswordsAndCardNumbers", { count: out.count ?? 0 }) : message)
  return outcome.kind === 'saved'
}
