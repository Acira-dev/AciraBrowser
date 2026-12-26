// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: "way too much jargon ... make it a drop down rather than the whole thing"): what the running view keeps quiet. Pure, display only: nothing here
// removes anything from the stored record, the Activity drawer, the Audit log or the replay; it only decides which rows the chat's own timeline draws and which ones fold into one line.
import type { QuarantineCaseSummary, StepEvent } from '@contracts'
import { composeLine } from '../features/quarantine/model'

/** The agent's own bookkeeping tools ("Updated the progress list", "Proposed rules for this task", the task list and tally): the progress list and the rules card already show their result. */
const BOOKKEEPING_TOOLS: ReadonlySet<string> = new Set(['set_progress', 'track', 'note', 'tally', 'propose_task_rules', 'previous_result', 'connector_tools', 'file_spec_help'])
export const isBookkeeping = (s: Pick<StepEvent, 'kind' | 'tool'>): boolean => s.kind === 'meta' && BOOKKEEPING_TOOLS.has(s.tool)

/** The agent's hand-over request as a step ("Asked you to take over"): the take-over event is the one row of it. */
export const isHandOverStep = (s: Pick<StepEvent, 'kind' | 'tool'>): boolean => s.kind === 'meta' && s.tool === 'request_user_help'

/**
 * Is this a real sentence the person can read (a model's label for a group of steps)? A general rule, no word list: it has at least three words, counted the way the
 * person's script counts them (Intl.Segmenter), so a bare generic word ("step", "go", "do") is never shown as if it said something.
 */
export function isRealSentence(text: string | undefined): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return false
  try {
    let words = 0
    for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(t)) if (part.isWordLike && ++words >= 3) return true
    return false
  } catch {
    return t.split(' ').length >= 3
  }
}

/**
 * What a decided safety case is, for the running view: 'ok' (checked and cleared), 'calm' (requests the page made by itself, skipped), 'effect' (requests held during or just after
 * Acira's steps), 'danger' (a block of an action: stays visible as always), 'other' (a stop or a question: stays as it is).
 */
export type ProtectionKind = 'ok' | 'calm' | 'effect' | 'danger' | 'other'
export function protectionOf(summary: QuarantineCaseSummary): ProtectionKind {
  const line = composeLine(summary)
  if (line.tone === 'ok') return 'ok'
  if (line.tone !== 'blocked') return 'other'
  if (summary.routine === true || summary.source === 'page') return 'calm'
  return summary.source === 'effect' ? 'effect' : 'danger'
}
/** The notes that fold into the one quiet line while the run is live (everything that is not a block of an action, a stop or a question). */
export const isFoldedProtection = (k: ProtectionKind): boolean => k === 'ok' || k === 'calm' || k === 'effect'
