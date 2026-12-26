// SPDX-License-Identifier: AGPL-3.0-only
// RS-1 (b14full): "On https://quotes.toscrape.com/ who is the author of the first quote on the page?" was asked while the person looked at
// another site; "on the page" made the runtime prefetch THAT tab and the model answered "not available" from it. The page a message names
// wins over the tab the person happens to be on; an attached chip is still always read.
import { afterEach, describe, expect, it } from 'vitest'
import { namesOtherSite, resolvePrefetch } from '../../src/agent'
import { fakeAgentFactory, type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

describe('namesOtherSite', () => {
  it('true only when the message names a web address and none of them is the tab\'s site', () => {
    const tab = 'http://docs-fx.test:50264/news'
    expect(namesOtherSite('On https://quotes.toscrape.com/ who is the author of the first quote on the page?', tab)).toBe(true)
    expect(namesOtherSite('Summarize www.example.org for me, the page about pricing', tab)).toBe(true)
    expect(namesOtherSite('Who wrote the first quote on the page?', tab)).toBe(false) // no address: the current tab
    expect(namesOtherSite('Summarize this page and save it to notes.md', tab)).toBe(false) // a bare word is never a site
    expect(namesOtherSite('What does http://docs-fx.test:50264/install say on the page?', tab)).toBe(false) // the tab's own site
    expect(namesOtherSite('Compare this page with https://quotes.toscrape.com/', tab)).toBe(true)
    expect(namesOtherSite('Compare this page with https://docs-fx.test/other and https://quotes.toscrape.com/', tab)).toBe(false)
  })

  it('www. and subdomains are the same site; an unreadable tab URL never skips', () => {
    expect(namesOtherSite('On https://www.example.com/ what is on the page?', 'https://example.com/a')).toBe(false)
    expect(namesOtherSite('On https://example.com/ what is on the page?', 'https://docs.example.com/a')).toBe(false)
    expect(namesOtherSite('On https://shop.example.com/ what is on the page?', 'https://example.com/')).toBe(false)
    expect(namesOtherSite('On https://example.com/ what is on the page?', 'not a url')).toBe(false)
  })
})

async function firstRun(text: string, chip = false) {
  const agent = fakeAgentFactory(async () => {})
  const h = makeHarness({ agent })
  hs.push(h)
  const tab = h.host.addTab('https://docs.test/news', { active: true, title: 'Docs news' })
  const { runId } = await h.rt.send({ chatId: 'chat-1', text, ...(chip ? { attachments: [{ tabId: tab.tabId }] } : {}) })
  await h.waitFor(() => agent.created.length > 0)
  const items = await resolvePrefetch(agent.created[0].prefetch)
  return { items, reads: h.steps(runId).filter((s) => s.tool === 'read' || s.tool === 'snapshot') }
}

describe('runtime prefetch of the current tab', () => {
  it('a page question that names another site does not read the current tab (its title is still offered)', async () => {
    const { items, reads } = await firstRun('On https://quotes.toscrape.com/ who is the author of the first quote on the page?')
    expect(reads).toHaveLength(0)
    expect(items.some((p) => p.read !== undefined || p.outline !== undefined)).toBe(false)
  })

  it('the same question without an address still reads the current tab', async () => {
    const { items, reads } = await firstRun('Who is the author of the first quote on the page?')
    expect(reads.length).toBeGreaterThan(0)
    expect(items.some((p) => p.read !== undefined || p.outline !== undefined)).toBe(true)
  })

  it('a tab the person attached as a chip is read even when the message names another site', async () => {
    const { items } = await firstRun('Compare the page with https://quotes.toscrape.com/', true)
    expect(items.some((p) => p.read !== undefined || p.outline !== undefined)).toBe(true)
  })
})
