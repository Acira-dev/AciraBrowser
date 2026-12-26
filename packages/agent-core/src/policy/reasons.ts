// SPDX-License-Identifier: AGPL-3.0-only
// Plain-language copy for Verdict.reasonTpl and action classes. Approval/quarantine text is rendered from templates like
// these, never from model or page text. Panel code (U, R) maps reasonTpl -> text with reasonText().
// R101 UI-9 ("say"): the English lives in src/say.ts as sentence ids (`say.why.*`, `say.class.*`), so the panel can render each one in the person's language; `reasonSay` is a reason's id,
// `reasonText` its English (what stored history, exports and external agents read).

import type { ActionClass } from '../contracts'
import { say, sayEnglish, sayTable, type Say } from '../say'

const WHY = sayTable('say.why.')
/** reasonTpl ("why.read_only") -> English. */
export const REASON_TEXT: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(WHY).filter(([k]) => k !== 'default_ask' && k !== 'generic').map(([k, v]) => [`why.${k}`, v]))

export const CLASS_LABEL = sayTable('say.class.') as Readonly<Record<ActionClass, string>>

/** The sentence of a reason: its template id (`why.read_only` -> `say.why.read_only`), or the by-default line naming the class of action. */
export function reasonSay(tpl: string, actionClass?: ActionClass): Say {
  if (REASON_TEXT[tpl]) return say(`say.${tpl}` as 'say.why.read_only')
  if (tpl.startsWith('why.default.') && actionClass) return say('say.why.default_ask', { class: say(`say.class.${actionClass}` as 'say.class.click') })
  return say('say.why.generic')
}

export function reasonText(tpl: string, actionClass?: ActionClass): string {
  return sayEnglish(reasonSay(tpl, actionClass))
}

/** "Fill Visa ****4242 on bluebottle.com": the approval line for a saved card (brand and last four come from the masked vault label, the site is the TOP-LEVEL page). */
export function cardFillText(i: { brand?: string; last4?: string; site: string }): string {
  const card = [i.brand, i.last4 ? `••••${i.last4}` : undefined].filter(Boolean).join(' ')
  return `Fill ${card || 'a saved card'} on ${i.site}`
}

/** Brand and last four from V's masked label ("Visa ending 4242"). */
export function parseCardLabel(label: string | undefined): { brand?: string; last4?: string } {
  if (!label) return {}
  const last4 = /(\d{4})\D*$/.exec(label)?.[1]
  const brand = /^\s*([A-Za-z][A-Za-z ]*?)(?:\s+card\b|\s+ending\b|\s*[•*·]|\s*\d|\s*$)/i.exec(label)?.[1]?.trim()
  return { ...(brand ? { brand } : {}), ...(last4 ? { last4 } : {}) }
}
