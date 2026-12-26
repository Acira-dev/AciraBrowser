// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FB (U3-17 / U2-08): the plan card shows ONE row per kind of action, the one that is in force, so it agrees with the Rules page.
// The engine's card carries every rule that touches the task (the shipped default, a saved website rule, the model's proposal ...). When two of
// them speak about the same kind of action, the card used to list both ("Submit a form: Ask" next to "Submit a form: Block") and the person could
// not tell which one counted. This module only DECIDES WHAT TO SHOW; the engine still decides what is enforced and the panel never edits a rule
// it hides. The order mirrors the engine's own: a saved Block always wins; otherwise the most specific rule (a website beats everywhere) wins, the
// stricter of equals; a task rule raises freely and lowers only when nothing locked is in the way.
import type { CardRow, Decision, Rule } from '@contracts'

const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }

/** The engine's own specificity (policy/evaluator.ts): element > website > general, an exact host beats a wildcard, a path beats the bare site. */
const specificity = (r: Rule): number =>
  (r.scope === 'element' ? 300 : r.scope === 'website' ? 200 : 100) + (r.actionClass === '*' ? 0 : 10) + (r.tool ? 1 : 0) + (r.scope === 'website' && r.origin && !r.origin.includes('*') ? 5 : 0) + (r.scope === 'website' && r.pathPrefix ? 2 : 0)

/** A host without scheme, port, "www." or a leading wildcard: what two origins are compared by. */
export const plainHost = (origin: string | undefined): string => {
  if (!origin) return ''
  if (origin.startsWith('mcp:')) return origin
  try { return new URL(origin.replace('://*.', '://wildcard.')).hostname.replace(/^www\./, '').replace(/^wildcard\./, '') } catch { return origin.replace(/^\*\./, '').replace(/^www\./, '') }
}

const originOfRule = (r: Rule): string | undefined => (r.scope === 'website' ? r.origin : r.scope === 'element' ? r.element?.origin : undefined)
const isWildcard = (o: string): boolean => o.includes('://*.') || o.startsWith('*.')

/** Does this rule speak about this site? A general rule speaks about every site. */
export function appliesToSite(r: Rule, siteHost: string): boolean {
  const o = originOfRule(r)
  if (!o || o === '*') return true
  const h = plainHost(o)
  return isWildcard(o) ? siteHost === h || siteHost.endsWith(`.${h}`) : siteHost === h
}

const isLocked = (row: CardRow): boolean => row.rule.locked || row.lockedReason !== undefined

/** The strictest of the most specific rows. */
function topOf(rows: CardRow[]): CardRow | undefined {
  if (rows.length === 0) return undefined
  const best = Math.max(...rows.map(r => specificity(r.rule)))
  return rows.filter(r => specificity(r.rule) === best).reduce((a, b) => (RANK[b.rule.decision] > RANK[a.rule.decision] ? b : a))
}

/** Which of the rows that speak about one kind of action on one site is in force. */
function winnerOf(rows: CardRow[]): CardRow | undefined {
  const base = rows.filter(r => r.rule.layer !== 'task')
  const task = rows.filter(r => r.rule.layer === 'task')
  let b = topOf(base)
  const t = topOf(task)
  // GUARD RULES1: a Block the person saved wins over every other rule of the kind, whatever its site scope: the engine says Block (policy/step-decide.ts), so the card shows that row, never a more specific saved Allow
  const personBlock = topOf(base.filter(r => r.rule.layer === 'user' && r.rule.decision === 'block' && !r.rule.allowOnly))
  if (personBlock) b = personBlock
  // a locked default (Pay, Delete ...) can only be made stricter by a saved rule, never looser
  const lockedBase = base.find(r => isLocked(r) && r.rule.layer !== 'user')
  if (b && lockedBase && RANK[lockedBase.rule.decision] >= RANK[b.rule.decision]) b = lockedBase
  if (!b) return t
  if (!t) return b
  if (b.rule.decision === 'block') return b // a saved Block is never loosened or replaced by a task rule
  const bd = RANK[b.rule.decision]
  const td = RANK[t.rule.decision]
  if (td > bd) return t
  if (td < bd) return isLocked(b) ? b : t
  return specificity(t.rule) > specificity(b.rule) ? t : b
}

export interface ResolvedRows {
  /** The rules in force, one per kind of action (and site), in the card's own order. */
  inForce: CardRow[]
  /** The model's looser suggestions that are off until the person ticks them. */
  offered: CardRow[]
}

export function resolveRows(rows: readonly CardRow[], sites: readonly string[]): ResolvedRows {
  const hosts = sites.map(plainHost).filter(Boolean)
  const check = hosts.length > 0 ? hosts : ['']
  const winners = new Set<CardRow>()
  const groups = new Map<string, CardRow[]>()
  for (const row of rows) {
    if (row.suggested || row.rule.scope === 'element') continue
    const key = `${row.rule.actionClass}|${row.rule.tool ?? ''}`
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  for (const group of groups.values()) {
    for (const host of check) {
      const w = winnerOf(group.filter(r => appliesToSite(r.rule, host)))
      if (w) winners.add(w)
    }
    // a rule for a site the task does not list stands on its own
    for (const row of group) if (!check.some(h => appliesToSite(row.rule, h))) winners.add(row)
  }
  const inForce = rows.filter(r => !r.suggested && (r.rule.scope === 'element' || winners.has(r)))
  const decisionsOf = (cls: string) => new Set(inForce.filter(r => r.rule.actionClass === cls).map(r => r.rule.decision))
  // an offer that says what is already in force carries no information
  const offered = rows.filter(r => r.suggested && !decisionsOf(r.rule.actionClass).has(r.rule.decision))
  return { inForce, offered }
}
