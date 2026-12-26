// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U11: what a cut bundle carries INSTEAD of policy/tags/rules.ts (the step reader's rules: Acira's server computes the class from the step's reading,
// policy/tags/step-class.ts serverClassificationOf). The same exports, no class rules:
//   - `classifyFromTags` answers the STRICT stand-in (policy/tags/strict-class.ts): the class of highest tier among every class the step's structure allows. It is what
//     the device records when the server is away and what its pre-decision consumers start from; they test the whole set through policy/classify.ts `classesOf`;
//   - `browserLevelChord` says every modifier chord acts on the browser (the strict answer: a chord is a floor Block until the server says otherwise).
import type { ActionClass } from '../../contracts'
import { TIER_OF, type Classification } from './rules-types'
import { strictClassOf } from './strict-class'
import type { DeviceOnlyWhy, StructuralFacts, TagBag } from './types'

export { TIER_OF }
export type CommitClass = 'purchase' | 'transfer' | 'delete' | 'account_change' | 'oauth_consent' | 'subscribe' | 'send_message' | 'post_public'

export function classifyFromTags(structural: StructuralFacts, tags: TagBag, _deviceOnly?: DeviceOnlyWhy): Classification {
  const { cls } = strictClassOf(structural, tags)
  const c: ActionClass = cls
  return { actionClass: c, tier: TIER_OF[c], why: 'strict', flags: structural.uploadPaths && structural.uploadPaths.length > 0 ? { uploadPaths: [...structural.uploadPaths] } : {} }
}

export function browserLevelChord(_mods: readonly string[], _key: string): boolean {
  return true
}
