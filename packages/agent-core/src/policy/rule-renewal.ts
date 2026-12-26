// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (S-4): a saved Allow rule that has not decided anything for 90 days asks to be renewed the next time it would apply: one question, then another 90 days.
// Deterministic (the clock is an input, never the model), and never a deletion: an unanswered or refused question leaves the rule exactly as it was, and it asks again the
// next time it would apply. "Last used" is the stamp the engine already writes on every user rule that decides an action (`lastTriggeredAt`); a rule never used counts from
// the day it was saved. A renewal IS that stamp, written when the person says yes to the question (runtime/dispatcher.ts applyGrantSideEffects).

import type { Rule, Verdict } from '../contracts'

export const RULE_RENEWAL_DAYS = 90
export const RULE_RENEWAL_MS = RULE_RENEWAL_DAYS * 24 * 60 * 60 * 1000

type Saved = Rule & { lastTriggeredAt?: number }

/** The saved (user layer) Allow rules whose last use, or day of saving, is more than 90 days before `now`. */
export function staleAllowRuleIds(saved: ReadonlyArray<Saved>, now: number): Set<string> {
  const out = new Set<string>()
  for (const r of saved) {
    if (r.layer !== 'user' || r.decision !== 'allow') continue
    const since = r.lastTriggeredAt ?? r.createdAt
    if (typeof since === 'number' && now - since > RULE_RENEWAL_MS) out.add(r.id)
  }
  return out
}

/**
 * `evaluate(rules)` is the engine's evaluation with the given saved rules. With no stale Allow rule this is exactly `evaluate(saved)`. When a stale rule is what would allow the action,
 * the action is evaluated again without it: whatever else decides (another rule, the default) stands, and when that is not an Allow it is an Ask that says why and names the rule(s) to renew.
 */
export function withRenewal(evaluate: (saved: Rule[]) => Verdict, saved: ReadonlyArray<Saved>, now: number): Verdict {
  const stale = staleAllowRuleIds(saved, now)
  const verdict = evaluate([...saved])
  if (stale.size === 0 || verdict.decision !== 'allow') return verdict
  const applying = verdict.ruleIds.filter((id) => stale.has(id))
  if (applying.length === 0) return verdict
  const without = evaluate(saved.filter((r) => !stale.has(r.id)))
  if (without.decision === 'allow') return without
  if (without.decision === 'block') return without
  return { ...without, decision: 'ask', reasonTpl: 'why.rule.renew', renewRuleIds: applying }
}
