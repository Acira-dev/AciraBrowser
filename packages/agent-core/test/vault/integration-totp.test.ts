// SPDX-License-Identifier: AGPL-3.0-only
// fill_saved_totp and the username-only sign-in step inside R's real dispatcher + approvals: they are credential_fill (Ask here with the stub gate, Allow + Windows Hello
// by default), every use leaves an audit step in the run's ledger that names the masked login and what was done, and neither the code nor the seed is anywhere in it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TargetFacts, ToolResult } from '../../src/contracts'
import { classify } from '../../src/policy'

vi.mock('../../src/tools/facts', () => ({ resolveTargetFacts: vi.fn(), targetFor: vi.fn() }))

import { resolveTargetFacts } from '../../src/tools/facts'
import { createVaultTools, resetVaultSessions } from '../../src/vault'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from '../runtime/helpers'

const resolve = vi.mocked(resolveTargetFacts)
const LOGIN_ID = 'a'.repeat(32)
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
  e3: field({ ref: 'e3', backendNodeId: 13, inputType: 'text', autocomplete: 'one-time-code', isCredentialField: true, isOtpField: true }),
}

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
  resetVaultSessions()
  resolve.mockReset()
})

async function setup() {
  const h = makeHarness({ agent: idleAgent(), extraTools: createVaultTools() })
  harnesses.push(h)
  const fill = vi.fn(async (_req: any, _signal: AbortSignal): Promise<ToolResult<{ filled: true }>> => ({ ok: true, delivery: 'done', data: { filled: true } }))
  ;(h.host as any).vault = {
    list: async () => [{ itemId: LOGIN_ID, revision: 3, kind: 'login', origin: 'http://login.localhost:3000', usernameMasked: 'car...@example.test', hasTotp: true }],
    fill,
  }
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('http://login.localhost:3000/', { active: false })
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

describe('2FA fill through the dispatcher', () => {
  it('is classified credential_fill (never a model-typed credential entry, whatever the field is), asks, fills once, and the audit step names the masked login without any code', async () => {
    const { h, run, tab, fill, call, pending } = await setup()
    expect((await call('list_saved_logins', {})).ok).toBe(true)

    const filling = call('fill_saved_totp', { tab: tab.tabId, itemId: LOGIN_ID, codeRefs: ['e3'] })
    const request = await pending()
    expect(request.actionClass).toBe('credential_fill')
    expect(fill).not.toHaveBeenCalled()
    expect(request.values.label).toBe('2FA code for car...@example.test on login.localhost:3000')
    h.rt.answerApproval({ id: request.id, choice: 'allow_once', via: 'panel' })
    const result = await filling
    expect(result).toMatchObject({ ok: true, data: { filled: true } })
    expect(fill.mock.calls[0]![0].fields.map((f: any) => f.part)).toEqual(['totp'])

    const step = h.steps(run.id).find((s) => s.tool === 'fill_saved_totp')!
    expect(step).toMatchObject({ actionClass: 'credential_fill', delivery: 'done', kind: 'vault_fill', decidedBy: 'user' })
    expect(step.summary).toBe('Acira typed your one-time code for car...@example.test on login.localhost:3000; the code is never shown')
    // nothing in the whole ledger of this run is a code, a seed or a password
    const everything = JSON.stringify(h.events)
    expect(everything).not.toMatch(/\b\d{6}\b/)
    expect(everything).not.toContain('JBSWY3DP')
  })

  it('a refused or cancelled use is audited too (delivery not_sent)', async () => {
    const { h, run, tab, fill, call, pending } = await setup()
    await call('list_saved_logins', {})
    const filling = call('fill_saved_totp', { tab: tab.tabId, itemId: LOGIN_ID, codeRefs: ['e3'] })
    const request = await pending()
    h.rt.answerApproval({ id: request.id, choice: 'deny', via: 'panel' })
    expect(await filling).toMatchObject({ ok: false, code: 'denied_by_user', delivery: 'not_sent' })
    expect(fill).not.toHaveBeenCalled()
    const step = h.steps(run.id).find((s) => s.tool === 'fill_saved_totp')!
    expect(step.delivery).toBe('not_sent')
    // SEC-REAL-1 r2: a declined use never reads as done (it said "Typed a 2FA code")
    expect(step.summary).toBe('Asked to type a 2FA code: you said no')
  })

  it('a username-only sign-in step is a normal login fill, audited as such', async () => {
    const { h, run, tab, fill, call, pending } = await setup()
    await call('list_saved_logins', {})
    const filling = call('fill_saved_login', { tab: tab.tabId, itemId: LOGIN_ID, usernameRef: 'e1' })
    const request = await pending()
    expect(request.actionClass).toBe('credential_fill')
    h.rt.answerApproval({ id: request.id, choice: 'allow_once', via: 'panel' })
    expect(await filling).toMatchObject({ ok: true })
    expect(fill.mock.calls[0]![0].fields.map((f: any) => f.part)).toEqual(['username'])
    expect(h.steps(run.id).find((s) => s.tool === 'fill_saved_login')!.summary).toMatch(/^Filled only the username of a saved login/)
  })
})

describe('policy classes of the new vault uses', () => {
  const base = { effect: 'write' as const, tabId: 't1', url: 'https://site.test/', origin: 'https://site.test' }
  const vault = (part: string, kind: 'login' | 'card' = 'login') => ({ itemId: 'a'.repeat(32), revision: 1, kind, label: 'x', part }) as never
  it('2FA, username-only, generated password and save are all credential_fill, even when the target is an OTP field', () => {
    for (const part of ['totp', 'identifier', 'generate']) {
      const facts = { ...base, tool: 't', kind: 'vault_fill' as const, target: FIELDS.e3, vault: vault(part) }
      expect(classify(facts as never, {} as never).actionClass).toBe('credential_fill')
    }
    // storing a new password in the vault is always asked (account_change), see save-card.test.ts
    expect(classify({ ...base, tool: 't', kind: 'vault_fill' as const, vault: vault('save') } as never, {} as never).actionClass).toBe('account_change')
  })
})
