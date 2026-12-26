// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: Skills. `skills.list` answers a plain array (the composer's "/" menu reads the same shape).
import type { Posture, Rule } from '@contracts'
import type { GalleryParam } from './gallery-model'

import { tr } from '../../ui/tr'
import { CLASS_LABEL } from '../../approvals/reasons'
export interface SkillView {
  id: string
  name: string
  description: string
  prompt: string
  startUrl?: string
  taskRules: Rule[]
  posture?: Posture
  createdAt: number
  /** Taught by showing ("Teach Acira"): the steps with {{placeholders}} and the values they ask for each time. */
  taught?: boolean
  template?: string
  params?: GalleryParam[]
  /** A filled-in copy made for a schedule: the skill it came from. */
  instanceOf?: string
  /** Came from a skill file somebody else made (reviewed and trimmed when it was imported). */
  imported?: boolean
}

export function normalizeSkills(raw: unknown): SkillView[] {
  return Array.isArray(raw) ? (raw as SkillView[]).filter((s) => s && typeof s.id === 'string' && typeof s.name === 'string') : []
}

const DECISION_WORDS: Record<string, string> = { allow: tr("rs.d.allow"), ask: tr("pn.skills.model.askBefore"), block: tr("pn.skills.model.neverAllow") }

/** "Allow: Read a page (shop.example)" - from the rule's own fields, never free text. */
export function ruleLine(r: Rule): string {
  const what = (r.actionClass as string) === '*' ? tr("al.x.everything") : CLASS_LABEL[r.actionClass as keyof typeof CLASS_LABEL] ?? r.actionClass
  let where = ''
  if (r.origin) {
    try {
      where = ` (${new URL(r.origin).host})`
    } catch {
      where = ` (${r.origin})`
    }
  }
  return `${DECISION_WORDS[r.decision] ?? r.decision}: ${what}${where}`
}

export const POSTURE_TEXT: Record<string, string> = {
  read_only: tr("setup.care.readOnly"),
  ask_first: tr("setup.care.askFirst"),
  skip_confirmations: tr("setup.care.askFirst"),
}
