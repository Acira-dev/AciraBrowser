// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 APR-3 / APQ-6 / APQ-12: what the card does with rules, through the same rules.* channels Settings uses (main re-validates
// everything and clamps floors: the panel only proposes). "Undo" removes the rule the person's own answer just created.
import type { ApprovalChoice, ApprovalRequest, Decision } from '@contracts'
import { ipc } from '../ipc/client'
import { currentLocale } from '../ui/tr'

interface RuleLike {
  id: string
  scope?: string
  origin?: string
  element?: { origin?: string; role?: string; namePattern?: string }
  actionClass?: string
  decision?: string
  source?: string
  createdAt?: number
}

/** The page's origin ("https://shop.test:8443"): values.site / values.page, else the approval's own origin. */
export function pageOrigin(a: Pick<ApprovalRequest, 'values' | 'origin'>): string {
  const v = a.values
  for (const c of [v.site, v.page, a.origin]) if (typeof c === 'string' && /^https?:\/\//i.test(c)) return c
  return a.origin
}

async function list(): Promise<RuleLike[]> {
  const r = await ipc().invoke<{ rules?: RuleLike[] } | RuleLike[] | undefined>('rules.list', {})
  return Array.isArray(r) ? r : r?.rules ?? []
}

const globEscaped = (name: string): string => name.trim().slice(0, 120).replace(/[*?]/g, '?')

/** Removes the newest rule the answer `choice` created for this approval. True when one was found and removed. */
export async function undoApprovalRule(a: ApprovalRequest, choice: ApprovalChoice): Promise<boolean> {
  const rules = await list()
  const origin = pageOrigin(a)
  const label = typeof a.values.label === 'string' ? a.values.label : typeof a.values.name === 'string' ? a.values.name : ''
  const hit = rules
    .filter(r => r.source === 'from_approval')
    .filter(r => {
      if (choice === 'ask_element' || choice === 'never_element') {
        return r.scope === 'element' && r.element?.origin === origin && r.decision === (choice === 'ask_element' ? 'ask' : 'block') && (!label || !r.element?.namePattern || r.element.namePattern === globEscaped(label))
      }
      if (choice === 'always_site') return r.scope === 'website' && r.origin === origin && r.actionClass === a.actionClass && r.decision === 'allow'
      return false
    })
    .sort((x, y) => (y.createdAt ?? 0) - (x.createdAt ?? 0))[0]
  if (!hit) return false
  await ipc().invoke('rules.delete', { id: hit.id })
  return true
}

/** "Change rule" on the card: the rule for this kind of action on this site, as Allow / Ask / Block (a floor can never be Allow: main clamps it). */
export async function setSiteDecision(a: ApprovalRequest, decision: Decision): Promise<{ ok: boolean; undo?: string }> {
  const r = await ipc().invoke<{ rule?: unknown; undo?: string } | undefined>('rules.upsert', { scope: 'website', origin: pageOrigin(a), actionClass: a.actionClass, decision })
  return { ok: !!r, undo: r?.undo }
}

export async function undoRuleChange(token: string): Promise<boolean> {
  const r = await ipc().invoke<{ undone?: boolean } | undefined>('rules.revert', { undo: token })
  return !!r?.undone
}

/** The clock time the person reads, in the interface language ("2:45 PM" in English, "14:45" in German; 14.10: it was the Mac's form and always 12-hour, "um 2:45 PM" in a German card). */
export function clock12(at: number): string {
  return new Date(at).toLocaleTimeString(currentLocale(), { hour: 'numeric', minute: '2-digit' })
}
