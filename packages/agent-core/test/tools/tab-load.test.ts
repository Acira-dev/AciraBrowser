// SPDX-License-Identifier: AGPL-3.0-only
// TABLOAD (29 Nov, real Amazon runs): a page whose first navigation never commits is reported as what it is. One retry of the very same address, then a plain failure the model and the person both get;
// the tab the agent opened is closed, a tab of the person is never closed; every page tool on a tab that did not load answers at once; a third identical open is refused.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadWatch, TabInfo, ToolContext } from '../../src/contracts'

const gotos: string[] = []
const released: string[] = []
vi.mock('../../src/cdp/page-sessions', () => ({
  pageSessionsFor: () => ({
    get: async (tabId: string) => ({ nav: { goto: async (url: string) => { gotos.push(`${tabId} ${url}`); return { settled: true } } }, dialogGate: undefined, downloads: [] }),
    release: (tabId: string) => { released.push(tabId) },
  }),
}))

import { LOAD_COMMIT_MS, loadWithRetry, neverLoadedFor, refusedRepeatOpen, reportNeverLoaded } from '../../src/tools/tab-load'
import { tabsTool } from '../../src/tools/tabs'
import { requirePage } from '../../src/tools/common'

type Verdict = Awaited<ReturnType<LoadWatch['wait']>>
interface Rig { ctx: ToolContext; notes: Array<{ tpl: string; values?: Record<string, unknown> }>; noted: string[]; closed: string[]; tabs: TabInfo[]; armed: number; opened: string[]; stopped: number }

/** A host whose watch answers from a script: one verdict per attempt (the wait itself is instant, the 12 s are not slept). */
function rig(script: Verdict[], over: { claimMode?: 'owned' | 'borrowed'; startUrl?: string } = {}): Rig {
  const r: Rig = { ctx: undefined as never, notes: [], noted: [], closed: [], tabs: [], armed: 0, opened: [], stopped: 0 }
  const verdicts = [...script]
  const host = {
    listTabs: async () => r.tabs,
    listProfiles: async () => [{ profileId: 'p', name: 'Me' }],
    activeProfileId: async () => 'p',
    openTab: async (o: { url: string }) => { const t: TabInfo = { tabId: `new-${r.opened.length + 1}`, profileId: 'p', url: o.url, title: '', visible: false, claim: { runId: 'r1', workerId: 'root', mode: 'owned' } }; r.opened.push(o.url); r.tabs.push(t); return t },
    getTab: async (id: string) => r.tabs.find((t) => t.tabId === id),
    closeTab: async (id: string) => { r.closed.push(id); r.tabs = r.tabs.filter((t) => t.tabId !== id) },
    onTabClosed: () => () => undefined,
    armLoad: async (): Promise<LoadWatch> => { r.armed++; return { wait: async () => verdicts.shift() ?? { state: 'timeout' }, dispose: () => undefined } },
    stopLoading: async () => { r.stopped++ },
    noteLoad: (_id: string, what: string) => { r.noted.push(what) },
  }
  r.ctx = {
    host,
    runId: 'r1',
    workerId: 'root',
    signal: new AbortController().signal,
    canUseTab: () => true,
    claimTab: () => undefined,
    userMessages: () => [],
    siteNamed: () => false,
    notice: (tpl: string, values?: Record<string, unknown>) => void r.notes.push({ tpl, values }),
  } as unknown as ToolContext
  void over
  return r
}
const facts = { tool: 'tabs', kind: 'tab_open', effect: 'write' } as never
const open = (r: Rig, url: string) => tabsTool.run(r.ctx, { action: 'open', url }, facts) as Promise<any>

beforeEach(() => { gotos.length = 0; released.length = 0 })

