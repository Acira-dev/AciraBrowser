// SPDX-License-Identifier: AGPL-3.0-only
// WP-C: a TrialRunner harness that mirrors the dispatcher's stage i (sync check + ledger mark + tool.run start) and
// RunManager.stop() (lifecycle 'stopping', epoch += 1, run.abort, host.trial.abortRun — all synchronous) around a
// FakeTrialHost. Used by the runner unit tests and the Stop-race fuzz.

import type { DFacts, QTrialDecision, QuarantineContext, RunEvent, ToolResult, TrialRawFacts } from '../../src/contracts'
import { TrialRunner, type TrialAskOutcome, type TrialConfig, type TrialRunInput } from '../../src/quarantine/trial'
import { Ledger } from '../../src/runtime/ledger'
import { Run } from '../../src/runtime/run'
import { anySignal } from '../../src/runtime/util'
import { MemStore } from '../runtime/helpers'
import { FakeTrialHost, type FakeTrialScenario } from './fake-trial-host'

export type Decide = (raw: TrialRawFacts, ctx: { trialId: string; round: number }) => QTrialDecision['outcome'] | Promise<QTrialDecision['outcome']>

export interface TrialHarnessOptions {
  scenario?: FakeTrialScenario
  decide?: Decide
  /** The human's answer while the trial holds. Default: approve. */
  ask?: (d: QTrialDecision, raw: TrialRawFacts, h: TrialHarness) => Promise<TrialAskOutcome> | TrialAskOutcome
  config?: Partial<TrialConfig>
  /** What the click returns (default ok/done) and whether it throws. */
  toolResult?: () => ToolResult | Promise<ToolResult>
  toolThrows?: boolean
  /** The click tool does not return until the trial is released or dropped (CDP hangs during a held navigation). */
  toolHangsWhileHeld?: boolean
  /** No clearance issued on allow (tests the allow-without-clearance downgrade). */
  noClearance?: boolean
  recheck?: () => Promise<boolean>
  tabId?: string
}

export interface TrialHarness {
  host: FakeTrialHost
  run: Run
  ledger: Ledger
  events: RunEvent[]
  runner: TrialRunner
  indicators: string[]
  clicks: number
  approvals: Map<string, 'granted' | 'consumed' | 'invalid'>
  clearances: Map<string, { trialId: string; digest: string; used: boolean }>
  opsSettled: string[]
  decisions: QTrialDecision[]
  input(over?: Partial<TrialRunInput>): TrialRunInput
  stop(): void
  stoppedAt?: number
}

