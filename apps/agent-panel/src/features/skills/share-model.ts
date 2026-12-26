// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: sharing a skill as a JSON file. Shapes of the review card main sends (packages/agent-core/src/skills/service.ts
// ImportReviewView) and the two browser helpers: read a chosen file, and hand a file to the person.
import type { Rule } from '@contracts'
import { copyText } from '../agents/model'
import { saveFileViaShell } from '../../ipc/saveFile'
import { ruleLine } from './model'

import { tr } from '../../ui/tr'
export interface ImportRule {
  index: number
  scope: string
  origin?: string
  actionClass: string
  decision: string
}

export interface ImportReview {
  reviewId: string
  name: string
  description: string
  prompt: string
  startUrl?: string
  taught: boolean
  params: Array<{ key: string; label: string; kind: string; required: boolean; hasDefault: boolean }>
  rules: ImportRule[]
  droppedRules: number
  notes: string[]
  /** The file's text contained phrases aimed at an AI model: saving needs the person's explicit OK. */
  suspicious: boolean
  hosts: string[]
}

export function normalizeReview(raw: unknown): ImportReview | undefined {
  const r = (raw && typeof raw === 'object' ? (raw as { review?: unknown }).review : undefined) as Partial<ImportReview> | undefined
  if (!r || typeof r.reviewId !== 'string' || typeof r.name !== 'string') return undefined
  return {
    reviewId: r.reviewId,
    name: r.name,
    description: typeof r.description === 'string' ? r.description : '',
    prompt: typeof r.prompt === 'string' ? r.prompt : '',
    ...(typeof r.startUrl === 'string' ? { startUrl: r.startUrl } : {}),
    taught: r.taught === true,
    params: Array.isArray(r.params) ? r.params : [],
    rules: Array.isArray(r.rules) ? r.rules : [],
    droppedRules: typeof r.droppedRules === 'number' ? r.droppedRules : 0,
    notes: Array.isArray(r.notes) ? r.notes.filter((n): n is string => typeof n === 'string') : [],
    suspicious: r.suspicious === true,
    hosts: Array.isArray(r.hosts) ? r.hosts.filter((h): h is string => typeof h === 'string') : [],
  }
}

/** "From import: Allow reading on shop.example": every rule of a file is labelled with where it came from. */
export function importRuleLine(r: ImportRule): string {
  return tr("pn.skills.sharemodel.fromImport", { Rule: ruleLine({ actionClass: r.actionClass, decision: r.decision, ...(r.origin ? { origin: r.origin } : {}) } as unknown as Rule) })
}

/** Read a file the person chose, as text (FileReader works in the browser and in tests). */
export function readFileText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result ?? ''))
    fr.onerror = () => reject(new Error(tr("pn.skills.ImportSkill.couldNotReadThatFile")))
    fr.readAsText(file)
  })
}

/** Hand the person a file through the shell's Save dialog (the panel's own downloads are blocked). Falls back to the clipboard when the shell cannot save; a cancelled dialog is "failed" quietly. */
export async function saveTextFile(filename: string, text: string): Promise<'saved' | 'copied' | 'failed'> {
  const outcome = await saveFileViaShell(filename, 'application/json', text)
  if (outcome.kind === 'saved') return 'saved'
  if (outcome.kind === 'cancelled') return 'failed'
  return (await copyText(text)) ? 'copied' : 'failed'
}