describe('TABLOAD loadWithRetry', () => {
  it('the commit wait is one named constant, shorter than the 15 s the tool and the shell wait for a tab', () => {
    expect(LOAD_COMMIT_MS).toBe(12_000)
  })

  it('nothing commits: the load is stopped and the SAME address is loaded once more, then it gives up', async () => {
    const r = rig([{ state: 'timeout' }, { state: 'timeout' }])
    let begins = 0
    const out = await loadWithRetry(r.ctx, 't1', 'https://shop.test/', async () => { begins++ }, { resend: true })
    expect(out).toMatchObject({ loaded: false, site: 'shop.test' })
    expect(begins).toBe(2)
    expect(r.stopped).toBe(2)
    expect(r.noted).toEqual(['retry', 'gave_up'])
  })

  it('TABLOAD2: the first try and the reload each get the FULL commit time (12 s each), and a page that answers on the reload ends as a success', async () => {
    const r = rig([])
    const waits: number[] = []
    const answers: Verdict[] = [{ state: 'timeout' }, { state: 'committed' }]
    ;(r.ctx.host as unknown as { armLoad: unknown }).armLoad = async (): Promise<LoadWatch> => ({ wait: async (ms: number) => { waits.push(ms); return answers.shift() ?? { state: 'timeout' } }, dispose: () => undefined })
    let begins = 0
    const out = await loadWithRetry(r.ctx, 't1', 'https://shop.test/', async () => { begins++; return 'ok' }, { resend: true })
    expect(out).toMatchObject({ loaded: true, retried: true })
    expect(begins).toBe(2)
    expect(waits).toEqual([LOAD_COMMIT_MS, LOAD_COMMIT_MS])
  })

  it('commits on the retry: success, and the log says it needed a retry', async () => {
    const r = rig([{ state: 'timeout' }, { state: 'committed' }])
    const out = await loadWithRetry(r.ctx, 't1', 'https://shop.test/', async () => 'ok', { resend: true })
    expect(out).toMatchObject({ loaded: true, retried: true, value: 'ok' })
    expect(r.noted).toEqual(['retry', 'retried_ok'])
  })

  it('a page that commits late (inside the time) is not retried and is not reported', async () => {
    const r = rig([{ state: 'committed' }])
    let begins = 0
    const out = await loadWithRetry(r.ctx, 't1', 'https://slow.test/', async () => { begins++ }, { resend: true })
    expect(out).toMatchObject({ loaded: true, retried: false })
    expect(begins).toBe(1)
    expect(r.noted).toEqual([])
  })

  it('did-fail-load with a code: the load error is in the outcome', async () => {
    const r = rig([{ state: 'failed', error: { code: -105, name: 'ERR_NAME_NOT_RESOLVED' } }, { state: 'failed', error: { code: -105, name: 'ERR_NAME_NOT_RESOLVED' } }])
    const out = await loadWithRetry(r.ctx, 't1', 'https://nope.invalid/', async () => undefined, { resend: true })
    expect(out).toMatchObject({ loaded: false, error: 'ERR_NAME_NOT_RESOLVED' })
  })

  it('a navigation the shell\'s own safety layer cancelled is not retried', async () => {
    const r = rig([{ state: 'failed', error: { code: 0, name: 'BLOCKED_BY_ACIRA' } }])
    let begins = 0
    const out = await loadWithRetry(r.ctx, 't1', 'https://bad.test/', async () => { begins++ }, { resend: true })
    expect(out).toMatchObject({ loaded: false, blocked: true })
    expect(begins).toBe(1)
  })

  it('a host that cannot tell (no armLoad): the navigation runs once and stands, as before', async () => {
    const r = rig([])
    delete (r.ctx.host as { armLoad?: unknown }).armLoad
    expect(await loadWithRetry(r.ctx, 't1', 'https://a.test/', async () => 7)).toEqual({ loaded: true, value: 7, retried: false })
  })
})

describe('TABLOAD tabs open', () => {
  it('never loads: ONE plain sentence for the model and the chat, delivery not_sent, the agent\'s own tab is closed, no loop', async () => {
    const r = rig([{ state: 'timeout' }, { state: 'timeout' }])
    const res = await open(r, 'https://www.amazon.com/')
    expect(res.ok).toBe(false)
    expect(res.delivery).toBe('not_sent')
    expect(res.message).toMatch(/^amazon\.com did not answer\. The page never loaded\./)
    expect(res.message).toMatch(/Do not try this address again in a loop/)
    expect(r.notes).toEqual([{ tpl: 'notice.page_never_loaded', values: { site: 'amazon.com', reason: 'no_answer' } }]) // + the reason key (the team's ruling, 17 Dec 2026)
    expect(r.closed).toEqual(['new-1'])
    expect(released).toEqual(['new-1'])
    expect(r.tabs).toEqual([])
    expect(gotos).toEqual(['new-1 https://www.amazon.com/', 'new-1 https://www.amazon.com/']) // the first try and the one retry: the very same tab, the very same address
  })

  it('the load error is in the sentence', async () => {
    const e = { state: 'failed', error: { code: -102, name: 'ERR_CONNECTION_REFUSED' } } as Verdict
    const r = rig([e, e])
    const res = await open(r, 'https://down.test/')
    expect(res.message).toMatch(/^down\.test refused the connection, so the page never loaded\. \(ERR_CONNECTION_REFUSED\)/) // the true reason (the team's ruling, 17 Dec 2026)
    expect(r.notes[0].values).toEqual({ site: 'down.test', error: 'ERR_CONNECTION_REFUSED', reason: 'refused' })
  })

  it('commits on the retry: the open succeeds (one retry, nothing reported)', async () => {
    const r = rig([{ state: 'timeout' }, { state: 'committed' }])
    const res = await open(r, 'https://shop.test/')
    expect(res.ok).toBe(true)
    expect(r.notes).toEqual([])
    expect(r.closed).toEqual([])
    expect(r.noted).toEqual(['retry', 'retried_ok'])
  })

  it('the third identical open in the same run is refused with the same sentence, nothing tried; another address still opens', async () => {
    const r = rig([{ state: 'timeout' }, { state: 'timeout' }, { state: 'timeout' }, { state: 'timeout' }, { state: 'committed' }])
    expect((await open(r, 'https://www.amazon.com/')).ok).toBe(false)
    expect((await open(r, 'https://www.amazon.com/')).ok).toBe(false)
    const armedBefore = r.armed
    const third = await open(r, 'https://www.amazon.com/')
    expect(third.ok).toBe(false)
    expect(third.delivery).toBe('not_sent')
    expect(third.message).toMatch(/^amazon\.com did not answer\. The page never loaded\./)
    expect(r.armed).toBe(armedBefore) // nothing was tried
    expect(r.opened.length).toBe(2) // no third tab
    expect(r.notes.length).toBe(2) // one line per real failure, not one per refusal
    expect((await open(r, 'https://other.test/')).ok).toBe(true)
  })
})

