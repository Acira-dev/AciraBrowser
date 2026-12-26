// SPDX-License-Identifier: AGPL-3.0-only
// The vault tools inside R's real dispatcher + approvals (stub policy gate): classes credential_fill / card_fill are Ask, the approval
// is one-shot and digest-bound, a phone may Allow once, Stop cancels before anything is filled, the model only sees {filled:true}.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TargetFacts, ToolResult } from '../../src/contracts'

vi.mock('../../src/tools/facts', () => ({ resolveTargetFacts: vi.fn(), targetFor: vi.fn() }))
// VAULT4: the fake host has no page text; a card fill needs a readable order total (never "unknown, so go"), so the order reading is stubbed
vi.mock('../../src/vault/card-guard-run', async (orig) => {
  const real = await orig<typeof import('../../src/vault/card-guard-run')>()
  return { ...real, readOrder: vi.fn(async (_ctx: unknown, tab: { url: string }) => ({ merchant: real.merchantOf(tab.url), totalMinor: 5400, currency: 'USD', display: '$54.00' })) }
})

import { resolveTargetFacts } from '../../src/tools/facts'
import { createVaultTools, resetVaultSessions } from '../../src/vault'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'

const resolve = vi.mocked(resolveTargetFacts)
const LOGIN_ID = 'a'.repeat(32)
const CARD_ID = 'b'.repeat(32)
const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((done) => {
        if (opts.signal?.aborted) return done()
        opts.signal?.addEventListener('abort', () => done(), { once: true })
      }),
  )

const field = (over: Partial<TargetFacts>): TargetFacts => ({ ref: 'e1', role: 'textbox', name: '', tagName: 'input', inputType: 'text', backendNodeId: 1, isCredentialField: false, isPaymentField: false, documentId: 'F:L', frameId: 'F', frameUrl: 'http://login.localhost:3000/', ...over })
const FIELDS: Record<string, TargetFacts> = {
  e1: field({ ref: 'e1', backendNodeId: 11, inputType: 'email', autocomplete: 'username' }),
  e2: field({ ref: 'e2', backendNodeId: 12, inputType: 'password', autocomplete: 'current-password', isCredentialField: true }),
}

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
  resetVaultSessions()
  resolve.mockReset()
})

async function setup(url = 'http://login.localhost:3000/') {
  const h = makeHarness({ agent: idleAgent(), extraTools: createVaultTools() })
  harnesses.push(h)
  const fill = vi.fn(async (_req: any, _signal: AbortSignal): Promise<ToolResult<{ filled: true }>> => ({ ok: true, delivery: 'done', data: { filled: true } }))
  ;(h.host as any).vault = {
    list: async () => [
      { itemId: LOGIN_ID, revision: 3, kind: 'login', origin: 'http://login.localhost:3000', usernameMasked: 'car...@example.test' },
      { itemId: CARD_ID, revision: 2, kind: 'card', last4: '4242', brand: 'Visa', expired: false },
    ],
    fill,
  }
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab(url, { active: false })
  h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  resolve.mockImplementation(async (_ctx, _tab, ref) => FIELDS[ref]!)
  const call = (tool: string, args: unknown) => h.rt.dispatcher.dispatch(run, { tool, args, workerId: 'root', signal: new AbortController().signal })
  const pending = async () => {
    await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0)
    return h.rt.approvals.pending(run.id)[0]!
  }
  return { h, run, tab, fill, call, pending }
}

