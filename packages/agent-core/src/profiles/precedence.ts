// SPDX-License-Identifier: AGPL-3.0-only
// Rule precedence for an action on a tab that is NOT in the run's home profile (21 section 2.5, rule F2).
//   1. Grant ceiling (F2): the tab's profile needs an active grant that covers the tab's origin AND the op this
//      action needs (read < interact < commit; login_fill and card_fill stand alone). Navigations and form posts
//      must also stay inside the granted sites. No grant, expired, revoked, wrong site, op not granted -> Block.
//   2. V_run  = C.evaluate as if the action ran in the home profile: the run's rules, A's saved rules, task rules,
//               floors, posture. A task Allow lives here.
//   3. V_B    = C.evaluate for the tab's own profile with NO task rules: rules authored for profile B on this
//               origin, floors, the same posture.
//   4. final  = max risk (Block > Ask > Allow). Allow only if both allow. A task Allow in A can never lower a B
//               Ask/Block. Floors apply to both. Missing facts never allow.
// Pure: the only I/O is the injected PolicyEngine and the GrantStore carried in PolicyInput.

import type { ActionClass, ActionFacts, Decision, GrantOp, GrantStore, PolicyInput, Verdict } from '../contracts'
import { originOf } from './sites'
import { PROFILE_TPL } from './templates'
import type { PolicyPort } from './types.local'
import type { StepRecord } from '../guard/decision-client'

const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }

/** The grant op an action class needs. Unknown classes need the strongest op (missing facts never allow). */
export function requiredOp(actionClass: ActionClass): GrantOp {
  switch (actionClass) {
    case 'read':
    case 'navigate':
    case 'nav_new_origin':
    case 'tab_open':
      return 'read'
    case 'input_text':
    case 'select':
    case 'click':
    case 'dialog_accept':
    case 'account_switch':
    case 'file_download':
    case 'private_network':
    case 'blocked_scheme':
      return 'interact'
    case 'credential_fill':
    case 'mail_code_fill':
      return 'login_fill'
    case 'card_fill':
      return 'card_fill'
    default:
      // submit_form, send_message, post_public, purchase, subscribe, transfer, delete, account_change, oauth_consent,
      // file_upload, nav_with_data, credential_entry, payment_entry, connector_*, unknown
      return 'commit'
  }
}

const NAVIGATION_CLASSES: ReadonlySet<ActionClass> = new Set(['navigate', 'nav_new_origin', 'nav_with_data'])

interface Destination {
  origin: string
  op: GrantOp
}

/** Where this action sends the tab or its data. Every destination must itself be inside the grant. */
export function destinationsOf(facts: ActionFacts, actionClass: ActionClass): { dests: Destination[]; unparsable: boolean } {
  const dests: Destination[] = []
  let unparsable = false
  const nav = NAVIGATION_CLASSES.has(actionClass)
  const op = requiredOp(actionClass)
  if (facts.destinationUrl) {
    const o = originOf(facts.destinationUrl)
    if (o) dests.push({ origin: o, op: nav ? 'read' : op })
    else unparsable = true
  }
  if (nav && facts.target?.href) {
    const o = originOf(facts.target.href)
    if (o) dests.push({ origin: o, op: 'read' })
  }
  const actions = [facts.target?.formAction, ...(facts.fields ?? []).map(f => f.target.formAction)]
  for (const a of actions) {
    if (!a) continue
    const o = originOf(a)
    if (o) dests.push({ origin: o, op })
    else unparsable = true
  }
  return { dests, unparsable }
}

function blockVerdict(actionClass: ActionClass, tier: Verdict['tier'], ruleIds: string[], reasonTpl: string): Verdict {
  return { decision: 'block', tier, actionClass, ruleIds, reasonTpl, locked: true, fromUnknownOnly: false }
}

const REASON_TPL: Record<string, string> = {
  no_grant: PROFILE_TPL.noGrant,
  expired: PROFILE_TPL.expired,
  revoked: PROFILE_TPL.revoked,
  op_not_granted: PROFILE_TPL.opNotGranted,
  site_not_granted: PROFILE_TPL.siteNotGranted,
  restricted_profile: PROFILE_TPL.restricted,
}

/** Risk-monotonic merge of two verdicts for the same action. */
export function maxVerdict(a: Verdict, b: Verdict): Verdict {
  const ra = RANK[a.decision]
  const rb = RANK[b.decision]
  const [win, other] = ra > rb ? [a, b] : rb > ra ? [b, a] : a.locked || !b.locked ? [a, b] : [b, a]
  const decision = win.decision
  const asks = [a, b].filter(v => v.decision === 'ask')
  return {
    decision,
    tier: (Math.max(a.tier, b.tier) as Verdict['tier']),
    actionClass: win.actionClass,
    ruleIds: [...new Set([...win.ruleIds, ...(RANK[other.decision] === RANK[win.decision] ? other.ruleIds : [])])],
    reasonTpl: win.reasonTpl,
    locked: win.locked || (RANK[other.decision] === RANK[win.decision] && other.locked),
    fromUnknownOnly: decision === 'ask' && asks.length > 0 && asks.every(v => v.fromUnknownOnly),
  }
}

