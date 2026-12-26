// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES B: the Rules sheet of a chat (PlanView). Pure: what the person agreed on the task card plus every change since (the task rules of the
// running task, or what the chat carries to its next task), shown as rows, sites, the sites taken away, an allow-list, the saved rules that touch these
// sites and what can never change. The runtime fills it (RunManager.planView); nothing here decides anything.

import { capLabel } from './task-cap'
import type { ActionClass, CardRow, PermissionCard, PlanRowView, PlanView, Posture, Rule } from '../contracts'
import { ruleKey, withRowFacts } from './card'
import { ruleDefaultsInfo } from './rules-ipc'
import { matchOriginPattern } from './urls'

export interface PlanViewInput {
  chatId: string
  runId?: string
  live: boolean
  posture: Posture
  /** The latest applied task card of the running task (its rows are what the person saw). */
  card?: PermissionCard
  /** The task rules in force now (running task) or carried to the next one. */
  taskRules: readonly Rule[]
  saved: readonly Rule[]
  sites: readonly string[]
  asks: number
  /** LABEL1: the person's "Allow relevant sites for this chat" choice is in force */
  anySites?: boolean
}

const strip = (o: string): string => o.replace('://*.', '://').replace(/^(https?:\/\/)www\./, '$1')
const isSiteBlock = (r: Rule): boolean => r.decision === 'block' && r.scope === 'website' && r.actionClass === '*' && !!r.origin && !r.element && r.amountCapMinor === undefined
const rowOf = (rule: Rule, row?: CardRow): PlanRowView => {
  const facts = withRowFacts(row ? { ...row, rule } : { rule, provenance: 'your_default', suggested: false })
  // GUARD RULES2: the task's typed spending limit is ONE row "Pay or buy up to $200" (Ask within it, Block above it: the reasons say so), read-only here: the person changes it in the chat, in their own words
  const capped = rule.taskCap === true && typeof rule.amountCapMinor === 'number'
  return {
    id: rule.id,
    actionClass: rule.actionClass,
    label: facts.label ?? String(rule.actionClass),
    ...(facts.site ? { site: strip(facts.site) } : {}),
    decision: capped ? 'ask' : rule.decision,
    ...(capped ? { limit: capLabel(rule.amountCapMinor as number, rule.amountCurrency) } : {}),
    locked: capped || rule.locked === true || row?.lockedReason !== undefined,
    ...(row?.lockedReason ? { lockedReason: row.lockedReason } : {}),
    layer: rule.layer,
    ...(facts.source ? { source: facts.source } : {}),
  }
}

export function buildPlanView(i: PlanViewInput): PlanView {
  const removed = [...new Set(i.taskRules.filter(isSiteBlock).map((r) => strip(r.origin as string)))]
  const onlyLists = i.taskRules.filter((r) => r.allowOnly?.length).map((r) => r.allowOnly as string[])
  const only = onlyLists.length === 0 ? null : (onlyLists[0] as string[]).filter((o) => onlyLists.every((l) => l.some((p) => strip(p) === strip(o)))).map(strip)
  const rows: PlanRowView[] = []
  const seen = new Set<string>()
  const current = (r: Rule): Rule | undefined => i.taskRules.find((t) => ruleKey(t) === ruleKey(r))
  for (const cr of i.card?.rows ?? []) {
    const base = cr.rule
    if (base.allowOnly || isSiteBlock(base)) continue
    const now = current(base)
    if (base.layer === 'task' && !now) continue // dropped from the plan since the card
    rows.push(rowOf(now ?? base, cr))
    seen.add(ruleKey(base))
  }
  for (const t of i.taskRules) {
    if (t.allowOnly || isSiteBlock(t) || seen.has(ruleKey(t))) continue
    if (t.taskCap === true && t.actionClass !== 'purchase') continue // GUARD RULES2: one row for the limit, not one per kind of money step
    seen.add(ruleKey(t))
    rows.push(rowOf(t))
  }
  const sites = [...new Set(i.sites.map(strip))].filter((s) => !removed.includes(s))
  const saved = i.saved
    .filter((r) => r.layer === 'user' && (r.allowOnly?.length || (r.origin && sites.some((s) => matchOriginPattern(r.origin as string, s, false)))))
    .slice(0, 60)
    .map((r) => ({ id: r.id, actionClass: r.actionClass, ...(r.origin ? { site: strip(r.origin) } : {}), decision: r.decision, ...(r.allowOnly ? { allowOnly: r.allowOnly.map(strip) } : {}) }))
  const floors = ruleDefaultsInfo()
    .filter((d) => d.locked || d.floor)
    .map((d) => ({ actionClass: d.actionClass as ActionClass, label: d.label, decision: d[i.posture], why: d.note ?? '' }))
  return { chatId: i.chatId, ...(i.runId ? { runId: i.runId } : {}), live: i.live, sites, removed, only, rows, saved, floors, asks: i.asks, ...(i.anySites ? { anySites: true } : {}) }
}
