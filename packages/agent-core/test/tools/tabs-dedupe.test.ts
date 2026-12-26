// SPDX-License-Identifier: AGPL-3.0-only
// DEMO-C2 (real demo run dm-main: pages opened again after they were closed; helpers opened the lead's pages a second time): `tabs open` for an address one of THIS worker's own tabs already holds
// returns that tab (id, title, the same content text an open returns) instead of a duplicate. Only tabs the worker may use count (ToolContext.canUseTab is the lease rule): a helper never sees the lead's tabs.
import { describe, expect, it } from 'vitest'
import type { TabInfo, ToolContext } from '../../src/contracts'
import { sameAddress, tabsTool } from '../../src/tools/tabs'

function rig(tabs: TabInfo[], usable: (tabId: string) => boolean = () => true) {
  const opened: string[] = []
  const claims: Array<[string, string]> = []
  const host = {
    listTabs: async () => tabs,
    listProfiles: async () => [{ profileId: 'p', name: 'Me' }],
    activeProfileId: async () => 'p',
    openTab: async (o: { url: string }) => {
      const t: TabInfo = { tabId: `new-${opened.length + 1}`, profileId: 'p', url: o.url, title: 'New', visible: false }
      opened.push(o.url)
      tabs.push(t)
      return t
    },
    getTab: async (id: string) => tabs.find((t) => t.tabId === id),
    onTabClosed: () => () => undefined,
  }
  const ctx = {
    host,
    runId: 'r1',
    workerId: 'root',
    signal: new AbortController().signal,
    canUseTab: usable,
    claimTab: (id: string, mode: string) => void claims.push([id, mode]),
    userMessages: () => ['open https://endoflife.date/rhel and https://endoflife.date/esxi and https://endoflife.date/rhel?x=1 and https://endoflife.date/rhel#eol'], // typed by the person: the tab opens on the address itself
    siteNamed: () => false,
  } as unknown as ToolContext
  const open = async (url: string) => { const x = (await tabsTool.run(ctx, { action: 'open', url }, { tool: 'tabs', kind: 'tab_open', effect: 'write' } as never)) as any; return x as { ok: boolean; data?: Record<string, unknown> & { text: string; tab: string } } }
  return { open, opened, claims, tabs }
}
const own = (tabId: string, url: string, mode: 'owned' | 'borrowed' = 'owned'): TabInfo => ({ tabId, profileId: 'p', url, title: 'Held page', visible: false, claim: { runId: 'r1', workerId: 'root', mode } })

describe('DEMO-C2: tabs open of an address this task already has open', () => {
  it('returns the existing tab: its id, its title and the open summary text, no second tab', async () => {
    const r = rig([own('t1', 'https://endoflife.date/rhel')])
    const res = await r.open('https://endoflife.date/rhel')
    expect(res.ok).toBe(true)
    expect(res.data?.tab).toBe('t1')
    expect(res.data?.reused).toBe(true)
    expect(res.data?.text).toMatch(/^Tab t1: "Held page" https:\/\/endoflife\.date\/rhel \(this address was already open in this tab; no new tab was opened\)/)
    expect(r.opened).toEqual([])
    expect(r.tabs.length).toBe(1)
    expect(r.claims).toEqual([['t1', 'owned']]) // it becomes the current tab again, under the existing claim
  })

  it('an equal address (trailing slash, upper-case host, no fragment asked) is the same page; another path or query is not', async () => {
    const r = rig([own('t1', 'https://endoflife.date/rhel/')])
    expect((await r.open('https://EndOfLife.date/rhel')).data?.tab).toBe('t1')
    expect((await r.open('https://endoflife.date/rhel#eol')).data?.reused).toBeUndefined() // the page asks for a fragment the tab is not on
    expect((await r.open('https://endoflife.date/rhel?x=1')).data?.reused).toBeUndefined()
    expect((await r.open('https://endoflife.date/esxi')).data?.reused).toBeUndefined()
    expect(r.opened.length).toBe(3)
  })

  it('a helper: the lead\'s tab is not usable for it (the lease rule), so today\'s behaviour stays: its own new tab', async () => {
    const lead = own('lead-1', 'https://endoflife.date/rhel')
    const r = rig([lead], (id) => id !== 'lead-1')
    const res = await r.open('https://endoflife.date/rhel')
    expect(res.ok).toBe(true)
    expect(res.data?.reused).toBeUndefined()
    expect(res.data?.tab).toBe('new-1')
    expect(r.claims).toEqual([['new-1', 'owned']])
  })

  it('the person\'s own (borrowed) tab is never returned for an open: a new page opens as before', async () => {
    const r = rig([own('mine', 'https://endoflife.date/rhel', 'borrowed')])
    const res = await r.open('https://endoflife.date/rhel')
    expect(res.data?.tab).toBe('new-1')
    expect(r.opened.length).toBe(1)
  })
})

describe('sameAddress', () => {
  it('compares origin, path, query; the fragment only when asked', () => {
    expect(sameAddress('https://a.test/x', 'https://a.test/x/')).toBe(true)
    expect(sameAddress('https://a.test/x#top', 'https://a.test/x')).toBe(true)
    expect(sameAddress('https://a.test/x', 'https://a.test/x#top')).toBe(false)
    expect(sameAddress('https://a.test/x', 'http://a.test/x')).toBe(false)
    expect(sameAddress('https://a.test/x', 'https://b.test/x')).toBe(false)
    expect(sameAddress('not a url', 'https://a.test/')).toBe(false)
    expect(sameAddress('https://a.test/', 'https://a.test')).toBe(true)
  })
})
