// SPDX-License-Identifier: AGPL-3.0-only
// WP-C: the real dispatcher + run manager + C's real policy engine/content guard, with a FakeTrialHost as BrowserHost.trial,
// a scripted trial gate (pre-click resolve / prepass / resolveTrial / clearance CAS bound to digest + trialId) and an
// unnamed icon button tool (class `unknown` -> `unknown_action` only) whose click fires the scenario requests.
import type { QTrialDecision, RunEvent, TargetFacts, ToolResult, TrialRawFacts } from '../../src/contracts'
import { createContentGuard, createPolicyEngine, createRulesPort } from '../../src/policy'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'
import { FakeTrialHost, type FakeTrialScenario } from './fake-trial-host'

export type Outcome = QTrialDecision['outcome']
export const TRIAL_URL = 'https://mail.example/api/star'

const idleAgent = () =>
  fakeAgentFactory((opts) => new Promise<void>((resolve) => {
    if (opts.signal?.aborted) return resolve()
    opts.signal?.addEventListener('abort', () => resolve(), { once: true })
  }))

export function trialGate(o: { decide?: (raw: TrialRawFacts, round: number) => Outcome | Promise<Outcome>; preClick?: Outcome; prepass?: boolean; triggers?: string[] }) {
  const clearances = new Map<string, { trialId?: string; digest: string; used: boolean }>()
  const calls = { resolve: 0, resolveTrial: 0, raw: [] as TrialRawFacts[] }
  let n = 0
  const gate = {
    triggers: () => [...(o.triggers ?? [])],
    async resolve() {
      calls.resolve += 1
      return { outcome: o.preClick ?? 'ask_user', ruleIds: ['C1'], tpl: 'c1.pre_click', caseId: `pre-${++n}` }
    },
    prepass: () => ({ trial: o.prepass !== false, reason: o.prepass === false ? 'test_veto' : 'ok' }),
    async resolveTrial(_c: unknown, _d: unknown, raw: TrialRawFacts, ctx: { trialId: string; digest: string }): Promise<QTrialDecision> {
      calls.resolveTrial += 1
      calls.raw.push(raw)
      const outcome = o.decide ? await o.decide(raw, calls.resolveTrial) : 'allow'
      const dec: QTrialDecision = {
        outcome,
        ruleIds: outcome === 'allow' ? ['A7'] : outcome === 'block' ? ['B5'] : ['B7'],
        tpl: `q.trial.${outcome}`,
        caseId: `case-${++n}`,
        heldEffects: raw.requests.filter((r) => r.state === 'held').map((r) => ({ method: r.method, host: new URL(r.url).host, site: 'same_site' as const, resourceType: r.resourceType, bytes: r.body?.bytes ?? 0 })),
      }
      if (outcome === 'allow') {
        const id = `clr-${n}`
        clearances.set(id, { trialId: ctx.trialId, digest: ctx.digest, used: false })
        dec.clearanceId = id
      }
      return dec
    },
    consumeClearance(id: string, i: { runId: string; digest: string; trialId?: string }) {
      const c = clearances.get(id)
      if (!c || c.used || c.digest !== i.digest || (c.trialId !== undefined && c.trialId !== i.trialId)) return { ok: false }
      c.used = true
      return { ok: true }
    },
    onRunStopped() {},
  }
  return { gate, calls, clearances }
}

const T = (o: Partial<TargetFacts> & { name: string }): TargetFacts => ({ ref: 'e1', role: 'button', backendNodeId: 7, isCredentialField: false, isPaymentField: false, ...o })

export interface TrialSetupOptions {
  scenario?: FakeTrialScenario
  decide?: (raw: TrialRawFacts, round: number) => Outcome | Promise<Outcome>
  preClick?: Outcome
  noTrialHost?: boolean
  toolThrows?: boolean
  prepass?: boolean
  /** Q-SEC: scripted quarantine triggers (e.g. ['cross_profile']), the tab's profile (another profile is granted), the control's label. */
  triggers?: string[]
  profileId?: string
  targetName?: string
  /** Reuse one harness across fuzz iterations (a new run each time). */
  harness?: { h: Harness; trialHost: FakeTrialHost; q: ReturnType<typeof trialGate> }
}

export function makeTrialRuntime(o: TrialSetupOptions = {}) {
  const guard = createContentGuard()
  const policy = createPolicyEngine({ guard })
  const rules = createRulesPort(policy)
  const trialHost = new FakeTrialHost(o.scenario ?? { requests: [{ url: TRIAL_URL, method: 'POST', body: '{"id":42}' }] })
  const q = trialGate({ ...(o.decide ? { decide: o.decide } : {}), ...(o.preClick ? { preClick: o.preClick } : {}), ...(o.prepass !== undefined ? { prepass: o.prepass } : {}), ...(o.triggers ? { triggers: o.triggers } : {}) })
  const h = makeHarness({ agent: idleAgent(), overrides: { policy, guard: guard as never, rules, quarantine: q.gate as never, grants: { check: () => ({ ok: true, grantId: 'grant-test' }), flowAllowed: () => true, revoke: () => {} } as never } })
  if (!o.noTrialHost) Object.assign(h.host, { trial: trialHost })
  return { h, trialHost, q }
}

export async function setupTrial(o: TrialSetupOptions = {}, chatId = 'chat-1') {
  const { h, trialHost, q } = o.harness ?? makeTrialRuntime(o)
  const { run } = await startIdleAgentRun(h, { chatId, text: 'Check my inbox. https://mail.example' })
  const tab = h.host.addTab('https://mail.example/inbox', o.profileId ? { profileId: o.profileId } : {})
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  let clicks = 0
  const toolName = `icon_click_${run.id.replace(/[^a-z0-9]/gi, '').slice(-8)}`
  h.rt.registerTool({
    name: toolName,
    description: 'x',
    inputSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) },
    effect: 'write' as const,
    async facts() {
      return { tool: toolName, kind: 'click' as const, effect: 'write' as const, tabId: tab.tabId, profileId: o.profileId ?? 'prof-a', url: 'https://mail.example/inbox', origin: 'https://mail.example', target: T({ name: o.targetName ?? '' }) }
    },
    async run() {
      clicks += 1
      h.world.runs.push({ tool: 'act', startedAt: Date.now(), args: {}, afterStop: h.world.stopFlag.stopped })
      trialHost.click(tab.tabId)
      if (o.toolThrows) throw new Error('connection lost')
      return { ok: true as const, delivery: 'done' as const, data: { text: 'clicked' } }
    },
  } as never)
  const call = (signal = new AbortController().signal): Promise<ToolResult> => h.rt.dispatcher.dispatch(run, { tool: toolName, args: {}, workerId: 'root', signal })
  const steps = () => h.events.filter((e): e is Extract<RunEvent, { type: 'step' }> => e.type === 'step' && e.runId === run.id).map((e) => e.step)
  return { h, run, tab, call, trialHost, q, clicks: () => clicks, steps }
}
