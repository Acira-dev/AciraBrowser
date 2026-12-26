// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic action classification. Input is ActionFacts/TargetFacts resolved from CDP (never model text);
// the only model-supplied value we read is the typed `text`, and only to spot secret-like values (Luhn card, API
// key). Lexicons match whole tokens (and phrases) of the target's own identity; suppressors can only keep a label
// out of a commit class, never lower a class the form action / page context raised. Anything we cannot resolve is
// `unknown` (a write we cannot explain asks, and triggers quarantine).
//
// Classes -> tiers: 0 observe, 1 interact, 2 egress, 3 commit, 4 floor (12-security 2.3).
//
// R101 GUARD TAGS1: the reader is split in two. The MATCHER (tags/matcher.ts, device only) reads the words of the step against our lists and
// produces tag ids, counts and flags; the RULES (tags/rules.ts) decide the class from those tags and the structural facts alone, so they can
// later run on a server while no word leaves the device. This file keeps the public surface unchanged:
//   classifyDetailed(facts) = classifyFromTags(structuralOf(facts), matchTags(facts))
// and returns exactly what the one-piece classifier returned (test/policy/tags-equality.test.ts compares it with the frozen copy of the old one).

import type { ActionClass, ActionFacts, Tier } from '../contracts'
import { readStep } from './tags/matcher'
import { browserLevelChord, classifyFromTags } from './tags/rules'
import { type BreakMethod, type Classification, type ClassificationFlags, type ClassifyContext, TIER_OF } from './tags/rules-types'
import { encodeStepTags, type StepTagsWire } from './tags/step-tags' // GUARD CUT9
import type { DeviceOnlyWhy, StructuralFacts, TagBag } from './tags/types' // GUARD CUT9
import { strictClassOf } from './tags/strict-class' // GUARD U11
import { TAG } from './tags/tag-ids' // CARD2
import { GUARD_CUT } from '../guard/cut/flag' // GUARD U11

export { TIER_OF, browserLevelChord }
export type { BreakMethod, Classification, ClassificationFlags, ClassifyContext }

function mk(actionClass: ActionClass, why: string, flags: ClassificationFlags = {}): Classification {
  return { actionClass, tier: TIER_OF[actionClass], why, flags }
}

/** Classify for the PolicyEngine interface. */
export function classify(f: ActionFacts, ctx?: ClassifyContext): { actionClass: ActionClass; tier: Tier } {
  const c = classifyDetailed(f, ctx)
  return { actionClass: c.actionClass, tier: c.tier }
}

/** GUARD CUT9: the reading (structural facts + tag bag) behind a classification this module returned, kept so the step record can carry its wire form (policy/tags/step-tags.ts). */
const READING = new WeakMap<Classification, { structural: StructuralFacts; tags: TagBag; deviceOnly: DeviceOnlyWhy }>()

/** GUARD U11: the reading behind `c` (device only: the device's words stay in `deviceOnly`), or undefined */
export function readingOf(c: Classification): { structural: StructuralFacts; tags: TagBag; deviceOnly: DeviceOnlyWhy } | undefined {
  return READING.get(c)
}

/**
 * GUARD CUT9: the wire form of the reading behind `c` (a classification `classifyDetailed` returned) and the class the rules gave it, or undefined (not ours, a classifier
 * fault, or a step outside the wire bounds). The wire form goes to the server in the step record; the class stays on the device (the shadow comparison).
 */
export function stepTagsOf(c: Classification): { wire: StepTagsWire; cls: ActionClass } | undefined {
  const r = READING.get(c)
  if (!r) return undefined
  const wire = encodeStepTags(r.structural, r.tags)
  return wire ? { wire, cls: c.actionClass } : undefined
}

/**
 * GUARD U11: every class the step could be, for a consumer that acts BEFORE the decision (the input gate, the payee read). With the step reader's rules on the device: exactly
 * its class. In a cut build (the rules are the server's, guard/cut/rules.cut.ts): the strict stand-in's set, so the consumer takes the worst member.
 */
export function classesOf(f: ActionFacts, ctx: ClassifyContext = {}): ReadonlySet<ActionClass> {
  const c = classifyDetailed(f, ctx)
  const r = GUARD_CUT ? READING.get(c) : undefined
  return r ? new Set([c.actionClass, ...strictClassOf(r.structural, r.tags).maybe]) : new Set([c.actionClass])
}

/**
 * CARD2 (a device floor of the cutoff): does the step's OWN reading (the device's tag bag of the control's name, never an answer of the deciding side) say "add to the cart"? The cart add is a refinement of `click`
 * (`flags.cartAdd`): a release build has no step reader's rules, but it keeps the tag bag, so the device can still tell. Never throws.
 */
export function readsAsCartAdd(f: ActionFacts, ctx: ClassifyContext = {}): boolean {
  try {
    const c = classifyDetailed(f, ctx)
    if (c.flags.cartAdd === true) return true
    const tg = READING.get(c)?.tags.target
    const hit = (b: { n: number; hits: readonly number[] } | undefined, t: keyof typeof TAG): boolean => !!b && Array.isArray(b.hits) && b.hits.includes(TAG[t])
    // the rules' own test (policy/tags/rules.ts isCartAddLabel), read from the device's tag bag: the control's name says it, or the form's address says add + cart
    if (hit(tg?.name, 'cartAddPhrases')) return true
    const form = tg?.form
    return !!form && hit(form, 'set.cartWordsNoWish') && hit(form, 'set.cartAddPath') && !hit(form, 'set.cartExclude')
  } catch {
    return false
  }
}

export function classifyDetailed(f: ActionFacts, ctx: ClassifyContext = {}): Classification {
  try {
    const { structural, tags, deviceOnly } = readStep(f, ctx)
    const c = classifyFromTags(structural, tags, deviceOnly)
    if (c && typeof c === 'object') READING.set(c, { structural, tags, deviceOnly }) // GUARD CUT9 (U11: + the device's words)
    return c
  } catch {
    // Missing or malformed facts never allow: a classifier fault on a write is an unknown write.
    return f.effect === 'read' ? mk('read', 'error.read') : mk('unknown', 'error.classifier')
  }
}