describe('vault tools through the dispatcher', () => {
  it('list is allowed without a card and returns masked metadata; fill asks, then fills once and the model sees {filled:true}', async () => {
    const { h, run, tab, fill, call, pending } = await setup()
    const listed = await call('list_saved_logins', {})
    expect(listed.ok).toBe(true)
    expect(JSON.stringify(listed)).toContain('car...@example.test')
    expect(h.rt.approvals.pending(run.id)).toHaveLength(0)

    const filling = call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, usernameRef: 'e1', passwordRef: 'e2' })
    const request = await pending()
    expect(request.actionClass).toBe('credential_fill')
    expect(request.origin).toBe('http://login.localhost:3000')
    expect(fill).not.toHaveBeenCalled() // nothing before the person answers
    expect(h.rt.answerApproval({ id: request.id, choice: 'allow_once', via: 'phone', deviceId: 'dev1' })).toMatchObject({ ok: true })
    const result = await filling
    expect(result).toMatchObject({ ok: true, data: { filled: true } })
    expect(fill).toHaveBeenCalledTimes(1)
    expect(fill.mock.calls[0]![0]).toMatchObject({ runId: run.id, tabId: tab.tabId, profileId: tab.profileId, itemId: LOGIN_ID, revision: 3 })
    const step = h.steps(run.id).find((s) => s.tool === 'fill_saved_login')!
    expect(step).toMatchObject({ actionClass: 'credential_fill', verdict: 'ask', delivery: 'done' })
    expect(step.decidedBy).toBe('phone')
    // the approval is one-shot: a repeat of the same call asks again
    const again = call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, usernameRef: 'e1', passwordRef: 'e2' })
    const second = await h.waitFor(() => h.rt.approvals.pending(run.id).length > 0).then(() => h.rt.approvals.pending(run.id)[0]!)
    expect(second.id).not.toBe(request.id)
    h.rt.answerApproval({ id: second.id, choice: 'deny', via: 'panel' })
    expect(await again).toMatchObject({ ok: false, code: 'denied_by_user', delivery: 'not_sent' })
    expect(fill).toHaveBeenCalledTimes(1)
  })

  it('Stop before the answer cancels the fill: nothing is filled', async () => {
    const { h, run, tab, fill, call, pending } = await setup()
    await call('list_saved_logins', {})
    const filling = call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, passwordRef: 'e2' })
    await pending()
    await h.rt.stop(run.id)
    const result = await filling
    expect(result.ok).toBe(false)
    expect(fill).not.toHaveBeenCalled()
  })

  it('VAULT1: the step record carries how the fill was verified (a code), the wait is a start / end info notice on the run, and the model result tells it to click sign-in itself', async () => {
    const { h, run, tab, fill, call, pending } = await setup()
    await call('list_saved_logins', {})
    fill.mockImplementationOnce(async (_req: any, _signal: AbortSignal, notes?: any) => {
      notes?.verifying?.(true, { verifier: 'windows' })
      notes?.verified?.('two_step')
      notes?.verifying?.(false, { verifier: 'windows' })
      return { ok: true, delivery: 'done', data: { filled: true } }
    })
    const filling = call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, usernameRef: 'e1', passwordRef: 'e2' })
    const request = await pending()
    h.rt.answerApproval({ id: request.id, choice: 'allow_once', via: 'panel' })
    const result: any = await filling
    expect(result.ok).toBe(true)
    expect(result.data.text).toContain("click the page's own sign-in button yourself")
    const step = h.steps(run.id).find((s) => s.tool === 'fill_saved_login')!
    expect(step.method).toBe('two_step')
    const notices = h.eventsOf('notice', run.id).filter((e: any) => e.tpl === 'notice.vault_verify') as any[]
    expect(notices.map((n) => [n.level, n.values])).toEqual([['info', { state: 'start', verifier: 'windows' }], ['info', { state: 'end', verifier: 'windows' }]])
    expect(JSON.stringify(h.steps(run.id))).not.toMatch(/two_step.*password/i)
  })

  it('VAULT1: an unanswered Hello and a cancelled one each read in their own words on the step (not "could not be done"), with no fill and no method', async () => {
    const { h, run, tab, fill, call, pending } = await setup()
    await call('list_saved_logins', {})
    for (const [code, tool, say, line] of [
      ['timeout', 'timeout', 'say.step.out.verify_timeout', 'Windows Hello was not answered in time. Nothing was filled.'],
      ['denied_by_user', 'cancelled', 'say.step.out.verify_cancelled', 'You canceled Windows Hello. Nothing was filled.'],
    ] as const) {
      fill.mockImplementationOnce(async () => ({ ok: false, delivery: 'not_sent', code, message: line, retryable: false, diagnostic: `os_verify:${tool}:windows` }) as any)
      const filling = call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, passwordRef: 'e2' })
      const request = await pending()
      h.rt.answerApproval({ id: request.id, choice: 'allow_once', via: 'panel' })
      const result: any = await filling
      expect(result).toMatchObject({ ok: false, code, delivery: 'not_sent' })
      const step = h.steps(run.id).filter((s) => s.tool === 'fill_saved_login').at(-1)!
      expect(step.say?.id).toBe(say)
      expect(step.summary).toBe(line)
      expect(step.method).toBeUndefined()
      expect(step.delivery).toBe('not_sent')
    }
  })

  it('an id the model did not get from the list never reaches the host', async () => {
    const { tab, fill, call, h, run } = await setup()
    const result = await call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, passwordRef: 'e2' })
    expect(result).toMatchObject({ ok: false, delivery: 'not_sent' })
    expect(fill).not.toHaveBeenCalled()
    expect(h.rt.approvals.pending(run.id)).toHaveLength(0) // refused in facts(), no approval raised
  })

  it('a login saved for another website is refused before any approval', async () => {
    const { tab, fill, call, h, run } = await setup('http://evil.localhost:3000/')
    await call('list_saved_logins', {})
    const result = await call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, passwordRef: 'e2' })
    expect(result).toMatchObject({ ok: false, delivery: 'not_sent' })
    expect(fill).not.toHaveBeenCalled()
    expect(h.rt.approvals.pending(run.id)).toHaveLength(0)
  })

  it('a card fill is class card_fill (Ask) and carries the payment frame', async () => {
    const { h, run, tab, fill, call, pending } = await setup('http://shop.localhost:3000/checkout')
    FIELDS.e5 = field({ ref: 'e5', backendNodeId: 21, autocomplete: 'cc-number', isPaymentField: true, frameUrl: 'http://pay.localhost:3000/card', frameId: 'PAY' })
    await call('list_saved_cards', {})
    const filling = call('fill_saved_card', { tab: tab.tabId, itemId: CARD_ID, numberRef: 'e5' })
    const request = await pending()
    expect(request.actionClass).toBe('card_fill')
    h.rt.answerApproval({ id: request.id, choice: 'allow_once', via: 'panel' })
    expect(await filling).toMatchObject({ ok: true, data: { filled: true } })
    expect(fill.mock.calls[0]![0].fields.map((f: any) => f.part)).toEqual(['card_number'])
    delete FIELDS.e5
    void run
  })

  it('the phone cannot choose Always for a fill', async () => {
    const { h, tab, call, pending, fill } = await setup()
    await call('list_saved_logins', {})
    const filling = call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, passwordRef: 'e2' })
    const request = await pending()
    const refused = h.rt.answerApproval({ id: request.id, choice: 'always_site', via: 'phone', deviceId: 'dev1' })
    expect(refused.ok).toBe(false)
    expect(fill).not.toHaveBeenCalled()
    h.rt.answerApproval({ id: request.id, choice: 'deny', via: 'panel' })
    await filling
  })
})
