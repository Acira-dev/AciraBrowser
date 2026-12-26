// SPDX-License-Identifier: AGPL-3.0-only
// Persistence of user/task fact rules (the only write API for fact_rules). Rules are linted on save; a model
// proposal never silently becomes a rule (security invariant 6): saving needs an explicit caller decision, and a
// rule that weakens a floor needs the explicit confirmation flag. quarantine/investigator/** must never import this.

import type { Store } from '../contracts'
import { activeRules, lintFactRule, type LintResult, loadableRules, type StoredFactRule } from './fact-rule-lang' // CUT3

export const DAY_MS = 24 * 60 * 60_000
/** How long a rule learned from one case lasts unless the person changes it. */
export const LEARNED_RULE_DEFAULT_DAYS = 30

export interface SaveRuleResult { ok: boolean; lint: LintResult; rule?: StoredFactRule }

export function saveFactRule(
  store: Pick<Store, 'repo'>,
  input: unknown,
  opts: { confirmWeakenFloor?: boolean; now?: number } = {},
): SaveRuleResult {
  const lint = lintFactRule(input, { confirmWeakenFloor: opts.confirmWeakenFloor ?? false })
  if (!lint.ok) return { ok: false, lint }
  const repo = store.repo<StoredFactRule & { id: string; created_at?: number }>('fact_rules')
  const rule = input as StoredFactRule
  const prev = repo.get(rule.id)
  const saved: StoredFactRule & { created_at?: number } = {
    ...rule,
    revision: (prev?.revision ?? 0) + 1,
    ...(opts.confirmWeakenFloor && lint.warnings.length ? { weakens_floor: lint.warnings.flatMap((w) => w.floors) } : {}),
    created_at: prev?.created_at ?? opts.now ?? Date.now(),
  }
  repo.put(saved)
  return { ok: true, lint, rule: saved }
}

export function deleteFactRule(store: Pick<Store, 'repo'>, id: string): void {
  store.repo('fact_rules').delete(id)
}

/** User/task rules that lint clean, for the engine. Invalid allows are dropped (fail closed). */
export function loadUserFactRules(store: Pick<Store, 'repo'>, scope: { profileId?: string } = {}, now: number = Date.now()): StoredFactRule[] {
  const rows = activeRules(store.repo<StoredFactRule & { expires_at?: number }>('fact_rules').list(), now)
  return loadableRules(rows.filter((r) => (r.layer === 'user' || r.layer === 'task') && (!r.profileId || !scope.profileId || r.profileId === scope.profileId)))
}

/** A learned rule cleared an action: count it and remember when (so Settings can show what a rule actually does). Never throws. */
export function touchFactRules(store: Pick<Store, 'repo'> | undefined, ids: readonly string[], now: number): void {
  if (!store || ids.length === 0) return
  try {
    const repo = store.repo<StoredFactRule & { id: string }>('fact_rules')
    for (const id of ids) {
      const r = repo.get(id)
      if (r && (r.layer === 'user' || r.layer === 'task')) repo.put({ ...r, used_count: (r.used_count ?? 0) + 1, last_used_at: now })
    }
  } catch {
    /* bookkeeping only */
  }
}

/** The person changes when a learned rule expires (days from now, 1-365). Returns the rule or undefined when it does not exist. */
export function setFactRuleExpiry(store: Pick<Store, 'repo'>, id: string, days: number, now: number = Date.now()): StoredFactRule | undefined {
  const repo = store.repo<StoredFactRule & { id: string }>('fact_rules')
  const r = repo.get(id)
  if (!r) return undefined
  const d = Math.max(1, Math.min(365, Math.floor(Number(days) || 0)))
  const updated = { ...r, expires_at: now + d * DAY_MS }
  repo.put(updated)
  return updated
}