describe('TABLOAD a tab that did not load', () => {
  it('every page tool on it answers at once with the same reason (no 15 s timeout each); navigate may still run on it', async () => {
    const r = rig([])
    const tab: TabInfo = { tabId: 'b1', profileId: 'p', url: 'about:blank', title: '', visible: true, claim: { runId: 'r1', workerId: 'root', mode: 'borrowed' } }
    r.tabs.push(tab)
    reportNeverLoaded(r.ctx, 'b1', 'https://www.amazon.com/', 'amazon.com', 'ERR_TIMED_OUT')
    const t0 = Date.now()
    await expect(requirePage(r.ctx, 'b1')).rejects.toMatchObject({ code: 'navigation_failed', message: expect.stringMatching(/^amazon\.com did not answer\. The page never loaded\. \(ERR_TIMED_OUT\)/) })
    expect(Date.now() - t0).toBeLessThan(200)
    await expect(requirePage(r.ctx, 'b1', { allowUnloaded: true })).resolves.toBeTruthy()
    expect(neverLoadedFor(r.ctx.host, 'b1')).toMatch(/did not answer/)
    expect(refusedRepeatOpen(r.ctx, 'https://www.amazon.com/')).toBeUndefined() // one failure so far
  })

  it('after the failed open closed the agent tab, a page tool with no tab says the page never loaded (not "open a tab"), at once', async () => {
    const r = rig([{ state: 'timeout' }, { state: 'timeout' }])
    await open(r, 'https://www.amazon.com/')
    const t0 = Date.now()
    await expect(requirePage(r.ctx)).rejects.toMatchObject({ code: 'navigation_failed', message: expect.stringMatching(/^amazon\.com did not answer\. The page never loaded\./) })
    await expect(requirePage(r.ctx, 'new-1')).rejects.toMatchObject({ code: 'navigation_failed' })
    expect(Date.now() - t0).toBeLessThan(200)
  })

  it('a tab of the person is never closed by the failure of the page the agent asked it to load', async () => {
    const r = rig([{ state: 'timeout' }, { state: 'timeout' }])
    const mine: TabInfo = { tabId: 'mine', profileId: 'p', url: 'https://news.test/', title: 'News', visible: true, claim: { runId: 'r1', workerId: 'root', mode: 'borrowed' } }
    r.tabs.push(mine)
    const { navigateTool } = await import('../../src/tools/navigate')
    const res = (await navigateTool.run(r.ctx, { tab: 'mine', action: 'url', url: 'https://www.amazon.com/' } as never, { tool: 'navigate', kind: 'navigate', effect: 'write', destinationUrl: 'https://www.amazon.com/' } as never)) as any
    expect(res.ok).toBe(false)
    expect(res.delivery).toBe('not_sent')
    expect(res.message).toMatch(/^amazon\.com did not answer\. The page never loaded\./)
    expect(r.closed).toEqual([])
    expect(r.tabs.map((t) => t.tabId)).toEqual(['mine'])
    expect(gotos.length).toBe(2) // navigated twice: the original and the one retry
  })
})
