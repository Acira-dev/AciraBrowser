// SPDX-License-Identifier: AGPL-3.0-only
// The 2FA, two-page sign-in and generated-password tools with a fake host: what the model passes, what facts the gate sees, what the host is asked.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TargetFacts, ToolContext, VaultItemMeta } from '../../src/contracts'

vi.mock('../../src/tools/facts', () => ({ resolveTargetFacts: vi.fn(), targetFor: vi.fn() }))

import { stepSummary } from '../../src/runtime/summary'
import { resolveTargetFacts } from '../../src/tools/facts'
import {
  describeMeta,
  fillGeneratedPasswordTool,
  fillSavedLoginTool,
  fillSavedTotpTool,
  labelFor,
  listSavedLoginsTool,
  resetVaultSessions,
  saveGeneratedPasswordTool,
} from '../../src/vault'

const resolve = vi.mocked(resolveTargetFacts)
const LOGIN_ID = 'a'.repeat(32)
const PLAIN_ID = 'c'.repeat(32)
const items: VaultItemMeta[] = [
  { itemId: LOGIN_ID, revision: 3, kind: 'login', origin: 'http://login.localhost:3000', usernameMasked: 'car...@example.test', hasTotp: true },
  { itemId: PLAIN_ID, revision: 1, kind: 'login', origin: 'http://login.localhost:3000', usernameMasked: 'oth...@example.test' },
]

const field = (over: Partial<TargetFacts>): TargetFacts => ({ ref: 'e1', role: 'textbox', name: '', tagName: 'input', inputType: 'text', backendNodeId: 1, isCredentialField: false, isPaymentField: false, documentId: 'F:L', frameId: 'F', frameUrl: 'http://login.localhost:3000/', ...over })
const user = field({ ref: 'e1', inputType: 'email', autocomplete: 'username', backendNodeId: 11 })
const pass = field({ ref: 'e2', inputType: 'password', autocomplete: 'current-password', backendNodeId: 12, isCredentialField: true })
const code = field({ ref: 'e3', inputType: 'text', autocomplete: 'one-time-code', backendNodeId: 13, isCredentialField: true, isOtpField: true })
const newPass = field({ ref: 'e4', inputType: 'password', autocomplete: 'new-password', backendNodeId: 14, isCredentialField: true })

function makeCtx(url = 'http://login.localhost:3000/') {
  const tab = { tabId: 't1', profileId: 'p1', url, title: 'Login', visible: true, claim: { runId: 'r1', workerId: 'w1', mode: 'owned' as const } }
  const fill = vi.fn(async (_req: any, _signal: AbortSignal) => ({ ok: true as const, delivery: 'done' as const, data: { filled: true as const, itemId: 'f'.repeat(32) } }))
  const host = {
    listProfiles: async () => [{ profileId: 'p1', name: 'Work', isDefault: true, restricted: false }],
    activeProfileId: async () => 'p1',
    listTabs: async () => [tab],
    getTab: async (id: string) => (id === 't1' ? tab : undefined),
    vault: { list: vi.fn(async () => items), fill },
  }
  const ctx = { host, runId: 'r1', workerId: 'w1', signal: new AbortController().signal, canUseTab: () => true, claimTab: () => {}, siteNamed: () => true, userMessages: () => ['Sign me in as carol on login.localhost'] } as unknown as ToolContext
  return { ctx, fill, tab }
}
async function listFirst(ctx: ToolContext) {
  const facts = await listSavedLoginsTool.facts(ctx, { site: 'login.localhost:3000' })
  await listSavedLoginsTool.run(ctx, { site: 'login.localhost:3000' }, facts)
}
beforeEach(() => {
  resetVaultSessions()
  resolve.mockReset()
})

