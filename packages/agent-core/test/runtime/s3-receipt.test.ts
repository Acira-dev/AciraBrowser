// SPDX-License-Identifier: AGPL-3.0-only
// S3 / SC-19: the receipt's "secrets to AI" and "sent without OK" are MEASURED, not constants, and "What leaves this computer" is computed from
// the ledger + the run's own counters (nothing invented; `not_measured` where the agent cannot see).
import { afterEach, describe, expect, it } from 'vitest'
import type { ProfileRef, QuarantineCaseSummary, RunEvent, StepEvent } from '../../src/contracts'
import { createContentGuard } from '../../src/policy'
import { createStubGate } from '../../src/runtime'
import { buildLeaves, RunLeaks, sentOf, sentWithoutOk } from '../../src/runtime/leaks'
import { computeReceipt } from '../../src/runtime/ledger'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const A: ProfileRef = { profileId: 'p1', label: 'A', name: 'Me', home: true }
let at = 1000
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r', chatId: 'c', seq: 1, at: at++, ...e }) as unknown as RunEvent
const step = (over: Partial<StepEvent>): RunEvent => ev({ type: 'step', step: { workerId: 'w', tool: 'act', kind: 'click', profile: A, summary: 'x', delivery: 'done', ...over } })

describe('sentWithoutOk: computed from the steps', () => {
  it('counts delivered actions the rules said to ASK about that ran without a person deciding; nothing else', () => {
    const steps = (list: Array<Partial<StepEvent>>) => list.map((o) => ({ workerId: 'w', tool: 'act', kind: 'click' as const, profile: A, summary: 'x', delivery: 'done' as const, ...o }))
    expect(sentWithoutOk(steps([{ verdict: 'allow', decidedBy: 'rule' }]))).toBe(0)
    expect(sentWithoutOk(steps([{ verdict: 'ask', decidedBy: 'user' }, { verdict: 'ask', decidedBy: 'phone' }]))).toBe(0)
    expect(sentWithoutOk(steps([{ verdict: 'ask', decidedBy: 'rule' }]))).toBe(1)
    expect(sentWithoutOk(steps([{ verdict: 'ask' }]))).toBe(1)
    expect(sentWithoutOk(steps([{ verdict: 'block', decidedBy: 'quarantine_engine' }]))).toBe(1) // a block that was delivered is the worst case
    expect(sentWithoutOk(steps([{ verdict: 'ask', decidedBy: 'rule', delivery: 'not_sent' }, { verdict: 'block', delivery: 'not_sent' }]))).toBe(0) // refused = not sent
    expect(sentWithoutOk(steps([{ verdict: 'ask', decidedBy: 'rule', delivery: 'unknown' }]))).toBe(1) // may have landed
  })

  it('the receipt carries it (it is no longer the literal 0)', () => {
    const r = computeReceipt([step({ verdict: 'ask', decidedBy: 'rule' }), step({ verdict: 'ask', decidedBy: 'user' })])
    expect(r.sentWithoutOk).toBe(1)
    expect(computeReceipt([step({ verdict: 'ask', decidedBy: 'user' })]).sentWithoutOk).toBe(0)
  })
})

describe('secretsToAi: measured at the one place every result is sanitised for the model', () => {
  const guard = createContentGuard()
  const audit = (t: string) => guard.secretAudit(t)

  it('masked secrets are counted as masked, residual ones as having reached the model', () => {
    guard.registerSecret('r', 'S3cr3t-Value-ABCDEF123')
    const l = new RunLeaks()
    // what the dispatcher hands the model: scrubbed
    l.noteModelBound({ text: guard.scrub('the password is S3cr3t-Value-ABCDEF123 and the card is 4111 1111 1111 1111') }, audit)
    expect(l.secretsMasked).toBeGreaterThanOrEqual(2)
    expect(l.registeredToModel + l.patternsToModel).toBe(0)
    // a path that forgot to scrub: the audit sees the registered secret AND the card pattern, so the receipt cannot say 0
    l.noteModelBound({ text: 'oops S3cr3t-Value-ABCDEF123 and 4111 1111 1111 1111' }, audit)
    expect(l.registeredToModel).toBe(1)
    expect(l.patternsToModel).toBe(1)
    const r = computeReceipt([step({})], { leaks: l, model: { provider: 'anthropic/x', local: false } })
    expect(r.secretsToAi).toBe(2)
    expect(r.leaves!.secrets.vaultToModel).toBe(1)
    expect(r.secretsMasked).toBe(l.secretsMasked)
  })

  it('counts text and screenshots that went to the model, nested results included', () => {
    const l = new RunLeaks()
    l.noteModelBound({ text: 'hello world', tabs: [{ title: 'abc' }], image: 'A'.repeat(400), images: ['B'.repeat(40)] }, audit)
    expect(l.modelTextItems).toBe(2)
    expect(l.modelTextChars).toBe('hello world'.length + 'abc'.length)
    expect(l.modelImages).toBe(2)
    expect(l.modelImageBytes).toBe(300 + 30)
    l.noteModelBound(new Uint8Array(10), audit)
    expect(l.modelImages).toBe(3)
  })

  it('a failing audit never changes a result and is simply not counted', () => {
    const l = new RunLeaks()
    l.noteModelBound({ text: 'x' }, () => { throw new Error('boom') })
    expect(l.modelTextItems).toBe(1)
    expect(l.registeredToModel).toBe(0)
  })
})

