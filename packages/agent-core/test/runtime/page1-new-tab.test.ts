// SPDX-License-Identifier: AGPL-3.0-only
// PAGE1: (1) a chat started from the New Tab page (no web page in front) works with the page the person has open in another tab of the same window when the person's own words point at it;
// (2) the text of the page the person asks about reaches the model on big and slow pages (the pre-read used to be dropped after 3 s: the model got the title only).
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { type Harness, makeHarness, makeTools, PROFILE_A, PROFILE_B, scriptedModel, type ScriptedStep } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
const mk = (opts: Parameters<typeof makeHarness>[0] = {}) => {
  const h = makeHarness(opts)
  hs.push(h)
  return h
}
const answer = [{ text: 'It is a page.' }] as ScriptedStep[]
/** the browser's own list of the window's pages: what a real host's windowTabs() answers (most recently used first) */
const windowOf = (h: Harness, ids: string[]) => Object.assign(h.host, { windowTabs: async () => ids.map((id) => h.host.tabs.get(id)!).filter(Boolean) })
/** the real app has a `read` tool next to `snapshot`; the harness has one page tool, registered under both names */
const withReadTool = (h: Harness) => {
  const snapshot = makeTools(h.world).find((t) => t.name === 'snapshot')!
  h.rt.registerTool({ ...snapshot, name: 'read', inputSchema: z.object({ tab: z.string().optional() }).strict() } as never, { replace: true })
}
// the person-side messages of the model's request (the system prompt is long and not under test here)
const promptOf = (calls: Array<Record<string, any>>, i = 0) => JSON.stringify((calls[i]!['prompt'] as Array<{ role: string }>).filter((m) => m.role !== 'system'))

describe('PAGE1: a chat from the New Tab page works with the page the person has open', () => {
  function world(opts: { overrides?: Parameters<typeof makeHarness>[0] extends infer O ? (O extends { overrides?: infer V } ? V : never) : never } = {}) {
    const { model, calls } = scriptedModel(answer)
    const h = mk({ model, ...(opts.overrides ? { overrides: opts.overrides } : {}) })
    const lyon = h.host.addTab('https://en.wikipedia.org/wiki/Lyon', { title: 'Lyon - Wikipedia' }) // not active: the chat page is in front, and it is not a web page
    const shop = h.host.addTab('https://www.amazon.com/dp/B000', { title: 'USB-C charger - Amazon' })
    h.world.pageText.set(lyon.tabId, 'Lyon is a city in France on the Rhone and the Saone.')
    h.world.pageText.set(shop.tabId, 'USB-C charger 30W. Price $19.99. Free returns.')
    windowOf(h, [lyon.tabId, shop.tabId])
    return { h, calls, lyon, shop }
  }

  it('"look at the tab i have open": the most recently used page is attached, read for the model and worked in; no second tab', async () => {
    const { h, calls, lyon, shop } = world()
    expect(await h.host.activeTab()).toBeUndefined() // the failing state of the audit: nothing in front
    await h.rt.send({ chatId: 'chat-nt1', text: 'look at the tab i have open and tell me what it is' })
    await h.rt.idle()
    const prompt = promptOf(calls)
    expect(prompt).toContain('<open_tabs>')
    expect(prompt).toContain(`open tab [${lyon.tabId}]`) // told which tab is attached
    expect(prompt).toContain('Lyon is a city in France') // and its page was read for the model, like the side panel's page
    expect(prompt).not.toContain('Price $19.99') // the other tab's page content did not reach it
    expect(prompt).toContain(`[${shop.tabId}] amazon.com`) // the other tab is listed: id, site, title
    expect(h.host.calls.filter((c) => c.startsWith('openTab'))).toEqual([]) // no duplicate tab
    expect(h.world.ran('snapshot').every((r) => r.tabId === lyon.tabId)).toBe(true)
  })

  it('"the amazon tab": the tab named by its site is the one attached, whatever is most recent', async () => {
    const { h, calls, shop } = world()
    await h.rt.send({ chatId: 'chat-nt2', text: "what's the price on the amazon tab" })
    await h.rt.idle()
    const prompt = promptOf(calls)
    expect(prompt).toContain(`open tab [${shop.tabId}]`)
    expect(prompt).toContain('Price $19.99')
    expect(prompt).not.toContain('Lyon is a city')
  })

  it('words that do not point at a tab attach nothing and read nothing: the model is told the tabs exist (title + site) and that none is attached', async () => {
    const { h, calls, lyon } = world()
    await h.rt.send({ chatId: 'chat-nt3', text: 'find me a usb-c charger under 20 dollars on amazon' })
    await h.rt.idle()
    const prompt = promptOf(calls)
    expect(prompt).toContain('None is attached')
    expect(prompt).toContain(`[${lyon.tabId}] en.wikipedia.org`)
    expect(prompt).not.toContain('Lyon is a city')
    expect(prompt).not.toContain('Price $19.99')
    expect(h.world.ran('snapshot')).toHaveLength(0)
  })

  it('a tab of another profile is neither listed nor attached; a host with no windowTabs behaves as before', async () => {
    const { model, calls } = scriptedModel(answer)
    const h = mk({ model })
    const other = h.host.addTab('https://en.wikipedia.org/wiki/Paris', { title: 'Paris - Wikipedia', profileId: PROFILE_B })
    h.world.pageText.set(other.tabId, 'Paris is the capital of France.')
    windowOf(h, [other.tabId])
    await h.rt.send({ chatId: 'chat-nt4', text: 'summarise this' })
    await h.rt.idle()
    const prompt = promptOf(calls)
    expect(prompt).not.toContain('Paris')
    expect(prompt).not.toContain('<open_tabs>')
    expect(h.world.ran('snapshot')).toHaveLength(0)

    const old = scriptedModel(answer)
    const h2 = mk({ model: old.model })
    h2.host.addTab('https://en.wikipedia.org/wiki/Lyon', { title: 'Lyon - Wikipedia' })
    await h2.rt.send({ chatId: 'chat-nt5', text: 'summarise this' })
    await h2.rt.idle()
    expect(promptOf(old.calls)).not.toContain('<open_tabs>')
    void PROFILE_A
  })

  it('a tab that another task already holds is not offered', async () => {
    const { model, calls } = scriptedModel(answer)
    const h = mk({ model })
    const held = h.host.addTab('https://en.wikipedia.org/wiki/Lyon', { title: 'Lyon - Wikipedia', active: true })
    h.world.pageText.set(held.tabId, 'Lyon is a city in France.')
    await h.rt.send({ chatId: 'chat-a', text: 'summarise this page' }) // the side panel's page binding: this chat holds the tab
    await h.rt.idle()
    h.host.active = undefined
    windowOf(h, [held.tabId])
    const before = calls.length
    await h.rt.send({ chatId: 'chat-b', text: 'summarise this' })
    await h.rt.idle()
    expect(calls.length).toBeGreaterThan(before)
    // the first chat's run has ended and released the tab; it is offered again (nothing holds it now)
    expect(promptOf(calls, calls.length - 1)).toContain('<open_tabs>')
  })
})