describe('fill_saved_login on the first page of a two-page sign-in', () => {
  it('accepts the username alone, binds facts to it (part identifier), and asks the host for the username only', async () => {
    expect(fillSavedLoginTool.inputSchema.safeParse({ itemId: LOGIN_ID, usernameRef: 'e1' }).success).toBe(true)
    expect(fillSavedLoginTool.inputSchema.safeParse({ itemId: LOGIN_ID, passwordRef: 'e2' }).success).toBe(true)
    expect(fillSavedLoginTool.inputSchema.safeParse({ itemId: LOGIN_ID }).success).toBe(false)
    const { ctx, fill } = makeCtx()
    await listFirst(ctx)
    resolve.mockResolvedValue(user)
    const facts: any = await fillSavedLoginTool.facts(ctx, { itemId: LOGIN_ID, usernameRef: 'e1' })
    expect(facts.target.backendNodeId).toBe(11)
    expect(facts.fields).toHaveLength(1)
    expect(facts.vault).toMatchObject({ itemId: LOGIN_ID, part: 'identifier', kind: 'login' })
    const result = await fillSavedLoginTool.run(ctx, { itemId: LOGIN_ID, usernameRef: 'e1' }, facts)
    expect(result).toMatchObject({ ok: true, data: { filled: true } })
    expect((result as any).data.text).toMatch(/passwordRef alone/)
    const req = fill.mock.calls[0]![0]
    expect(req.fields.map((f: any) => f.part)).toEqual(['username'])
    expect(req.display).toBe('Start signing in to login.localhost:3000 as car...@example.test')
    // the second page: the password alone
    resolve.mockResolvedValue(pass)
    const second: any = await fillSavedLoginTool.facts(ctx, { itemId: LOGIN_ID, passwordRef: 'e2' })
    expect(second.vault.part).toBeUndefined()
    await fillSavedLoginTool.run(ctx, { itemId: LOGIN_ID, passwordRef: 'e2' }, second)
    expect(fill.mock.calls[1]![0].fields.map((f: any) => f.part)).toEqual(['password'])
    expect(fill.mock.calls[1]![0].display).toBe('Sign in to login.localhost:3000 as car...@example.test')
  })
  it('still refuses a username ref that is a password or code field', async () => {
    const { ctx } = makeCtx()
    await listFirst(ctx)
    resolve.mockResolvedValue(pass)
    await expect(fillSavedLoginTool.facts(ctx, { itemId: LOGIN_ID, usernameRef: 'e2' })).rejects.toMatchObject({ code: 'invalid_args' })
  })
})