/**
 * V_B runs under a synthetic run id so C finds no task rules for it; grant lookups must still see the real run, otherwise a
 * C that checks grants itself (it does: its own F2 ceiling) would find no task grant and Block everything.
 */
function remapRun(grants: GrantStore, from: string, to: string): GrantStore {
  const fix = <T extends { runId: string }>(i: T): T => (i.runId === from ? { ...i, runId: to } : i)
  return { check: i => grants.check(fix(i)), flowAllowed: i => grants.flowAllowed(fix(i)), revoke: id => grants.revoke(id) }
}

export interface PrecedenceDeps {
  policy: PolicyPort
}

/**
 * Verdict for one action. Same-profile (or tab-less) actions pass straight to C. Requires `input.facts.profileId`
 * (from main, via the tool) for tab actions; a tab action with no profile is a Block.
 * `base`: when the dispatcher already evaluated the action with C (facts as they are, i.e. on B's tab) it passes that
 * verdict as V_run instead of asking C again; the result is still the max of everything.
 */
export function evaluateForProfile(deps: PrecedenceDeps, input: PolicyInput, base?: Verdict): Verdict {
  const p = profilePlan(deps, input)
  if ('done' in p) return p.done
  if ('one' in p) return deps.policy.evaluate(p.one)
  // 4. Max risk; Block from either side wins (V_run first, then V_B: today's order)
  const vRun = base ?? deps.policy.evaluate(p.run)
  return maxVerdict(vRun, deps.policy.evaluate(p.b))
}

/**
 * SEAM5 part 2: the same composition with every policy evaluation through the DecisionClient (`decide`: the dispatcher's `stepVia` on the policy's content-free record; a failing client = a locked
 * Ask / Block). The grant ceiling, the destinations and the max stay on the device (they are the grant store's answers and a pure max). A policy with no record form decides itself, as before.
 */
export async function evaluateForProfileVia(deps: PrecedenceDeps, input: PolicyInput, base: Verdict | undefined, decide: (c: { record: StepRecord; finish(v: Verdict): Verdict }) => Promise<Verdict>): Promise<Verdict> {
  const collect = (deps.policy.evaluate as { collect?: (i: PolicyInput) => { record: StepRecord; finish(v: Verdict): Verdict } }).collect
  const step = (i: PolicyInput): Promise<Verdict> => (typeof collect === 'function' ? decide(collect(i)) : Promise.resolve(deps.policy.evaluate(i)))
  const p = profilePlan(deps, input)
  if ('done' in p) return p.done
  if ('one' in p) return step(p.one)
  const vRun = base ?? (await step(p.run))
  return maxVerdict(vRun, await step(p.b))
}

/** The device part of the composition: a verdict already decided (no grant, no profile), ONE evaluation (same profile), or the two of a cross-profile action (V_run, V_B). */
function profilePlan(deps: PrecedenceDeps, input: PolicyInput): { done: Verdict } | { one: PolicyInput } | { run: PolicyInput; b: PolicyInput } {
  const { facts } = input
  const tabProfile = facts.profileId
  const home = input.homeProfileId
  if (!tabProfile) {
    if (facts.tabId) return { done: blockVerdict('unknown', 4, ['F2'], PROFILE_TPL.profileUnknown) }
    return { one: input }
  }
  if (tabProfile === home) return { one: input }

  const { actionClass, tier } = deps.policy.classify(facts)
  const origin = originOf(facts.origin ?? '') ?? originOf(facts.url ?? '')
  if (!origin) return { done: blockVerdict(actionClass, tier, ['F2'], PROFILE_TPL.siteNotGranted) }

  // 1. Grant ceiling: the tab's origin + op, then every destination of the action.
  const gate = { tabProfileId: tabProfile, homeProfileId: home, runId: input.runId, now: input.now }
  const primary = input.grants.check({ ...gate, origin, op: requiredOp(actionClass) })
  if (!primary.ok) return { done: blockVerdict(actionClass, tier, ['F2'], REASON_TPL[primary.reason ?? 'no_grant'] ?? PROFILE_TPL.noGrant) }
  const { dests, unparsable } = destinationsOf(facts, actionClass)
  if (unparsable) return { done: blockVerdict(actionClass, tier, ['F2'], PROFILE_TPL.siteNotGranted) }
  for (const d of dests) {
    const c = input.grants.check({ ...gate, origin: d.origin, op: d.op })
    if (!c.ok) return { done: blockVerdict(actionClass, tier, ['F2'], REASON_TPL[c.reason ?? 'site_not_granted'] ?? PROFILE_TPL.siteNotGranted) }
  }

  // Granted origins are in scope for the run (the user just said so on the consent card).
  const scopeOrigins = [...new Set([...input.scopeOrigins, origin, ...dests.map(d => d.origin)])]

  // 2. V_run: the run's rules (home's general/website rules, task rules, floors, posture). Not evaluated when the caller passed `base`.
  const run: PolicyInput = { ...input, scopeOrigins, facts: { ...facts, profileId: home } }
  // 3. V_B: B's own rules and floors; task rules are not part of B's say (synthetic run id carries none).
  const bRun = `${input.runId}:profile:${tabProfile}`
  const b: PolicyInput = { ...input, runId: bRun, grants: remapRun(input.grants, bRun, input.runId), scopeOrigins, facts: { ...facts, profileId: tabProfile } }
  return { run, b }
}