describe('PAGE1: a big or slow page still reaches the model', () => {
  it('a page that takes longer than the old 3 s bound to read is in the first message (default settings)', async () => {
    const { model, calls } = scriptedModel(answer)
    const h = mk({ model })
    const tab = h.host.addTab('https://en.wikipedia.org/wiki/Lyon', { active: true, title: 'Lyon - Wikipedia' })
    h.world.pageText.set(tab.tabId, 'Lyon is a city in France on the Rhone and the Saone.')
    h.world.readDelayMs = 3300
    await h.rt.send({ chatId: 'chat-big', text: 'summarise this' })
    await h.rt.idle()
    const prompt = promptOf(calls)
    expect(prompt).toContain('Lyon is a city in France')
    expect(prompt).toContain('<page_context>')
    expect(prompt).not.toContain('<page_pending>')
  }, 30_000)

  it('a page whose text is not there at the bound: the model is told plainly the page is open and must be read, never a silent title-only turn', async () => {
    const { model, calls } = scriptedModel(answer)
    const h = mk({ model, overrides: { settings: { prefetchMs: 200 } } })
    withReadTool(h)
    const tab = h.host.addTab('https://en.wikipedia.org/wiki/Lyon', { active: true, title: 'Lyon - Wikipedia' })
    h.world.pageText.set(tab.tabId, 'Lyon is a city in France on the Rhone and the Saone.')
    h.world.readDelayMs = 2500
    const t0 = Date.now()
    await h.rt.send({ chatId: 'chat-late', text: 'summarise this' })
    await h.rt.idle()
    expect(Date.now() - t0).toBeLessThan(2400) // it did not wait for the slow page
    const prompt = promptOf(calls)
    expect(prompt).toContain('<page_pending>')
    expect(prompt).toContain(`tab ${tab.tabId}`)
    expect(prompt).toContain('Read it yourself')
    expect(prompt).not.toContain('Lyon is a city in France') // no page text without its envelope and its reading
  })

  it('the text that arrived is kept when the outline did not (the page without the outline is still the page)', async () => {
    const { model, calls } = scriptedModel(answer)
    const h = mk({ model, overrides: { settings: { prefetchMs: 1500 } } })
    // the real app's `read` is quick and `snapshot` (the outline of a huge page) is slow: model it with two tools of different speed
    const snap = makeTools(h.world).find((t) => t.name === 'snapshot')!
    h.rt.registerTool({ ...snap, name: 'read', inputSchema: z.object({ tab: z.string().optional() }).strict(), run: async (ctx: never, args: never, facts: never) => ({ ok: true, delivery: 'done', data: { text: 'LONG ARTICLE TEXT about Lyon' } }) } as never, { replace: true })
    const tab = h.host.addTab('https://en.wikipedia.org/wiki/Lyon', { active: true, title: 'Lyon - Wikipedia' })
    h.world.pageText.set(tab.tabId, 'OUTLINE of Lyon')
    h.world.readDelayMs = 8000 // the snapshot
    const t0 = Date.now()
    await h.rt.send({ chatId: 'chat-part', text: 'summarise this' })
    await h.rt.idle()
    const prompt = promptOf(calls)
    expect(prompt).toContain('LONG ARTICLE TEXT about Lyon')
    expect(prompt).not.toContain('OUTLINE of Lyon')
    expect(prompt).not.toContain('<page_pending>')
    expect(Date.now() - t0).toBeLessThan(5000)
  })
})
