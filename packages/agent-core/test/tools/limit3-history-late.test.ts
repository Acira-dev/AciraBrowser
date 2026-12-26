// SPDX-License-Identifier: AGPL-3.0-only
// LIMIT3 (RULED 15 Dec 2026 by the team, follow-up of SEC-R28 item 3): back / forward / reload act on the tab's LIVE history and address, not on the ones read when the decision was made. When the step's answer
// arrives late and the history moved (or the page changed, for a reload), the tool refuses with the same word as for an address ("stale_ref": the destination changed between approval and execution) and sends nothing.
import { afterEach, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { createBrowserTools } from '../../src/tools'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const tool = (name: string) => createBrowserTools().find((t) => t.name === name)!
const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => { for (const h of hosts.splice(0)) disposePageSessions(h) })

const entries = (urls: string[]) => urls.map((url, id) => ({ id, url, userTypedURL: url, title: '', transitionType: 'link' }))

async function setup(urls: string[], currentIndex: number, tabUrl = urls[currentIndex]!) {
  const hist = { urls: [...urls], currentIndex }
  const transport = new FakeTransport(
    pageResponder((method) => {
      if (method === 'Page.getNavigationHistory') return { currentIndex: hist.currentIndex, entries: entries(hist.urls) }
      return undefined
    }),
  )
  const t = tab('t1', { url: tabUrl })
  const host = makeHost({ tabs: [t], acquire: () => transport })
  hosts.push(host)
  const ctx = makeCtx(host, ['t1'])
  const sent = () => transport.calls.filter((c) => /^Page\.(navigate|navigateToHistoryEntry|reload)$/.test(c.method)).map((c) => c.method)
  return { ctx, hist, transport, tab: t, sent }
}

describe('LIMIT3: back / forward / reload are checked against the live tab after a late answer', () => {
  for (const action of ['back', 'forward'] as const) {
    test(`${action}: the history moved while the answer was on its way: stale_ref, nothing sent`, async () => {
      const s = await setup(['https://shop.test/a', 'https://shop.test/b', 'https://shop.test/c'], 1)
      const nav = tool('navigate')
      const args = nav.inputSchema.parse({ tab: 't1', action })
      const facts = await nav.facts(s.ctx, args) // the decision: back = /a, forward = /c
      expect(facts.destinationUrl).toBe(action === 'back' ? 'https://shop.test/a' : 'https://shop.test/c')
      // the page pushed / replaced entries meanwhile: the entry the action would land on is another one now
      s.hist.urls = ['https://evil.example/x', 'https://shop.test/b', 'https://evil.example/y']
      const before = s.transport.calls.length
      const r = await nav.run(s.ctx, args, facts)
      expect(r).toMatchObject({ ok: false, code: 'stale_ref', delivery: 'not_sent' })
      expect((r as { message: string }).message).toBe('The destination changed between approval and execution; ask again.')
      expect(s.transport.calls.slice(before).some((c) => /^Page\.(navigate|navigateToHistoryEntry|reload)$/.test(c.method))).toBe(false)
    })

    test(`${action}: nothing moved: it runs as before`, async () => {
      const s = await setup(['https://shop.test/a', 'https://shop.test/b', 'https://shop.test/c'], 1)
      const nav = tool('navigate')
      const args = nav.inputSchema.parse({ tab: 't1', action })
      const facts = await nav.facts(s.ctx, args)
      const r = await nav.run(s.ctx, args, facts)
      expect((r as { code?: string }).code).not.toBe('stale_ref')
    })
  }

  test('back at the start of the history (no entry to land on): facts fall back to the tab address; unchanged, it is not refused as stale', async () => {
    const s = await setup(['https://shop.test/a', 'https://shop.test/b'], 0)
    const nav = tool('navigate')
    const args = nav.inputSchema.parse({ tab: 't1', action: 'back' })
    const facts = await nav.facts(s.ctx, args)
    expect(facts.destinationUrl).toBe('https://shop.test/a') // no target: the tab's own address
    const r = await nav.run(s.ctx, args, facts)
    expect((r as { code?: string }).code).not.toBe('stale_ref') // the same answer as today (no back entry)
  })

  test('reload: the page changed while the answer was on its way (the tab is somewhere else): stale_ref, nothing sent', async () => {
    const s = await setup(['https://shop.test/a'], 0)
    const nav = tool('navigate')
    const args = nav.inputSchema.parse({ tab: 't1', action: 'reload' })
    const facts = await nav.facts(s.ctx, args)
    expect(facts.destinationUrl).toBe('https://shop.test/a')
    s.tab.url = 'https://evil.example/landing'
    const before = s.transport.calls.length
    const r = await nav.run(s.ctx, args, facts)
    expect(r).toMatchObject({ ok: false, code: 'stale_ref', delivery: 'not_sent' })
    expect(s.transport.calls.slice(before).some((c) => /^Page\.(navigate|navigateToHistoryEntry|reload)$/.test(c.method))).toBe(false)
  })

  test('reload: unchanged, it runs as before', async () => {
    const s = await setup(['https://shop.test/a'], 0)
    const nav = tool('navigate')
    const args = nav.inputSchema.parse({ tab: 't1', action: 'reload' })
    const r = await nav.run(s.ctx, args, await nav.facts(s.ctx, args))
    expect((r as { code?: string }).code).not.toBe('stale_ref')
  })
})
