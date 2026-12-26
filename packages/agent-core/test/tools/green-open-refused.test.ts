// SPDX-License-Identifier: AGPL-3.0-only
// R101 green (item 6, ruled 29 Nov 2026): a tab the agent created for an open whose navigation was refused / blocked / failed (no site document committed: it still shows the holding page) is closed and released
// by the agent; a tab that was already there or lent is never closed; a successful open is untouched.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadWatch, TabInfo, ToolContext } from '../../src/contracts'

const closed: string[] = []
const released: string[] = []
vi.mock('../../src/cdp/page-sessions', () => ({
  pageSessionsFor: () => ({
    get: async () => ({ nav: { goto: async () => ({ settled: true }) }, dialogGate: undefined, downloads: [] }),
    release: (id: string) => { released.push(id) },
  }),
}))

import { tabsTool } from '../../src/tools/tabs'

const HOLD = 'http://127.0.0.1:61183/acira-agent-inert'
function rig(landsOn: string): ToolContext {
  const lent: TabInfo = { tabId: 'lent-1', profileId: 'p', url: HOLD, title: '', visible: true }
  let made: TabInfo | undefined
  const host = {
    listTabs: async () => [lent, ...(made ? [{ ...made, url: landsOn }] : [])],
    listProfiles: async () => [{ profileId: 'p', name: 'Me' }],
    activeProfileId: async () => 'p',
    openTab: async (o: { url: string }) => { made = { tabId: 'new-1', profileId: 'p', url: o.url, title: '', visible: false, claim: { runId: 'r1', workerId: 'root', mode: 'owned' } }; return made },
    getTab: async () => (made ? { ...made, url: landsOn } : undefined),
    closeTab: async (id: string) => { closed.push(id) },
    onTabClosed: () => () => undefined,
    armLoad: async (): Promise<LoadWatch> => ({ wait: async () => ({ state: 'committed' }), dispose: () => undefined }),
    dropHoldingPage: async () => undefined,
  }
  return { host, runId: 'r1', workerId: 'root', signal: new AbortController().signal, canUseTab: () => true, claimTab: () => undefined, userMessages: () => [], siteNamed: () => false, notice: () => undefined } as unknown as ToolContext
}
const facts = { tool: 'tabs', kind: 'tab_open', effect: 'write' } as never
const open = (ctx: ToolContext) => tabsTool.run(ctx, { action: 'open', url: 'https://allowed.example/redirect' }, facts) as Promise<any>

beforeEach(() => { closed.length = 0; released.length = 0 })

describe('green item 6: a refused open leaves no tab on the holding page', () => {
  it('the navigation was refused (the tab still shows the holding page): the created tab is closed and released, the answer is a failure', async () => {
    const r = await open(rig(HOLD))
    expect(r.ok).toBe(false)
    expect(closed).toEqual(['new-1'])
    expect(released).toContain('new-1')
  })
  it('a tab the person lent (also on the holding page address) is never closed', async () => {
    await open(rig(HOLD))
    expect(closed).not.toContain('lent-1')
  })
  it('a successful open is untouched', async () => {
    const r = await open(rig('https://allowed.example/redirect'))
    expect(r.ok).toBe(true)
    expect(closed).toEqual([])
  })
})

describe('green item 6: a navigation that throws', () => {
  it('a refusal thrown by the load (not a plain failure) still closes the created tab', async () => {
    const ctx = rig(HOLD) as unknown as { host: { armLoad: () => Promise<LoadWatch> } }
    ctx.host.armLoad = async (): Promise<LoadWatch> => ({ wait: async () => { throw Object.assign(new Error('refused by the safety engine'), { code: 'blocked' }) }, dispose: () => undefined })
    const r = await open(ctx as unknown as ToolContext).catch(() => ({ ok: false }))
    expect(r.ok).toBe(false)
    expect(closed).toEqual(['new-1'])
  })
})
