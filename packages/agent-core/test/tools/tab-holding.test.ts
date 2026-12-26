// SPDX-License-Identifier: AGPL-3.0-only
// R101 amzfix: ONE tab-open sequence. Every new tab starts on the holding page (the host answers only once that page COMMITTED), is claimed after that, and only then is the address requested.
// An address the person named is still a browser-initiated navigation (typed-address treatment kept), and the holding page leaves the tab's history.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadWatch, TabInfo, ToolContext } from '../../src/contracts'

const events: string[] = []
const gotoOpts: Array<unknown> = []
vi.mock('../../src/cdp/page-sessions', () => ({
  pageSessionsFor: () => ({
    get: async (tabId: string) => ({
      nav: { goto: async (url: string, _g: unknown, _s: unknown, opts: unknown) => { events.push(`goto ${url}`); gotoOpts.push(opts); return { settled: true } } },
      dialogGate: undefined,
      downloads: [],
    }),
    release: () => undefined,
  }),
}))

import { tabsTool } from '../../src/tools/tabs'

function rig(opts: { named: boolean; refuseBlank?: boolean }): ToolContext {
  let tab: TabInfo | undefined
  const host = {
    listTabs: async () => (tab ? [tab] : []),
    listProfiles: async () => [{ profileId: 'p', name: 'Me' }],
    activeProfileId: async () => 'p',
    openTab: async (o: { url: string }) => {
      events.push(`openTab ${o.url}`)
      if (o.url === 'about:blank' && opts.refuseBlank) throw Object.assign(new Error('no blank'), { code: 'navigation_failed' })
      tab = { tabId: 'new-1', profileId: 'p', url: o.url, title: '', visible: false, claim: { runId: 'r1', workerId: 'root', mode: 'owned' } }
      return tab
    },
    getTab: async () => tab,
    closeTab: async () => undefined,
    onTabClosed: () => () => undefined,
    armLoad: async (): Promise<LoadWatch> => ({ wait: async () => ({ state: 'committed' }), dispose: () => undefined }),
    dropHoldingPage: async (id: string) => { events.push(`dropHoldingPage ${id}`) },
  }
  return {
    host,
    runId: 'r1',
    workerId: 'root',
    signal: new AbortController().signal,
    canUseTab: () => true,
    claimTab: (id: string) => { events.push(`claim ${id}`) },
    userMessages: () => (opts.named ? ['Go to amazon.com'] : []),
    siteNamed: () => opts.named,
    notice: () => undefined,
  } as unknown as ToolContext
}
const facts = { tool: 'tabs', kind: 'tab_open', effect: 'write' } as never
const open = (ctx: ToolContext, url: string) => tabsTool.run(ctx, { action: 'open', url }, facts) as Promise<any>

beforeEach(() => { events.length = 0; gotoOpts.length = 0 })

describe('amzfix: one opening sequence', () => {
  it('a NAMED site: the tab is created on the holding page, never on the address; claimed after that; the address is requested last, browser-initiated; the holding page is dropped', async () => {
    const ctx = rig({ named: true })
    await open(ctx, 'https://www.amazon.com/')
    expect(events.slice(0, 4)).toEqual(['openTab about:blank', 'claim new-1', 'goto https://www.amazon.com/', 'dropHoldingPage new-1'])
    expect(events.filter((e) => e.startsWith('openTab'))).toEqual(['openTab about:blank']) // the address is never a tab.new address: nothing requests the site before the sessions can attach
    expect(gotoOpts[0]).toBeUndefined() // Page.navigate (typed-address treatment: no renderer initiator, no replace)
  })

  it('an address the person did not name: same sequence, entered from the holding page (replace), nothing to drop', async () => {
    const ctx = rig({ named: false })
    await open(ctx, 'https://www.amazon.com/')
    expect(events.slice(0, 3)).toEqual(['openTab about:blank', 'claim new-1', 'goto https://www.amazon.com/'])
    expect(gotoOpts[0]).toEqual({ fromRenderer: true, replace: true })
    expect(events.some((e) => e.startsWith('dropHoldingPage'))).toBe(false)
  })

  it('a browser that refuses a blank start: the old direct open, and nothing is dropped', async () => {
    const ctx = rig({ named: true, refuseBlank: true })
    await open(ctx, 'https://www.amazon.com/')
    expect(events.filter((e) => e.startsWith('openTab'))).toEqual(['openTab about:blank', 'openTab https://www.amazon.com/'])
    expect(events.some((e) => e.startsWith('goto') || e.startsWith('dropHoldingPage'))).toBe(false)
  })
})

describe('amzfix T1: only a plain address load is sent twice', () => {
  it('a reload (not resendable) gets one send, then plain failure when the second window also times out', async () => {
    const { loadWithRetry } = await import('../../src/tools/tab-load')
    let sent = 0
    const ctx = rig({ named: true })
    ;(ctx.host as unknown as { armLoad: unknown }).armLoad = async (): Promise<LoadWatch> => ({ wait: async () => ({ state: 'timeout' }), dispose: () => undefined })
    const out = await loadWithRetry(ctx, 't1', 'https://shop.test/order', async () => { sent++ })
    expect(out.loaded).toBe(false)
    expect(sent).toBe(1)
  })
})