export function makeTrialHarness(o: TrialHarnessOptions = {}): TrialHarness {
  const host = new FakeTrialHost(o.scenario ?? { requests: [{ url: 'https://api.shop.a.test/v1/like', method: 'POST', body: '{"id":1}' }] })
  const store = new MemStore()
  const events: RunEvent[] = []
  const ledger = new Ledger(store, (e) => events.push(e), Date.now)
  const run = new Run({
    id: `run-${Math.random().toString(36).slice(2, 8)}`,
    chatId: 'chat-1',
    principal: { kind: 'agent', chatId: 'chat-1' },
    home: { profileId: 'prof-a', label: 'A', name: 'Personal', home: true },
    title: 'Test run',
    posture: 'ask_first',
    budget: {} as never,
    startedAt: Date.now(),
  })
  run.syncState = () => undefined
  const tabId = o.tabId ?? 'tab-1'
  const approvals = new Map<string, 'granted' | 'consumed' | 'invalid'>()
  const clearances = new Map<string, { trialId: string; digest: string; used: boolean }>()
  const decisions: QTrialDecision[] = []
  let round = 0
  let approvalSeq = 0

  const h: TrialHarness = {
    host,
    run,
    ledger,
    events,
    indicators: [],
    clicks: 0,
    approvals,
    clearances,
    opsSettled: [],
    decisions,
    runner: undefined as unknown as TrialRunner,
    stop() {
      // RunManager.stop(): synchronous lifecycle + epoch + abort, then the synchronous host.trial.abortRun.
      if (!run.isLive()) return
      run.lifecycle = 'stopping'
      run.epoch += 1
      run.abort.abort(new Error('Stopped'))
      host.abortRun(run.id, 'stop')
      h.stoppedAt = host.releaseCalls
    },
    input(over = {}) {
      const epoch = run.epoch
      const signal = anySignal([run.abort.signal])
      const base: TrialRunInput = {
        run,
        epoch,
        tabId,
        digest: 'digest-1',
        workerId: 'root',
        call: { tool: 'act', args: { kind: 'click', ref: 'e1' } },
        dfacts: {} as DFacts,
        qctx: { runId: run.id, workerId: 'root', digest: 'digest-1' } as QuarantineContext,
        signal,
        start: ({ trialId }) => {
          // the dispatcher's stage i: SYNC check, ledger mark, tool.run started without an await
          if (!run.canExecute(epoch) || signal.aborted) return { refused: { ok: false, delivery: 'not_sent', code: 'cancelled', message: 'stopped', retryable: false } }
          const opId = `${run.id}:op${++run.opSeq}`
          if (!ledger.markSent(run, { opId, tool: 'act', workerId: 'root', tabId, digest: 'digest-1', startedAt: Date.now(), effect: 'write', trial: { trialId, state: 'armed' } })) {
            return { refused: { ok: false, delivery: 'not_sent', code: 'internal', message: 'ledger', retryable: false } }
          }
          const promise = (async (): Promise<ToolResult> => {
            h.clicks += 1
            host.click(tabId)
            if (o.toolThrows) throw new Error('connection lost')
            if (o.toolHangsWhileHeld) {
              // like act's CDP waits during a held main-frame navigation: nothing returns until the trial is released or dropped
              const t = host.activeTrial(tabId) ?? host.last
              await new Promise<void>((resolve) => {
                const poll = () => (!t || t.state() === 'released' || t.state() === 'dropping' || t.state() === 'dropped' ? resolve() : setTimeout(poll, 1))
                poll()
              })
            }
            return o.toolResult ? o.toolResult() : { ok: true, delivery: 'done', data: { text: 'clicked' } }
          })()
          void promise.then(
            () => h.opsSettled.push(opId),
            () => h.opsSettled.push(opId),
          )
          return { opId, promise }
        },
        ask: async (d, raw) => {
          const id = `appr-${++approvalSeq}`
          approvals.set(id, 'granted')
          if (o.ask) {
            const r = await o.ask(d, raw, h)
            if (!r.granted) approvals.set(id, 'invalid')
            return r.granted ? { ...r, approvalId: r.approvalId || id } : r
          }
          return { granted: true, approvalId: id, via: 'panel' }
        },
        consumeApproval: (id) => {
          if (approvals.get(id) !== 'granted') return false
          approvals.set(id, 'consumed')
          return true
        },
        invalidateApproval: (id) => {
          if (approvals.get(id) === 'granted') approvals.set(id, 'invalid')
        },
        ...(o.recheck ? { recheckDigest: o.recheck } : {}),
      }
      return { ...base, ...over }
    },
  }

  h.runner = new TrialRunner({
    host: {
      setWorkingIndicator: async (_tab, s) => {
        h.indicators.push(s.mode)
      },
      trial: host,
    },
    quarantine: {
      resolveTrial: async (_call, _d, raw, ctx) => {
        round += 1
        const outcome = o.decide ? await o.decide(raw, { trialId: ctx.trialId, round }) : 'allow'
        const dec: QTrialDecision = { outcome, ruleIds: outcome === 'block' ? ['B5'] : outcome === 'allow' ? ['A7'] : ['B7'], tpl: `quarantine.${outcome}`, caseId: `case-${round}` }
        if (outcome === 'allow' && !o.noClearance) {
          const id = `clr-${round}`
          clearances.set(id, { trialId: ctx.trialId, digest: ctx.digest, used: false })
          dec.clearanceId = id
        }
        decisions.push(dec)
        return dec
      },
      consumeClearance: (id, i) => {
        const c = clearances.get(id)
        if (!c || c.used || (i.trialId !== undefined && c.trialId !== i.trialId)) return false
        c.used = true
        return true
      },
    },
    ledger,
    now: Date.now,
    config: { window: { quietMs: 0, minMs: 0, capMs: 50 }, dropWaitMs: 500, armTimeoutMs: 500, tool: { waitMs: 20, maxMs: 200, afterReleaseMs: 500 }, ...o.config },
  })
  return h
}