describe('fill_saved_totp', () => {
  const args = { itemId: LOGIN_ID, codeRefs: ['e3'] }
  it('builds facts for the login item (part totp, label says 2FA), no code anywhere, and asks the host to type into the code field', async () => {
    const { ctx, fill } = makeCtx()
    await listFirst(ctx)
    resolve.mockResolvedValue(code)
    const facts: any = await fillSavedTotpTool.facts(ctx, args)
    expect(facts).toMatchObject({ tool: 'fill_saved_totp', kind: 'vault_fill', effect: 'write', tabId: 't1', profileId: 'p1' })
    expect(facts.vault).toEqual({ itemId: LOGIN_ID, revision: 3, kind: 'login', label: '2FA code for car...@example.test on login.localhost:3000', part: 'totp' })
    expect(facts.fields.every((f: any) => f.text === '')).toBe(true)
    const result = await fillSavedTotpTool.run(ctx, args, facts)
    expect(result).toMatchObject({ ok: true, delivery: 'done', data: { filled: true } })
    expect(JSON.stringify(result)).not.toMatch(/\d{6}/)
    const req = fill.mock.calls[0]![0]
    expect(req).toMatchObject({ runId: 'r1', tabId: 't1', profileId: 'p1', itemId: LOGIN_ID, revision: 3 })
    expect(req.fields.map((f: any) => f.part)).toEqual(['totp'])
    expect(req.display).toBe('Type a 2FA code for car...@example.test on login.localhost:3000')
  })
  it('takes one ref per digit box, in order', async () => {
    const { ctx, fill } = makeCtx()
    await listFirst(ctx)
    resolve.mockImplementation(async (_c, _t, ref) => field({ ref, backendNodeId: Number(ref.slice(1)), inputType: 'tel' }))
    const boxes = ['e20', 'e21', 'e22', 'e23', 'e24', 'e25']
    const facts = await fillSavedTotpTool.facts(ctx, { itemId: LOGIN_ID, codeRefs: boxes })
    await fillSavedTotpTool.run(ctx, { itemId: LOGIN_ID, codeRefs: boxes }, facts)
    expect(fill.mock.calls[0]![0].fields.map((f: any) => [f.part, f.target.backendNodeId])).toEqual(boxes.map((r) => ['totp', Number(r.slice(1))]))
  })
  it('refuses a login with no saved 2FA key, a different website, a payment field and an embedded frame; the schema takes no code', async () => {
    const { ctx } = makeCtx()
    await listFirst(ctx)
    resolve.mockResolvedValue(code)
    await expect(fillSavedTotpTool.facts(ctx, { itemId: PLAIN_ID, codeRefs: ['e3'] })).rejects.toMatchObject({ code: 'invalid_args' })
    const other = makeCtx('http://evil.localhost:3000/')
    await listFirst(other.ctx)
    await expect(fillSavedTotpTool.facts(other.ctx, args)).rejects.toMatchObject({ code: 'blocked_by_policy' })
    resolve.mockResolvedValue({ ...code, isPaymentField: true })
    await expect(fillSavedTotpTool.facts(ctx, args)).rejects.toMatchObject({ code: 'invalid_args' })
    resolve.mockResolvedValue({ ...code, frameUrl: 'http://pay.localhost:3000/frame' })
    await expect(fillSavedTotpTool.facts(ctx, args)).rejects.toMatchObject({ code: 'blocked_by_policy' })
    expect(fillSavedTotpTool.inputSchema.safeParse({ ...args, code: '123456' }).success).toBe(false)
    expect(fillSavedTotpTool.inputSchema.safeParse({ ...args, secret: 'JBSWY3DPEHPK3PXP' }).success).toBe(false)
    expect(fillSavedTotpTool.inputSchema.safeParse({ itemId: LOGIN_ID, codeRefs: [] }).success).toBe(false)
  })
  it('refuses when the field moved after the approval', async () => {
    const { ctx, fill } = makeCtx()
    await listFirst(ctx)
    resolve.mockResolvedValue(code)
    const facts = await fillSavedTotpTool.facts(ctx, args)
    resolve.mockResolvedValue({ ...code, backendNodeId: 99 })
    expect(await fillSavedTotpTool.run(ctx, args, facts)).toMatchObject({ ok: false, code: 'target_changed' })
    expect(fill).not.toHaveBeenCalled()
  })
})

describe('fill_generated_password and save_generated_password', () => {
  it('types into new-password fields only; the facts carry a pseudo item and no password', async () => {
    const { ctx, fill } = makeCtx('http://login.localhost:3000/signup')
    resolve.mockResolvedValue(newPass)
    const facts: any = await fillGeneratedPasswordTool.facts(ctx, { passwordRefs: ['e4', 'e4'] })
    expect(facts.vault).toMatchObject({ itemId: 'new-password', part: 'generate', kind: 'login' })
    expect(facts.fields.every((f: any) => f.text === '')).toBe(true)
    const result = await fillGeneratedPasswordTool.run(ctx, { passwordRefs: ['e4', 'e4'] }, facts)
    expect(result).toMatchObject({ ok: true, data: { filled: true } })
    expect(fill.mock.calls[0]![0].fields.map((f: any) => f.part)).toEqual(['new_password', 'new_password'])
    expect(fill.mock.calls[0]![0].itemId).toBeUndefined()
    resolve.mockResolvedValue(pass)
    await expect(fillGeneratedPasswordTool.facts(ctx, { passwordRefs: ['e2'] })).rejects.toMatchObject({ code: 'invalid_args' }) // current-password
    resolve.mockResolvedValue(field({ inputType: 'text' }))
    await expect(fillGeneratedPasswordTool.facts(ctx, { passwordRefs: ['e1'] })).rejects.toMatchObject({ code: 'invalid_args' })
  })
  it('save: needs a username or an item to replace; labels are masked; the host gets op save_generated', async () => {
    const { ctx, fill } = makeCtx('http://login.localhost:3000/welcome')
    expect(saveGeneratedPasswordTool.inputSchema.safeParse({}).success).toBe(true) // the username comes from the sign-up form; the shell says when it cannot tell
    expect(saveGeneratedPasswordTool.inputSchema.safeParse({ password: 'x' }).success).toBe(false)
    const facts: any = await saveGeneratedPasswordTool.facts(ctx, { username: 'newuser@example.test' })
    expect(facts.vault).toMatchObject({ part: 'save' })
    expect(facts.vault.label).toBe('Save the new password for login.localhost:3000 as new...@example.test')
    const result = await saveGeneratedPasswordTool.run(ctx, { username: 'newuser@example.test' }, facts)
    expect(result).toMatchObject({ ok: true, data: { saved: true, itemId: 'f'.repeat(32) } })
    expect(fill.mock.calls[0]![0]).toMatchObject({ op: 'check_generated' }) // facts first ask the shell whether the sign-up went through (no card, no Hello)
    expect(fill.mock.calls.find((c: any) => c[0].op === 'save_generated')![0]).toMatchObject({ op: 'save_generated', username: 'newuser@example.test', fields: [] })
    // a change must name a login the model was shown, for this site
    await expect(saveGeneratedPasswordTool.facts(ctx, { replaceItemId: LOGIN_ID })).rejects.toMatchObject({ code: 'invalid_args' })
    await listFirst(ctx)
    const change: any = await saveGeneratedPasswordTool.facts(ctx, { replaceItemId: LOGIN_ID })
    expect(change.vault.label).toBe('This will REPLACE your saved password for car...@example.test on login.localhost:3000')
  })
})

