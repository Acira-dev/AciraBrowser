// SPDX-License-Identifier: AGPL-3.0-only
// R101 P3b: the vault fill tools carry the fact `pageNotHttps` (from the engine's own state of the page, via cdp/page-security) so the policy can floor a card or saved-login fill on an unencrypted page.
// The fact is additive: a page that cannot answer, or a secure page, adds nothing.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TargetFacts, VaultItemMeta } from '../../src/contracts'

vi.mock('../../src/tools/facts', () => ({ resolveTargetFacts: vi.fn(), targetFor: vi.fn() }))
vi.mock('../../src/cdp/page-security', () => ({ pageNotHttps: vi.fn() }))
vi.mock('../../src/tools/common', async (original) => ({ ...(await original<any>()), requirePage: vi.fn(async (_ctx: unknown, tabId: string) => ({ tab: { tabId }, page: {} })) })) // the page session itself is not under test: pageNotHttps is

import { pageNotHttps } from '../../src/cdp/page-security'
import { resolveTargetFacts } from '../../src/tools/facts'
import { fillGeneratedPasswordTool, fillSavedLoginTool, listSavedLoginsTool, resetVaultSessions } from '../../src/vault'

const asked = vi.mocked(pageNotHttps)
const resolve = vi.mocked(resolveTargetFacts)
const LOGIN: VaultItemMeta = { itemId: 'a'.repeat(32), revision: 1, kind: 'login', origin: 'http://shop.example', usernameMasked: 'car...@example.test', hasTotp: false }
const field = (over: Partial<TargetFacts>): TargetFacts => ({ ref: 'e1', role: 'textbox', name: '', tagName: 'input', inputType: 'password', backendNodeId: 1, isCredentialField: true, isPaymentField: false, documentUrl: 'http://shop.example/', ...over }) as TargetFacts

function makeCtx() {
  const tab = { tabId: 't1', profileId: 'p1', url: 'http://shop.example/', title: 'Shop', visible: true, claim: { runId: 'r1', workerId: 'w1', mode: 'owned' as const } }
  const host = {
    listProfiles: async () => [{ profileId: 'p1', name: 'Work', isDefault: true, restricted: false }],
    activeProfileId: async () => 'p1',
    listTabs: async () => [tab],
    getTab: async () => tab,
    acquireCdp: async () => ({ send: async () => ({}) }),
    vault: { list: vi.fn(async () => [LOGIN]), fill: vi.fn() },
  }
  return { host, runId: 'r1', workerId: 'w1', signal: new AbortController().signal, canUseTab: () => true, claimTab: () => {}, siteNamed: () => true, userMessages: () => ['Sign me in at shop.example'] } as any
}

beforeEach(() => {
  resetVaultSessions()
  asked.mockReset()
  resolve.mockReset()
  resolve.mockResolvedValue(field({}))
})

describe('vault fill tools: the page was loaded over plain http', () => {
  it('a saved-login fill on such a page carries pageNotHttps; a secure page or an engine that cannot say adds nothing', async () => {
    const ctx = makeCtx()
    const listed = await listSavedLoginsTool.facts(ctx, { site: 'shop.example' })
    await listSavedLoginsTool.run(ctx, { site: 'shop.example' }, listed)
    asked.mockResolvedValue(true)
    expect(await fillSavedLoginTool.facts(ctx, { itemId: LOGIN.itemId, passwordRef: 'e1' } as any)).toMatchObject({ pageNotHttps: true, tool: 'fill_saved_login' })
    asked.mockResolvedValue(false)
    expect(await fillSavedLoginTool.facts(ctx, { itemId: LOGIN.itemId, passwordRef: 'e1' } as any)).not.toHaveProperty('pageNotHttps')
    asked.mockResolvedValue(undefined)
    expect(await fillSavedLoginTool.facts(ctx, { itemId: LOGIN.itemId, passwordRef: 'e1' } as any)).not.toHaveProperty('pageNotHttps')
    asked.mockRejectedValue(new Error('no session'))
    expect(await fillSavedLoginTool.facts(ctx, { itemId: LOGIN.itemId, passwordRef: 'e1' } as any)).not.toHaveProperty('pageNotHttps')
  })

  it('a generated-password fill carries it too', async () => {
    const ctx = makeCtx()
    asked.mockResolvedValue(true)
    resolve.mockResolvedValue(field({ autocomplete: 'new-password' }))
    expect(await fillGeneratedPasswordTool.facts(ctx, { passwordRefs: ['e1'] } as any)).toMatchObject({ pageNotHttps: true })
  })
})
