// SPDX-License-Identifier: AGPL-3.0-only
// FIX9 (item 2): the card machinery for the scripted parity tasks (test/guard/parity-tasks.ts). Until now the harness started a run with NO card ("the harness does not run the card machinery"), so
// no scripted task ever carried a card-made task rule on the wire; a release build refused the whole step record of every task that named a site (the card's rule ids carried the site; E2E1 OURS-2)
// and no test saw it. A task with `card` here gets its plan card built by the REAL card code, exactly as compose.ts does it: run-manager `preRunCard` -> `autoRulesCard` -> the real
// `propose_task_rules` tool -> `buildCardX`; the person presses Run on it without changing anything (the default approval: `applyCard` with no edit) unless the task lists edits; the applied rows are
// the run's task rules and ride in every later step record, in the development build and in the cut bundle alike. Not a test file: it registers no test.
import type { ActionClass, Decision, PermissionCard, ToolContext } from '../../src/contracts'
import { createPolicyEngine, type CardEdit } from '../../src/policy'
import { createProposeTaskRulesTool, ENGINE_RAISE } from '../../src/policy/propose-rules-tool'
import type { AciraTool } from '../../src/contracts'
import type { Harness } from '../runtime/helpers'

type Policy = ReturnType<typeof createPolicyEngine>

export interface ParityCard {
  /**
   * how the card is raised: 'engine' (default) = the runtime's own pre-run raise from the person's words (a task that acts); 'model' = the model's own `propose_task_rules` call
   * (a task read as reading has no engine card: the model raises one for the sites it names, with `proposals` as its rows)
   */
  by?: 'engine' | 'model' | 'later'
  /** the model's rows (untrusted proposals: scope, origin, actionClass, decision, reason) */
  proposals?: Array<Record<string, unknown>>
  /** what the person changes on the card before Run (none = the default approval) */
  edits?: CardEdit[]
  /**
   * FIX18: with `by: 'later'`: a model that, when a step is refused `rules_needed`, calls `propose_task_rules` (the person presses Run) and repeats the step, as a real model does after the refusal text.
   * 'later' itself = the task shows NO card before its steps (a task read as reading, started with the server up: the real app's E4-AWAY run); the tool is registered and the runtime's own raise stays wired for
   * the step that needs one, so a step whose class the device knows raises the card itself and a step of an unknown class (the server's table, while away) is refused `rules_needed`.
   */
  modelProposes?: boolean
  /** rules the person saved earlier (the rules page): saved BEFORE the run starts */
  saved?: Array<{ scope: 'website' | 'general'; origin?: string; actionClass: ActionClass; decision: Decision }>
  /** FIX20 B1: the model's OWN rows proposed AFTER the person ran the card (applied silently: no second card), before the steps */
  after?: Array<Record<string, unknown>>
  /** SEARCH3: with `by: 'model'`: the sites the card names (default: the origins of the task's steps), so a step can be on a site the card did NOT name */
  sites?: string[]
}

/** compose.ts `autoRulesCard` `siteOf`: the site label of the card (a bare host for https on the default port; http:// or a port is kept) */
function siteOf(o: string): string {
  try {
    const u = new URL(o)
    const host = u.hostname.replace(/^www\./, '')
    return u.protocol === 'https:' && !u.port ? host : `${u.protocol}//${host}${u.port ? `:${u.port}` : ''}`
  } catch {
    return o
  }
}

export interface CardWiring {
  tool: AciraTool
  /** the runtime's `autoRulesCard` dependency (run-manager preRunCard / the dispatcher's pending write) */
  autoRulesCard(i: Record<string, any>): Promise<void>
  /** the model's own call, for a task whose words the engine reads as reading */
  modelRaise(h: Harness, runId: string, sites: string[]): Promise<void>
  /** FIX20: the model's `card.after` rows, proposed after the card ran */
  modelAfter(runId: string, sites: string[]): Promise<void>
  /** the cards this wiring built, newest last (what the person saw) */
  cards: PermissionCard[]
}

