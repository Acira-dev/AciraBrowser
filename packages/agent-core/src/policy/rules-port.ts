// SPDX-License-Identifier: AGPL-3.0-only
// Adapter from PolicyService to R's runtime/types.ts RulesPort: the dispatcher's approval side effects (Allow for this
// task, Always on this site, Always ask / Never this element), the "a card was applied" gate and task-rule seeding for
// schedules and skills. Website/element rules written from an approval go through RulesService with by='approval', so
// their source is `from_approval` and locked classes are refused.

import type { ActionClass, ProfileId, Rule } from '../contracts'
import type { PolicyService } from './policy-engine'
import { REVIEW_PREFS_OFF, savedRuleCovers, siteReviewed, type ReviewPrefs } from './review-prefs'
import { cardRuleId } from './rule-ids' // FIX9: an opaque, wire-safe rule id
import { DEFAULT_VAULT_GRANT_DAYS, grantDaysFrom, grantEndsAt, isVaultSigninClass, liveRules } from '../vault/grants'

type NewRule = Omit<Rule, 'id' | 'revision' | 'createdAt'>

/** Structural twin of runtime/types.ts RulesPort (kept local so policy does not import runtime). */
export interface RulesPortLike {
  hasAppliedCard(runId: string): boolean
  markCardApplied(runId: string): void
  hasWebsiteRule(origin: string, profileId: ProfileId, actionClass?: ActionClass): boolean
  addTaskRule(runId: string, rule: NewRule): Rule
  addWebsiteRule(rule: NewRule): Rule
  addElementRule(rule: NewRule): Rule
  seedTaskRules(runId: string, rules: NewRule[]): void
  clearTask(runId: string): void
  taskRulesOf(runId: string): Rule[]
  /** GUARD RULES1: where a rule of the person's lives on the Rules page (undefined: not a saved rule) */
  ruleWhereOf(ruleId: string): 'general' | 'website' | 'element' | undefined
  removeTaskRule(runId: string, ruleId: string): void
  renewRules(ruleIds: readonly string[]): void
  reviewedOf(runId: string): { sites: string[]; classes: string[] } | undefined
}

export function createRulesPort(service: PolicyService, opts: { now?: () => number; reviewPrefs?: () => ReviewPrefs; vaultGrantDays?: () => number } = {}): RulesPortLike {
  const now = opts.now ?? (() => Date.now())
  const applied = new Set<string>()
  // VAULT2: "Always on this site" for the vault is a grant with an END (30 days unless the person chose another number in Settings > Vault; 0 = no end)
  const vaultGrantEnd = (rule: NewRule): { expiresAt?: number } => {
    if (rule.decision !== 'allow' || !isVaultSigninClass(rule.actionClass)) return {}
    let days = DEFAULT_VAULT_GRANT_DAYS
    try {
      days = grantDaysFrom(opts.vaultGrantDays?.())
    } catch {
      days = DEFAULT_VAULT_GRANT_DAYS
    }
    const end = grantEndsAt(now(), days)
    return end ? { expiresAt: end } : {}
  }
  let seq = 0

  const addTaskRule = (runId: string, rule: NewRule): Rule => {
    const full: Rule = { ...rule, id: cardRuleId(`task_${runId}_`, `${++seq}`), revision: 1, createdAt: now(), layer: 'task', locked: false, runId }
    service.addTaskRule(runId, full)
    return full
  }

  return {
    ruleWhereOf: (ruleId) => {
      try {
        const r = service.rules.list().find((x) => x.id === ruleId)
        return r ? (r.scope === 'general' ? 'general' : r.scope === 'website' ? 'website' : 'element') : undefined
      } catch {
        return undefined
      }
    },
    hasAppliedCard: (runId) => applied.has(runId) || service.cardsFor(runId).some((c) => c.state === 'applied' || c.state === 'covered'),
    markCardApplied: (runId) => void applied.add(runId),
    // S2 (RU-5 / CH-3): may a write on `origin` run without the task card? Only when the person said "Don't show this for <site>
    // again", or (Settings preference on) a saved WEBSITE rule decides this kind of action there. An element rule, or a website rule
    // for another kind of action, no longer turns the card off for the whole site. Without a class (old callers) only the
    // reviewed-sites list counts.
    hasWebsiteRule(origin, profileId, actionClass) {
      if (!origin) return false
      let prefs: ReviewPrefs = REVIEW_PREFS_OFF
      try {
        prefs = opts.reviewPrefs?.() ?? REVIEW_PREFS_OFF
      } catch {
        prefs = REVIEW_PREFS_OFF
      }
      if (siteReviewed(origin, prefs.reviewedSites)) return true
      // A connector is not a website: the task card is about sites. The person's own saved rule for THIS connector ("Trust this connector's
      // reads" or a rule they wrote) is their connector-level review, whatever the preference says; every call still meets that rule and the
      // defaults (a connector write still asks).
      if (origin.startsWith('mcp:')) {
        return service.rules.list().some((r) => r.scope === 'website' && r.layer !== 'task' && r.origin === origin && (!r.profileId || !profileId || r.profileId === profileId))
      }
      if (!actionClass) return false
      if (!prefs.skipWhenCovered) return false
      return savedRuleCovers(liveRules(service.rules.list(), now()), origin, actionClass, profileId)
    },
    addTaskRule,
    addWebsiteRule(rule) {
      return service.rules.save(
        { scope: 'website', origin: rule.origin, actionClass: rule.actionClass, decision: rule.decision, ...vaultGrantEnd(rule), ...(rule.tool ? { tool: rule.tool } : {}), ...(rule.toolHash ? { toolHash: rule.toolHash } : {}), ...(rule.profileId ? { profileId: rule.profileId } : {}) },
        rule.source === 'user' ? 'user' : 'approval', // LOCAL1: the person's own "Always allow for this site" on a local page is their own website rule, the one only they can write
      ).rule
    },
    addElementRule(rule) {
      return service.rules.save(
        { scope: 'element', element: rule.element, actionClass: rule.actionClass, decision: rule.decision, ...(rule.profileId ? { profileId: rule.profileId } : {}) },
        'approval',
      ).rule
    },
    seedTaskRules(runId, rules) {
      for (const r of rules) addTaskRule(runId, r)
      applied.add(runId)
    },
    clearTask(runId) {
      applied.delete(runId)
      service.clearRun(runId)
    },
    taskRulesOf: (runId) => service.taskRules(runId),
    removeTaskRule: (runId, ruleId) => service.removeTaskRule(runId, ruleId),
    // R101 S2 (S-4): a renewal is the rule's "last used" stamp, written when the person said yes to the question
    renewRules: (ruleIds) => service.rules.stampTriggered(ruleIds),
    reviewedOf(runId) {
      const applied = service.cardsFor(runId).filter((c) => c.state === 'applied' && c.target !== 'saved')
      if (applied.length === 0) return undefined
      return {
        sites: [...new Set(applied.flatMap((c) => c.sites))],
        classes: [...new Set(applied.flatMap((c) => c.rows.map((r) => r.rule.actionClass as string)))],
      }
    },
  }
}