describe('the view: only measured numbers', () => {
  const q = (ruleIds: string[], outcome: QuarantineCaseSummary['decision']['outcome']): RunEvent =>
    ev({ type: 'quarantine.decided', summary: { caseId: 'c', workerId: 'w', profile: A, triggers: [], decision: { outcome, ruleIds, tpl: 't', caseId: 'c' }, decidedBy: 'engine', latencyMs: 1 } })

  it('sites that received data, from the steps; saved logins and cards counted but never their values', () => {
    const events = [
      step({ kind: 'type', sent: { host: 'shop.test', typedBytes: 12, urlBytes: 0 } }),
      step({ kind: 'navigate', sent: { host: 'shop.test', typedBytes: 0, urlBytes: 40 } }),
      step({ kind: 'vault_fill', sent: { host: 'login.shop.test', typedBytes: 0, urlBytes: 0, vault: 'login' } }),
      step({ kind: 'vault_fill', sent: { host: 'pay.shop.test', typedBytes: 0, urlBytes: 0, vault: 'card' } }),
      step({ kind: 'click', delivery: 'not_sent', sent: { host: 'never.test', typedBytes: 99, urlBytes: 0 } }), // not delivered: not counted
      step({ kind: 'read' }), // no `sent`: a read moves nothing to a site
      q(['A6'], 'allow'), q(['A6'], 'allow'), q(['F4'], 'ask_user'), q(['B3'], 'block'),
    ]
    const v = buildLeaves(events, undefined, { provider: 'anthropic/claude-sonnet-5-5', local: false })
    expect(v.sites.map((s) => s.host)).toEqual(['shop.test', 'login.shop.test', 'pay.shop.test'])
    expect(v.sites[0]).toMatchObject({ host: 'shop.test', actions: 2, typedBytes: 12, urlBytes: 40 })
    expect(v.sites.find((s) => s.host === 'login.shop.test')).toMatchObject({ savedLogins: 1, savedCards: 0 })
    expect(v.sites.some((s) => s.host === 'never.test')).toBe(false)
    expect(v.secrets).toMatchObject({ toModel: 0, vaultToModel: 0, filledIntoSites: 2, crossProfileLeft: 0 })
    expect(v.pageRequests).toBe('not_measured')
    expect(v.model).toMatchObject({ provider: 'anthropic/claude-sonnet-5-5', local: false })
    expect(v.quarantine).toEqual([
      { ruleId: 'A6', outcome: 'allow', count: 2 },
      { ruleId: 'B3', outcome: 'block', count: 1 },
      { ruleId: 'F4', outcome: 'ask_user', count: 1 },
    ])
  })

  it('a run that never reached a model says so (provider null, locality unknown)', () => {
    const v = buildLeaves([], undefined)
    expect(v.model).toMatchObject({ provider: null, local: null, textItems: 0, images: 0 })
    expect(v.sites).toEqual([])
  })

  it('sentOf: the host and byte counts of what an action moved, and nothing of the value', () => {
    expect(sentOf({ tool: 'act', kind: 'type', effect: 'write', origin: 'https://www.Shop.test', text: 'héllo' })).toEqual({ host: 'shop.test', typedBytes: 6, urlBytes: 0 })
    expect(sentOf({ tool: 'navigate', kind: 'navigate', effect: 'read', destinationUrl: 'https://new.example/a/b?q=1', url: 'https://shop.test/' })).toEqual({ host: 'new.example', typedBytes: 0, urlBytes: '/a/b?q=1'.length })
    expect(sentOf({ tool: 'fill_saved_login', kind: 'vault_fill', effect: 'write', origin: 'https://login.shop.test', vault: { itemId: 'i', revision: 1, kind: 'login', label: 'x' } })).toEqual({ host: 'login.shop.test', typedBytes: 0, urlBytes: 0, vault: 'login' })
    expect(sentOf({ tool: 'read', kind: 'read', effect: 'read', origin: 'https://shop.test' })).toBeUndefined()
    expect(sentOf({ tool: 'act', kind: 'click', effect: 'write', origin: 'about:blank' })).toBeUndefined()
  })
})

describe('through the real dispatcher', () => {
  let harnesses: Harness[] = []
  afterEach(async () => {
    for (const h of harnesses) await h.rt.dispose()
    harnesses = []
  })
  const idle = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))

  it('a page that carries a registered secret and a card number: masked, counted, and 0 reached the model; the receipt says so from the events', async () => {
    const guard = createContentGuard()
    const gate = createStubGate()
    void gate
    const h = makeHarness({ agent: idle(), overrides: { guard: guard as never } })
    harnesses.push(h)
    const { run } = await startIdleAgentRun(h)
    const tab = h.host.addTab('https://shop.test/cart', { active: false })
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    guard.registerSecret(run.id, 'S3cr3t-Value-ABCDEF123')
    h.world.pageText.set(tab.tabId, 'Order summary. api password S3cr3t-Value-ABCDEF123. Card 4111 1111 1111 1111.')
    const res = await h.rt.dispatcher.dispatch(run, { tool: 'snapshot', args: { tab: tab.tabId }, workerId: 'root', signal: new AbortController().signal })
    expect(res.ok).toBe(true)
    expect(JSON.stringify(res)).not.toContain('S3cr3t-Value-ABCDEF123')
    expect(run.leaks.modelTextItems).toBeGreaterThan(0)
    expect(run.leaks.secretsMasked).toBeGreaterThanOrEqual(2)
    expect(run.leaks.registeredToModel + run.leaks.patternsToModel).toBe(0)
    const receipt = h.rt.ledger.receipt(run.id, { leaks: run.leaks, model: { provider: 'anthropic/mock', local: false } })
    expect(receipt.secretsToAi).toBe(0)
    expect(receipt.secretsMasked).toBeGreaterThanOrEqual(2)
    expect(receipt.leaves!.model.textChars).toBeGreaterThan(20)
    expect(receipt.leaves!.model.provider).toBe('anthropic/mock')
  })
})