/** The real propose tool of `policy`, answered like a person pressing Run. `harness()` is read lazily (the runtime is built with the override). */
export function cardWiring(policy: Policy, card: ParityCard, harness: () => Harness): CardWiring {
  const cards: PermissionCard[] = []
  const tool = createProposeTaskRulesTool({
    service: policy,
    runContext: (runId) => {
      const c = harness().rt.runContext(runId)
      return c ? { posture: c.posture, userMessage: c.userMessage, profiles: c.profiles, homeProfileId: c.homeProfileId, ...(c.carried ? { carried: c.carried } : {}), ...(c.readingOnly ? { readingOnly: true } : {}) } : undefined
    },
    emitCard: (c) => {
      cards.push(c)
      if (c.state !== 'draft') return
      // the person presses Run: after the tool started to wait for the answer
      setTimeout(() => {
        try {
          policy.applyCard(c.cardId, card.edits ? { edits: card.edits } : {})
        } catch (e) {
          /* a superseded revision: the newer one is answered */
          if (process.env.PARITY_DEBUG) console.log(`[parity-card] applyCard threw: ${String((e as Error)?.stack ?? e).slice(0, 400)}`)
        }
      }, 5)
    },
    setAwaitingRules: (runId, waiting) => harness().rt.setAwaitingRules(runId, waiting),
    markCardApplied: (runId) => harness().rt.markCardApplied(runId),
    offerSites: (runId, sites, signal) => harness().rt.offerPlanSites(runId, sites, signal) ?? Promise.resolve(),
    setPlan: (runId, plan) => harness().rt.setPlan(runId, plan),
    takeAnswer: (runId) => harness().rt.takeCardAnswer(runId) ?? {},
    waitExpiryMs: () => 20_000,
    onWaitExpired: () => undefined,
  }) as unknown as AciraTool
  const ctxOf = (runId: string, workerId: string, signal: AbortSignal): ToolContext => ({
    host: harness().host as never,
    runId,
    workerId,
    signal,
    canUseTab: () => false,
    claimTab: () => {
      throw new Error('The permission card cannot claim tabs')
    },
  })
  return {
    tool,
    cards,
    // the same arguments compose.ts builds (the symbol key never comes from model JSON)
    async autoRulesCard(i: Record<string, any>): Promise<void> {
      const { runId, workerId, origin, actionClass, pendingDecision, signal, when, sites, actionClasses, requested, plan, checking, apps, noAsk, strict } = i
      const pending = when !== 'pre_run' && Boolean(origin) && Boolean(actionClass)
      const engineArgs: Record<string | symbol, unknown> = {
        sites: sites?.length ? sites.map(siteOf) : origin ? [siteOf(origin)] : [],
        rules: pending ? [{ scope: 'website', origin, actionClass, decision: pendingDecision === 'allow' ? 'allow' : 'ask', reason: 'task_needs' }] : [],
        target: 'task',
        [ENGINE_RAISE]: {
          classes: actionClasses ?? (actionClass ? [actionClass] : []),
          when: when ?? 'pending_action',
          ...(plan ? { plan } : {}),
          ...(apps?.length ? { apps } : {}),
          ...(checking ? { checking: true } : {}),
          ...(noAsk !== undefined ? { noAsk } : {}),
          ...(strict === true ? { strict: true } : {}),
          ...(requested ? { requested: { classes: requested.classes, sites: requested.sites.map(siteOf), ...(requested.pairs ? { pairs: requested.pairs.map((p: { site: string; classes: unknown }) => ({ site: siteOf(p.site), classes: p.classes })) } : {}), ...(requested.permitted ? { permitted: requested.permitted } : {}) } } : {}),
        },
      }
      await (tool as unknown as { run(c: ToolContext, a: unknown, x: unknown): Promise<unknown> }).run(ctxOf(runId, workerId, signal), engineArgs, undefined)
    },
    async modelRaise(h, runId, sites) {
      const ac = new AbortController()
      void h
      await (tool as unknown as { run(c: ToolContext, a: unknown, x: unknown): Promise<unknown> }).run(ctxOf(runId, 'root', ac.signal), { sites, rules: card.proposals ?? [], target: 'task' }, undefined)
    },
    async modelAfter(runId, sites) {
      const ac = new AbortController()
      await (tool as unknown as { run(c: ToolContext, a: unknown, x: unknown): Promise<unknown> }).run(ctxOf(runId, 'root', ac.signal), { sites, rules: card.after ?? [], target: 'task' }, undefined)
    },
  }
}
