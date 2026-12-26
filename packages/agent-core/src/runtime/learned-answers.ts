// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A / CUT4: the cut-build stand-in of runtime/learned-answers.ts (scripts/guard-cut.mjs CUT_SWAPS). The learning rules (which classes, question families and reasons may ever be
// remembered) are Acira's and stay on the server; the store (the person's own records) is ./runtime/learned-store, re-exported unchanged.
// The SERVER decides through DecisionClient.answered (runtime/dispatcher learnCandidate awaits it before any candidate exists); its yes is kept here as a bounded table (`noteLearnable`), and the
// store's synchronous checks read that table: with the server answering, a cut build learns and recalls exactly what the uncut build does. Nothing the server has not said yes to is learnable
// (the server away = `answered` fails closed = nothing learned, nothing recalled). The device's own floor families are never learnable whatever the table says.
import type { ActionClass } from '../contracts'
import { TIER_OF } from '../policy/classify'
import { FLOOR_FAMILIES } from '../policy/ask-facts'

export type LearnVerdict = 'learnable' | 'never'

/** every class: never (Acira's per-class rules do not ship; a class the server said yes to is learnable through the table below) */
export const CLASS_LEARNING: Readonly<Record<ActionClass, LearnVerdict>> = Object.freeze(Object.fromEntries(Object.keys(TIER_OF).map((c) => [c, 'never'])) as Record<ActionClass, LearnVerdict>)

const MAX = 512
const triples = new Set<string>()
const classes = new Set<string>()
const reasons = new Set<string>()
const key = (i: { actionClass: string; family: string; reason: string }): string => `${i.actionClass}|${i.family}|${i.reason}`
const bounded = (s: Set<string>, v: string): void => {
  if (s.has(v)) return
  if (s.size >= MAX) s.delete(s.values().next().value as string)
  s.add(v)
}

/** the server's answer to `answered` for this question (only a yes is kept; a no removes nothing the server said before: the store's own record keeps its meaning) */
export function noteLearnable(i: { actionClass: string; family: string; reason: string }, learnable: boolean): void {
  if (!learnable || FLOOR_FAMILIES.has(i.actionClass) || typeof i.reason !== 'string' || !/^why\.default\.[a-z_]{1,40}$/.test(i.reason)) return
  bounded(triples, key(i))
  bounded(classes, i.actionClass)
  bounded(reasons, i.reason)
}

/** test only: forget the table */
export function resetLearnableForTests(): void {
  triples.clear()
  classes.clear()
  reasons.clear()
}

/** the reasons the server said yes to (the store calls `.test(reason)`) */
export const LEARNABLE_REASON: { test(reason: string): boolean } = { test: (reason: string) => reasons.has(reason) }

export function isNeverLearn(cls: string): boolean {
  return FLOOR_FAMILIES.has(cls) || !classes.has(cls)
}

export function learnableDecision(i: { actionClass: string; family: string; reason: string }): boolean {
  return !FLOOR_FAMILIES.has(i.actionClass) && triples.has(key(i))
}

export * from './learned-store'
