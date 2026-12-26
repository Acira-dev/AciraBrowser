// SPDX-License-Identifier: AGPL-3.0-only
// What the person has begun to write in a question ("change what is sent", "tell the agent what to do instead") while the question waits. Stepping to another question, a second question that comes up, or another chat takes the
// card away; its words stay here until the question is answered or its task is over, and the card opens again on them. They are the person's words, often private: kept in memory only, and gone with the question.
import { isTerminal, runsStore } from '../state/runs'

export interface QuestionDraft {
  mode: 'edit' | 'note'
  edited: string
  note: string
  /** What the question itself said when the edit began: the text it would send, the site, the target. If it says something else now, the edit belongs to an old question and is dropped. */
  base: string
}
const kept = new Map<string, { runId: string; draft: QuestionDraft }>()
let off: (() => void) | undefined

function sweep(): void {
  const { runs } = runsStore.get()
  for (const [id, { runId }] of kept) {
    const run = runs[runId]
    if (!run || isTerminal(run.state) || !run.approvals[id] || run.approvals[id]!.resolved) kept.delete(id)
  }
  if (kept.size === 0) { off?.(); off = undefined }
}
export function keepDraft(id: string, runId: string, draft: QuestionDraft | undefined): void {
  if (!draft) { kept.delete(id); return }
  kept.set(id, { runId, draft })
  off ??= runsStore.subscribe(sweep)
}
/** The words begun in this question, if it still says it would send the same as then. */
export const draftOf = (id: string, base: string): QuestionDraft | undefined => { const d = kept.get(id)?.draft; return d && d.base === base ? d : undefined }
export const draftCountForTests = (): number => kept.size
export function resetDraftsForTests(): void { kept.clear(); off?.(); off = undefined }