describe('what the model and the audit log read', () => {
  it('listing text flags saved 2FA, tells look-alike accounts apart and names card nicknames; none of it is secret', () => {
    expect(describeMeta(items[0]!)).toContain('[2FA code saved: use fill_saved_totp]')
    const twin: VaultItemMeta = { itemId: 'd'.repeat(32), revision: 1, kind: 'login', origin: 'http://login.localhost:3000', usernameMasked: 'joh...@example.test', number: 2, addedOn: '2026-03-03' }
    expect(describeMeta(twin)).toContain('(account 2 for this site, added 2026-03-03)')
    const card: VaultItemMeta = { itemId: 'b'.repeat(32), revision: 1, kind: 'card', last4: '4242', brand: 'Visa', nickname: 'Work Visa' }
    expect(describeMeta(card)).toContain('Visa ending 4242 "Work Visa"')
    expect(labelFor(card)).toBe('Visa ending 4242 (Work Visa)')
  })
  it('a card nickname never carries a card number or control characters', async () => {
    const { cleanNickname } = await import('../../src/vault/mask')
    expect(cleanNickname('Work Visa')).toBe('Work Visa')
    expect(cleanNickname('4242 4242 4242 4242')).toBe('')
    expect(cleanNickname('Visa 4242424242424242 work')).toBe('Visa  work')
    expect(cleanNickname('ok\u0000‮')).toBe('ok')
  })
  it('the step summary (the audit line of every vault use) names what was done and the masked login, never a code', () => {
    const base = { tool: 'fill_saved_totp', kind: 'vault_fill' as const, effect: 'write' as const }
    expect(stepSummary({ ...base, vault: { itemId: LOGIN_ID, revision: 3, kind: 'login', label: '2FA code for car...@example.test on login.localhost:3000', part: 'totp' } })).toBe('Acira typed your one-time code for car...@example.test on login.localhost:3000; the code is never shown')
    expect(stepSummary({ ...base, vault: { itemId: LOGIN_ID, revision: 3, kind: 'login', label: 'car...@example.test on login.localhost:3000', part: 'identifier' } })).toMatch(/^Filled only the username/)
    expect(stepSummary({ ...base, vault: { itemId: 'new-password', revision: 0, kind: 'login', label: 'x', part: 'generate' } })).toBe('Typed a newly generated password; it is never shown')
    expect(stepSummary({ ...base, vault: { itemId: LOGIN_ID, revision: 3, kind: 'login', label: 'car...@example.test on login.localhost:3000' } })).toBe('Acira filled your saved login (car...@example.test) on login.localhost:3000; the password is never shown')
  })
})
