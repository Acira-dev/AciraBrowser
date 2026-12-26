// SPDX-License-Identifier: AGPL-3.0-only
// FIX12 (RULED 10 Dec 2026 by the team): ONE STEP, ONE QUESTION while Acira's safety server cannot be reached.
// The away rules ask about a step that changes something. Before this unit the same step asked TWICE: its own question, and then a second check of the same step (the judge of what the held input sent, the plan row
// of the class that input amounted to) read the same away rules again and asked again, with a different rule set (`guard.away` then `guard.away + effect.unverified` / `effect.submit_form`).
// What the person answered for a step covers every away-rule reason of THAT SAME step, and nothing wider:
//   - the scope is one call of the dispatcher (one `dispatch`: one worker's step), created at its entry and gone when it returns: never the next step, another target, another task;
//   - it is keyed by the step's action digest (runtime/digest.ts: the tool, the tab, the target's identity, the typed value's fingerprint, the destination, the keys): a step that changed after the answer is not covered;
//   - it is only READ by the away client (guard/away-decision-client.ts), which covers a second check only when it is plain (a hard sign, a floor, a person's rule, a risky kind, anything seen leaving for another
//     site still blocks or asks, before and after the answer);
//   - it never covers an online decision: the server's answers do not read it.
// This module holds the scope and nothing else (no policy): the dispatcher notes the digest and the answer, the away client reads whether the step in force was answered.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Verdict } from '../contracts'

/** The rule id every away decision carries (the receipt and the audit can tell away decisions apart; never Acira's default id, so nothing lowers or learns it). */
export const AWAY_RULE = 'guard.away'
/** review release reds (seam2: the step gate tests rule ids only through a helper): the decision came from the away client alone (every id is AWAY_RULE; an empty list never) */
export const onlyAwayRules = (ids: readonly string[]): boolean => ids.length > 0 && ids.every((id) => id === AWAY_RULE)

interface StepScope {
  /** the digest of the step in force (set where the dispatcher holds or runs the step) */
  digest?: string
  /** the digest the person answered "yes" for */
  answered?: string
  /** CREDIT3: this step's identity (the run's own tool-call ordinal): every decision of the step carries it */
  sid?: string
  /** CREDIT10: a PERSON allowed a question of this step (a server ask, or a block the device turned into a question): the re-check of the step tells the Worker, for its price only */
  approved?: true
  /** CREDIT12: the server answered something other than a block for this step (or the person allowed a question): it may have been charged */
  priced?: true
  /** CREDIT12 HB6: the decision in hand is the device's own re-check of this step (a page the person moved the tab to), not another step */
  recheck?: true
  /** SPEED5 PHASES: the round trips this step made to Acira's server, by call name: how many and the milliseconds (numbers only; measures, nothing reads it) */
  calls?: Map<string, { n: number; ms: number }>
}
const store = new AsyncLocalStorage<StepScope>()

/** One dispatch of one step is one scope: a nested or parallel dispatch gets its own, never shares one. */
export const runInStep = <T>(fn: () => T): T => store.run({}, fn)

/** CREDIT3: name the step of this scope (once, where the dispatcher counts the call). */
export function noteStepId(sid: string): void {
  const s = store.getStore()
  if (s && s.sid === undefined) s.sid = sid
}
/** CREDIT3: the identity of the step in force; undefined outside a step scope. */
export const stepId = (): string | undefined => store.getStore()?.sid

/** CREDIT10: the person pressed Allow (panel or phone) on a question of this step. Never from a remembered, learned or automatic answer. */
export function noteStepApproved(): void {
  const s = store.getStore()
  if (s) { s.approved = true; s.priced = true }
}
/** CREDIT12: the server's answer to this step was not a block: its price may have been charged (the end report can refund it if the step did not happen) */
export function noteStepPriced(): void {
  const s = store.getStore()
  if (s) s.priced = true
}
/** CREDIT12 HB6: run `fn` (the re-check of the page on the tab) so that its decisions are marked as the re-check of the step in force. */
export async function asRecheck<T>(fn: () => Promise<T>): Promise<T> {
  const s = store.getStore()
  if (!s) return fn()
  s.recheck = true
  try { return await fn() } finally { delete s.recheck }
}
/** CREDIT15: run `fn` as the re-check of an EARLIER step of this task (its identity `sid`), outside that step's own scope: the decision carries the step's sid and the re-check marker, so the Worker prices it as that step again (a rise only). */
export function asRecheckOf<T>(sid: string, fn: () => Promise<T>): Promise<T> {
  return runInStep(() => { noteStepId(sid); return asRecheck(fn) })
}
/** SPEED5 PHASES: one round trip (or, with ms 0 and a `~reuse` name, one answer taken from the task's kept ones) of the step in force. Never throws, never reads a body. */
export function noteServerCall(name: string, ms: number): void {
  const s = store.getStore()
  if (!s) return
  const c = ((s.calls ??= new Map()).get(name) ?? { n: 0, ms: 0 })
  c.n += 1
  c.ms += Math.max(0, Math.round(ms))
  s.calls!.set(name, c)
}
/** SPEED5 PHASES: what the step in force asked the server so far, as `srv.<call>` (ms) and `srv.<call>#` (count). */
export function serverCallsOfStep(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of store.getStore()?.calls ?? []) {
    out[`srv.${k}`] = v.ms
    out[`srv.${k}#`] = v.n
  }
  return out
}
export const stepRecheck = (): boolean => store.getStore()?.recheck === true
export const stepPriced = (): boolean => store.getStore()?.priced === true
/** CREDIT10: has the person allowed a question of the step in force? */
export const stepApproved = (): boolean => store.getStore()?.approved === true

/** The step in force (the dispatcher's action digest). A different digest than the one answered = a changed step = not covered. */
export function noteStepDigest(digest: string): void {
  const s = store.getStore()
  if (s) s.digest = digest
}

/** The person said yes to the question of THIS step (the digest they were asked about). */
export function noteStepAnswered(digest: string): void {
  const s = store.getStore()
  if (s) { s.digest = digest; s.answered = digest }
}

/** The person answered yes to this step and the step in force is the one they answered. Outside a step scope: false. */
export function stepAnswered(): boolean {
  const s = store.getStore()
  return !!s && s.answered !== undefined && s.answered === s.digest
}

/**
 * The step's own verdict, as the comparison of the held effect's row reads it AFTER the person said yes to the step: an away question (only the away rule, a locked ask of the strict stand-in) that the person
 * answered no longer raises the step to `ask` for the second check of the same step. Anything else (a verdict of the server, a person's rule, a block) is returned as it was.
 */
export function lowerAfterYes(v: Verdict): Verdict {
  if (v.decision !== 'ask' || v.ruleIds.length === 0 || !v.ruleIds.every((id) => id === AWAY_RULE) || !stepAnswered()) return v
  return { ...v, decision: 'allow' }
}

/**
 * FIX18 (RULED 10 Dec 2026 by the team): the verdict is the away question of a step: the strict stand-in's own locked ask (only the away rule), given while Acira's safety server cannot be reached. The
 * dispatcher's rules gate does not stand in front of it ("the rules for this task were not set yet"): while away the device does not know the class of a step (the class table is the server's), so the runtime
 * cannot raise the card for it, and a refusal would end the step with no question at all. The person decides this step, which is stricter than a row of a card. A server's verdict, a block and an allow never match.
 */
export function awayAsk(v: Verdict): boolean {
  return v.decision === 'ask' && v.ruleIds.length > 0 && v.ruleIds.every((id) => id === AWAY_RULE)
}
