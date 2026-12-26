// SPDX-License-Identifier: AGPL-3.0-only
// CUT3: what a fact rule's conditions MEAN (21 §1.6), extracted from quarantine/fact-rules.ts (which re-exports it): one predicate against a fact view, all of a rule's predicates, and
// the profile / origin scope of a user or task rule. The language's semantics, not a decision: the device applies the PERSON's own rules with it (the strict away client, the strict
// observed judge, the case record that names them); Acira's own rows and the engine that weighs them are not on a cut device.

import type { FactPred, FactRule } from '../contracts'
import { getFact, type FactView } from './fact-view'

function deepEq(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || a === undefined || b === undefined) return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEq(x, b[i]))
  return false
}

/**
 * One predicate against the view. Missing evidence (`undefined`) never satisfies a negative op (ne/nin/lacks),
 * so an allow rule cannot pass just because a fact is absent. `null` is a known "not applicable/unknown" value.
 */
export function evalPred(p: FactPred, view: FactView): boolean {
  const val = getFact(view, p.f)
  switch (p.op) {
    case 'eq':
      return val === undefined ? false : deepEq(val, p.v)
    case 'ne':
      return val === undefined ? false : !deepEq(val, p.v)
    case 'in':
      return val !== undefined && Array.isArray(p.v) && (p.v as unknown[]).some((x) => deepEq(x, val))
    case 'nin':
      return val !== undefined && Array.isArray(p.v) && !(p.v as unknown[]).some((x) => deepEq(x, val))
    case 'lte':
      return typeof val === 'number' && typeof p.v === 'number' && val <= p.v
    case 'gte':
      return typeof val === 'number' && typeof p.v === 'number' && val >= p.v
    case 'has': {
      if (!Array.isArray(val)) return false
      return Array.isArray(p.v) ? (p.v as unknown[]).some((x) => val.includes(x)) : val.includes(p.v)
    }
    case 'lacks': {
      if (!Array.isArray(val)) return false
      return Array.isArray(p.v) ? !(p.v as unknown[]).some((x) => val.includes(x)) : !val.includes(p.v)
    }
    default:
      return false
  }
}

export function whenMatches(rule: FactRule, view: FactView): boolean {
  return rule.when.every((p) => evalPred(p, view))
}

/** Profile and origin scoping of user/task rules. Floor/default rules carry neither. */
export function ruleInScope(rule: FactRule, scope: { profileId: string; origin?: string }): boolean {
  if (rule.profileId && rule.profileId !== scope.profileId) return false
  if (rule.origin) {
    if (!scope.origin) return false
    if (rule.origin === scope.origin) return true
    const m = /^(https?):\/\/\*\.(.+)$/.exec(rule.origin)
    if (m) {
      try {
        const u = new URL(scope.origin)
        return u.protocol === `${m[1]}:` && (u.hostname === m[2] || u.hostname.endsWith(`.${m[2]}`))
      } catch {
        return false
      }
    }
    return false
  }
  return true
}
