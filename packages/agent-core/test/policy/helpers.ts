// SPDX-License-Identifier: AGPL-3.0-only
import type { ActionFacts, GrantStore, PolicyInput, Rule, TargetFacts } from '../../src/contracts'

export const SHOP = 'https://shop.example'

export function target(over: Partial<TargetFacts> = {}): TargetFacts {
  return {
    ref: 'e1',
    role: 'button',
    name: '',
    backendNodeId: 7,
    isCredentialField: false,
    isPaymentField: false,
    ...over,
  }
}

export function facts(over: Partial<ActionFacts> = {}): ActionFacts {
  return {
    tool: 'act',
    kind: 'click',
    effect: 'write',
    tabId: 't1',
    profileId: 'p1',
    url: `${SHOP}/cart`,
    origin: SHOP,
    ...over,
  }
}

/** A click on a control with the given accessible name. */
export function clickOn(name: string, over: Partial<TargetFacts> = {}, f: Partial<ActionFacts> = {}): ActionFacts {
  return facts({ kind: 'click', target: target({ name, ...over }), ...f })
}

/** A click on a submit button inside a POST form. */
export function submitOn(name: string, over: Partial<TargetFacts> = {}, f: Partial<ActionFacts> = {}): ActionFacts {
  return clickOn(name, { tagName: 'button', inputType: 'submit', formAction: `${SHOP}/cart`, formMethod: 'post', ...over }, f)
}

export const allowAllGrants: GrantStore = {
  check: () => ({ ok: true, grantId: 'g' }),
  flowAllowed: () => true,
  revoke: () => undefined,
}

export function policyInput(f: ActionFacts, over: Partial<PolicyInput> = {}): PolicyInput {
  return {
    facts: f,
    runId: 'run1',
    homeProfileId: 'p1',
    posture: 'ask_first',
    scopeOrigins: [SHOP],
    userMessages: [],
    grants: allowAllGrants,
    now: 1_000,
    ...over,
  }
}

let ruleSeq = 0
export function rule(over: Partial<Rule> & Pick<Rule, 'decision'>): Rule {
  ruleSeq++
  return {
    id: over.id ?? `r${ruleSeq}`,
    revision: 1,
    layer: 'user',
    scope: 'general',
    actionClass: '*',
    locked: false,
    source: 'user',
    createdAt: 1,
    ...over,
  }
}
