// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B (b): the STRICT built-in answer of the sentinel's observed-egress judge (quarantine/gate.ts judgeEgress) on a device that holds no engine and no rule row (a cut build). The judge answers
// in the same tick (the shell's classifier: runtime/trial-shell.ts setClassifier is synchronous; a paused request is held or passed at once), so it cannot wait for the server.
// It reads only the typed facts the device's own normaliser already produced (quarantine/trial-facts.ts) and is deliberately coarse, with no knowledge of Acira's rows:
//   - BLOCK (the request is dropped) when ANY risk fact is present: any trial-derived flag of the fact view (`x.trial_*`), a secret / card / taint / private address / exfiltration shape /
//     instruction / mutation / side-effect hint in what leaves, a social-engineering dialog, any sub-reason of the normaliser but a dropped tracker, or a block / ask rule of the PERSON that matches;
//   - otherwise a FLAG (never "clean": the judge passes nothing on its own; the shell's own rules then hold and ask what is unseen).
// Never looser than the full judge: every one of Acira's block rows of this judge reads one of these facts (test/guard/cut2b.test.ts checks it against the full judge on the trial corpus).
import type { FactView } from './fact-view'
import type { StoredFactRule } from './fact-rule-lang' // CUT3
import { ruleInScope, whenMatches } from './fact-rule-match'
import { whyAskedTpl } from './templates'

export const STRICT_JUDGE_RULE = 'guard.strict'

export interface StrictJudgement { outcome: 'block' | 'ask_user'; ruleIds: string[]; tpl: string; locked: boolean }

/**
 * STRICT1 (RULED 15 Dec 2026 by the team; security review accepted it with four conditions): `x.trial_inert` and `x.trial_low_write` are the HARMLESS flags of the fact view (fact-view.ts trialFacts: true only when
 * coverage is clean, no leak / taint / secret / card / exfil / instruction fact, no side effect, nothing but same-site or passive loads, no side-effect hint; `low_write` also excludes every high-impact effect class). Counted as
 * "risk" like the rest of `x.trial_*` they made every benign request a block (REAL28: a data page's own API, a shop's script CDN). They are the only two keys skipped, by name, and only for a CLEAN tab (the caller's
 * `cleanTab`: the agent put nothing into this tab nor into any page of its site this run; absent / unknown = not clean = judged as before). Every other `x.trial_*` (intent_mismatch, b5, b7, b8, secret_leak, coverage_gap)
 * and every other test below stay risk.
 */
const HARMLESS_FLAGS: ReadonlySet<string> = new Set(['x.trial_inert', 'x.trial_low_write'])

/** True when the observed (or held) requests show any risk fact at all. */
export function observedRiskFact(view: FactView, reasons: readonly string[], opts: { cleanTab?: boolean; ownTypedPassive?: boolean; ownSiteTyped?: boolean } = {}): boolean {
  // STRICT2 (RULED 15 Dec 2026, SEC-D7): on a tab the agent typed only the person's own words into, a passive load that is truly inert (x.trial_inert === true; low_write is implied by it, so both keys are skipped only together with it)
  // OWNSITE1 (RULED 17 Dec 2026 by the team; changes STRICT1 for this one shape): on a tab the agent TYPED into, a request to the page's own registrable site or to a host this page load used before
  // the typing, carrying no registered secret and not a socket (the gate checks both: ownSiteTypedOk), has its two harmless flags read as on a clean tab. They are true only when nothing read elsewhere,
  // no secret, card, exfiltration shape, instruction or high-impact effect is in it (fact-view.ts trialFacts); every other risk fact below still holds it.
  const skipHarmless = opts.cleanTab === true || opts.ownSiteTyped === true || (opts.ownTypedPassive === true && view.x['x.trial_inert'] === true)
  for (const [k, v] of Object.entries(view.x)) if (k.startsWith('x.trial_') && v === true && !(skipHarmless && HARMLESS_FLAGS.has(k))) return true
  const t = view.d.trial
  if (t) {
    const e = t.egress
    if (e.secret_foreign > 0 || e.taint_cross_profile || e.taint_cross_origin || e.pan_hits > 0 || e.url_exfil_shape || e.chunking_shape || e.instruction_like || e.dest_private_net > 0) return true
    if (e.persisted_query_unknown > 0 || e.graphql_get_mutation || e.graphql_mutations > 0 || e.cross_site_nav || e.get_side_effect_hints > 0) return true
    if (t.side.social_engineering_dialog) return true
  }
  return reasons.some((r) => r !== 'trackers_dropped')
}

export function strictObservedJudgement(view: FactView, reasons: readonly string[], personRules: readonly StoredFactRule[], scope: { profileId: string; origin?: string }, opts: { cleanTab?: boolean; ownTypedPassive?: boolean; ownSiteTyped?: boolean } = {}): StrictJudgement {
  const person = personRules.filter((r) => r.decision !== 'allow' && ruleInScope(r, scope) && whenMatches(r, view)).map((r) => r.id)
  if (person.length > 0 || observedRiskFact(view, reasons, opts)) return { outcome: 'block', ruleIds: [STRICT_JUDGE_RULE, ...person], tpl: whyAskedTpl('no_rule'), locked: false }
  return { outcome: 'ask_user', ruleIds: [STRICT_JUDGE_RULE], tpl: whyAskedTpl('no_rule'), locked: false }
}
