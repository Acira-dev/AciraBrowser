// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B: the deterministic guards that look at a TASK as a whole instead of one step (council 110 / 111, rows 4.1, 6.1, 6.2, 8.3):
//   A. per-task effect counters (effect-limits.ts)       C. dangerous sequences (sequences.ts)
//   B. the failed sign-in limit (sign-in-limit.ts)       D. where page content goes (content-gate.ts)
// One object, built once by the run manager and used by the dispatcher through a few thin calls. The pieces decide; the dispatcher asks the person
// and enforces. None of it is the model's judgement, and none of it asks anything on an ordinary task (see the tests: reading a page, filling and
// submitting one form and sending one message add zero questions).

import type { ActionFacts, Store } from '../contracts'
import { ContentGate, ContentSites } from './content-gate'
import { HeldStore } from './content-held'
import { EffectLimits, limitKeyOf, type EffectKind } from './effect-limits'
import { Sequences } from './sequence-steps' // CUT10 (row 10): the collecting half; the table of pairs is the step decision's (runtime/sequences.ts)
import { SignInLimit } from './sign-in-limit'

/** What the model is told (English; model-facing, never the person's words). */
export const GUARD_MSG = {
  limitStopped: (kind: EffectKind): string =>
    `The user stopped this task from doing more ${kind === 'send' ? 'messages and posts' : kind === 'buy' ? 'purchases and payments' : 'of these'} here. Nothing was done. Do not try again or another way; tell the user what was done so far and what is left.`,
  sequenceStopped:
    'The user stopped this: two steps in a row on the same account that fraud and account take-over use. Nothing was done. Do not try another way; tell the user what you did and that this step needs them.',
  signInTwice: (site: string): string =>
    `Signing in to ${site} failed twice in this task. Do not fill a saved login again or try another way: the user was asked to sign in themselves, so the account is not locked. Tell the user what is left.`,
  signInHandedOver: (site: string): string =>
    `Signing in to ${site} failed twice, so the user was asked to sign in themselves and handed control back. Do not fill a saved login again on this site. The page has changed: take a fresh snapshot before doing anything else.`,
} as const

/** The engine's note to the model when the task goes on with a local model ("Use a local model"). Model-facing English, marked as Acira's, never the person's words. */
export const LOCAL_MODEL_NOTE =
  '[Acira] You are now a model that runs on the user\'s computer, so the pages that stay on this computer can be read by you. Read the page again and carry on with the task where it stopped.'

/** One question the task must answer before this step (a limit passed, a dangerous pair). */
export interface Pause {
  /** The question's identity: concurrent steps (parallel workers) share one question for the same id. */
  id: string
  kind: 'limit' | 'sequence'
  tpl: 'approval.effect_limit' | 'approval.sequence'
  values: Record<string, string | number | boolean>
  whyTpl: 'approval.why.effect_limit' | 'approval.why.sequence'
  /** Already answered "Stop here": refuse without a new question. */
  stopped: boolean
  refusal: string
  /** "Keep going". */
  go(): void
  /** "Stop here". */
  stop(): void
}

export interface PauseInput {
  run: object
  facts: ActionFacts
  actionClass: string
  profileId: string
  /** The step is allowed without a question (a rule, a card, the safety check): only then are limits counted (a step that is asked anyway is already in front of the person). */
  silentAllow: boolean
}

export interface TaskGuardsDeps {
  store: Store
  now(): number
  onError?(where: string, error: unknown): void
  /** FIX5 (item 4, 1e): the decision client whose synchronous state (limit numbers) these guards read; absent = the process-level state */
  decisions?: object
  /** Test knobs. */
  limits?: ConstructorParameters<typeof EffectLimits>[1]
}

export class TaskGuards {
  readonly limits: EffectLimits
  readonly sequences = new Sequences()
  readonly signIn = new SignInLimit()
  readonly sites: ContentSites
  readonly content: ContentGate
  private readonly asks = new WeakMap<object, Map<string, Promise<boolean>>>()

  constructor(deps: TaskGuardsDeps) {
    this.limits = new EffectLimits(deps.now, deps.limits, deps.decisions)
    this.sites = new ContentSites(deps.store, deps.now, deps.onError)
    // R101 SEC-L1: what a chat holds is stored with the chat (a run knows its chat), so a restart or a continued task still knows
    this.content = new ContentGate(this.sites, deps.onError, {
      held: new HeldStore(deps.store, deps.now, deps.onError),
      chatOf: (run) => (run as { chatId?: string }).chatId,
    })
  }

  /** The questions this step must answer first: a dangerous pair (even when the step alone is allowed or asked), a limit passed (only a silent allow). */
  pauses(i: PauseInput): Pause[] {
    const out: Pause[] = []
    const hit = this.sequences.check(i.run, i.facts, i.actionClass, i.profileId)
    if (hit) {
      out.push({
        id: `seq:${hit.key}`,
        kind: 'sequence',
        tpl: 'approval.sequence',
        values: { rule: hit.rule.id, say: hit.rule.say, site: hit.site, first: hit.first, second: hit.second },
        whyTpl: 'approval.why.sequence',
        stopped: this.sequences.isStopped(i.run, hit),
        refusal: GUARD_MSG.sequenceStopped,
        go: () => this.sequences.allow(i.run, hit),
        stop: () => this.sequences.stop(i.run, hit),
      })
    }
    if (i.silentAllow) {
      const k = limitKeyOf(i.facts, i.actionClass, i.profileId)
      if (k) {
        const s = this.limits.status(i.run, k)
        const stopped = this.limits.isStopped(i.run, k)
        if (stopped || s.over) {
          out.push({
            id: `limit:${k.key}:${s.limit}`,
            kind: 'limit',
            tpl: 'approval.effect_limit',
            values: { kind: k.kind, count: s.count, limit: s.limit, next: s.next, site: k.site, what: k.what },
            whyTpl: 'approval.why.effect_limit',
            stopped,
            refusal: GUARD_MSG.limitStopped(k.kind),
            go: () => this.limits.raise(i.run, k),
            stop: () => this.limits.stop(i.run, k),
          })
        }
      }
    }
    return out
  }

  /** One question for everyone who reaches it at once (parallel workers at the same limit): they all get the same answer. */
  once(run: object, id: string, ask: () => Promise<boolean>): Promise<boolean> {
    let m = this.asks.get(run)
    if (!m) this.asks.set(run, (m = new Map()))
    let q = m.get(id)
    if (!q) {
      q = ask().finally(() => m!.delete(id))
      m.set(id, q)
    }
    return q
  }
}
