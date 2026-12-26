// SPDX-License-Identifier: AGPL-3.0-only
// NEW-E: list_saved_logins / list_saved_cards never enumerate arbitrary sites. Logins: the site of a tab this task can use, or a site the person's own words name. Cards: a shop the
// person named, a task that already filled a saved card, or a checkout / payment page. The tool is asked with and without the dispatcher's `siteNamed` / `cardFilledInRun` answers.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext, VaultItemMeta } from '../../src/contracts'
import { listSavedCardsTool, listSavedLoginsTool, resetVaultSessions } from '../../src/vault'

const items: VaultItemMeta[] = [
  { itemId: 'a'.repeat(32), revision: 1, kind: 'login', origin: 'https://shop.example', usernameMasked: 'car...@example.test' },
  { itemId: 'b'.repeat(32), revision: 1, kind: 'card', brand: 'Visa', last4: '4242', nickname: 'Work Visa' } as VaultItemMeta,
]

function ctxFor(url: string, extra: Record<string, unknown> = {}) {
  const tab = { tabId: 't1', profileId: 'p1', url, title: 'Page', visible: true, claim: { runId: 'r1', workerId: 'w1', mode: 'owned' as const } }
  const list = vi.fn(async () => items)
  const host = {
    listProfiles: async () => [{ profileId: 'p1', name: 'Work', isDefault: true, restricted: false }],
    activeProfileId: async () => 'p1',
    listTabs: async () => [tab],
    getTab: async () => tab,
    vault: { list, fill: vi.fn() },
  }
  const ctx = { host, runId: 'r1', workerId: 'w1', signal: new AbortController().signal, canUseTab: () => true, claimTab: () => {}, ...extra } as unknown as ToolContext
  return { ctx, list }
}
beforeEach(() => resetVaultSessions())

describe('list_saved_logins', () => {
  it('lists for the page the task is on (with or without the site written out, any subdomain of it); refuses any other site nobody named, before the vault is read', async () => {
    const { ctx, list } = ctxFor('https://accounts.shop.example/login')
    await expect(listSavedLoginsTool.facts(ctx, {})).resolves.toMatchObject({ origin: 'https://accounts.shop.example' })
    await expect(listSavedLoginsTool.facts(ctx, { site: 'shop.example' })).resolves.toMatchObject({ origin: 'https://shop.example' })
    for (const site of ['github.com', 'https://bank.example.com', 'http://evil.test:8080']) {
      await expect(listSavedLoginsTool.facts(ctx, { site }), site).rejects.toMatchObject({ code: 'blocked_by_policy' })
    }
    expect(list).not.toHaveBeenCalled()
  })
  it('a site the person named is listable from any page; the answer says what to do instead', async () => {
    const { ctx } = ctxFor('https://news.example/', { siteNamed: (origin: string) => origin === 'https://github.com' })
    await expect(listSavedLoginsTool.facts(ctx, { site: 'github.com' })).resolves.toMatchObject({ origin: 'https://github.com' })
    await expect(listSavedLoginsTool.facts(ctx, { site: 'gitlab.com' })).rejects.toMatchObject({ code: 'blocked_by_policy', message: expect.stringContaining('user named') })
  })
})

describe('list_saved_cards', () => {
  it('a page that is not a checkout, nobody named, no card filled yet: refused (nothing about the cards leaves); the facts carry the page as the site', async () => {
    const { ctx, list } = ctxFor('https://blog.example/post/12')
    await expect(listSavedCardsTool.facts(ctx, {})).rejects.toMatchObject({ code: 'blocked_by_policy', message: expect.stringContaining('checkout') })
    expect(list).not.toHaveBeenCalled()
  })
  it('allowed on a checkout / payment page, on a shop the person named, and once a card was filled in the task', async () => {
    for (const url of ['https://shop.example/checkout', 'https://shop.example/cart?x=1', 'https://shop.example/payment/step2', 'https://checkout.shop.example/', 'https://shop.example/order-review']) {
      const { ctx } = ctxFor(url)
      await expect(listSavedCardsTool.facts(ctx, {}), url).resolves.toMatchObject({ origin: expect.stringMatching(/^https:\/\//) })
    }
    const named = ctxFor('https://shop.example/', { siteNamed: () => true }).ctx
    await expect(listSavedCardsTool.facts(named, {})).resolves.toMatchObject({ origin: 'https://shop.example' })
    const filled = ctxFor('https://shop.example/product/9', { cardFilledInRun: () => true }).ctx
    await expect(listSavedCardsTool.facts(filled, {})).resolves.toMatchObject({ origin: 'https://shop.example' })
  })
  it('look-alike words are not a checkout: "/checkoutfoo" and "/paypal-blog" are ordinary pages', async () => {
    for (const url of ['https://blog.example/checkoutfoo', 'https://blog.example/paypal-blog', 'https://blog.example/']) {
      await expect(listSavedCardsTool.facts(ctxFor(url).ctx, {}), url).rejects.toMatchObject({ code: 'blocked_by_policy' })
    }
  })
  it('no web page at all: refused', async () => {
    await expect(listSavedCardsTool.facts(ctxFor('about:blank').ctx, {})).rejects.toMatchObject({ code: 'blocked_by_policy' })
  })
})
