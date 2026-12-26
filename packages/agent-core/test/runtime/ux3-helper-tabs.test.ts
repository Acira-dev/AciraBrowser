// SPDX-License-Identifier: AGPL-3.0-only
// UX3 a2 (core side of "nothing switches the visible tab by itself"): a helper's tab is never announced to the shell as "the agent went there" (no FOLLOW call), it is told to the shell as the
// helper's on every call that opens, prepares, groups or releases it, a release says whether a write step was sent on the tab and whether the person acted on it, and a helper can only
// open its tab in the background. The lead keeps its behaviour.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TabInfo, ToolContext } from '../../src/contracts'
import { Ledger } from '../../src/runtime/ledger'
import { TabRegistry } from '../../src/runtime/tab-registry'
import { tabsTool } from '../../src/tools/tabs'

function rig() {
  const calls = {
    prepared: [] as Array<{ tabId: string; opts?: unknown }>,
    grouped: [] as Array<{ tabIds: string[]; opts?: unknown }>,
    released: [] as Array<{ tabId: string; opts?: unknown }>,
    moves: [] as Array<{ tabId: string; from?: string; workerId?: string }>,
  }
  const events: Array<Record<string, unknown>> = []
  const host: Record<string, unknown> = {
    prepareAgentTab: async (tabId: string, _runId: string, opts?: unknown) => void calls.prepared.push({ tabId, opts }),
    getTab: async (tabId: string) => ({ tabId, profileId: 'p', url: 'https://shop.test/', title: 'Shop', visible: false }),
    groupTabs: async (_runId: string, tabIds: string[], _title: string, opts?: unknown) => void calls.grouped.push({ tabIds: [...tabIds], opts }),
    setWorkingIndicator: async () => undefined,
    releaseAgentTab: async (tabId: string, opts?: unknown) => void calls.released.push({ tabId, opts }),
    closeTab: async () => undefined,
    activeTab: async () => undefined,
    agentPageInfo: () => ({ seen: false, kept: false }),
    pagesConfig: () => ({ policy: 'closeUnopened', afterReadMs: 3_600_000, unreadMs: 86_400_000, leftMs: 60_000 }),
    deferWorkingIndicator: () => undefined,
    workingTab: (_runId: string, tabId: string, from?: string, workerId?: string) => void calls.moves.push({ tabId, ...(from ? { from } : {}), ...(workerId ? { workerId } : {}) }),
  }
  const run: any = {
    id: 'r1', chatId: 'chat-1', title: 'Steak', principal: { kind: 'agent', chatId: 'chat-1' }, scopeOrigins: new Set(), takeovers: new Map(), needsSnapshot: new Set(), terminal: false,
    inflightPromises: new Set(), blockers: { approvals: 0, quarantine: 0, rules: 0 }, changedTabs: new Set<string>(), handedOverTabs: new Set<string>(),
    isTerminal() { return this.terminal }, syncState() {},
  }
  const reg = new TabRegistry({
    host: host as never,
    ledger: { emit: (_run: unknown, e: Record<string, unknown>) => void events.push(e) } as never,
    profiles: { ref: async () => ({ profileId: 'p', label: 'Me' }) } as never,
    findRun: (id) => (id === run.id ? run : undefined),
    now: () => 1_000,
  })
  const open = async (worker: string, tab: string, mode: 'owned' | 'borrowed' = 'owned') => {
    reg.claim(run, worker, tab, mode)
    reg.noteWorking(run, worker, tab, { looked: true })
    await reg.whenReady(run.id, worker)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { reg, run, calls, events, open }
}

describe('UX3 a2: a helper\'s tab is never announced as the page the agent went to', () => {
  afterEach(() => vi.useRealTimers())

  it('a helper moving between its tabs makes no FOLLOW call to the host; the event names the helper; the run\'s working tab stays the lead\'s', async () => {
    vi.useFakeTimers()
    const r = rig()
    await r.open('root', 'A') // the lead's page
    await r.open('w1', 'H1') // a helper opens its page ...
    await r.open('w1', 'H2') // ... and moves to another one
    await r.open('w2', 'H3') // a second helper
    expect(r.calls.moves).toEqual([{ tabId: 'A', workerId: 'root' }]) // only the lead was announced
    expect(r.reg.workingTabOf('r1')).toBe('A') // the page the answer is about is not a helper's tab
    const working = r.events.filter((e) => e.type === 'tab.working')
    expect(working.map((e) => [e.workerId, e.tabId, e.from])).toEqual([
      ['root', 'A', undefined],
      ['w1', 'H1', undefined],
      ['w1', 'H2', 'H1'],
      ['w2', 'H3', undefined],
    ]) // the panel and the replay still know whose tab each move is
  })

  it('the lead still announces its moves (with its own worker id), also after helpers moved', async () => {
    vi.useFakeTimers()
    const r = rig()
    await r.open('root', 'A')
    await r.open('w1', 'H1')
    await r.open('root', 'B')
    await r.open('w1', 'H2')
    expect(r.calls.moves).toEqual([{ tabId: 'A', workerId: 'root' }, { tabId: 'B', from: 'A', workerId: 'root' }])
    expect(r.reg.workingTabOf('r1')).toBe('B')
  })
})

describe('UX3 a2: the host is told whose tab it is', () => {
  afterEach(() => vi.useRealTimers())

  it('prepare and group carry the helper\'s id for a helper\'s tab, and "root" (prepare) or nothing (group) for the lead\'s', async () => {
    vi.useFakeTimers()
    const r = rig()
    await r.open('root', 'A')
    await r.open('w2', 'H1')
    expect(r.calls.prepared).toEqual([{ tabId: 'A', opts: { workerId: 'root' } }, { tabId: 'H1', opts: { workerId: 'w2' } }])
    expect(r.calls.grouped).toEqual([
      { tabIds: ['A'], opts: { chatId: 'chat-1' } },
      { tabIds: ['H1'], opts: { chatId: 'chat-1', workerId: 'w2' } },
    ])
  })

  it('a helper\'s release says whose claim it was and whether a write step was sent on the tab; the lead\'s says "root"', async () => {
    vi.useFakeTimers()
    const r = rig()
    await r.open('root', 'A')
    await r.open('w1', 'H1')
    await r.open('w2', 'H2')
    r.run.changedTabs.add('H2') // a write step was sent on H2 (a cart, a form)
    await r.reg.releaseTab(r.run, 'H1')
    await r.reg.releaseTab(r.run, 'H2')
    await r.reg.releaseTab(r.run, 'A')
    expect(r.calls.released).toEqual([
      { tabId: 'H1', opts: { workerId: 'w1', changed: false, takenOver: false } },
      { tabId: 'H2', opts: { workerId: 'w2', changed: true, takenOver: false } },
      { tabId: 'A', opts: { workerId: 'root', changed: false, takenOver: false } },
    ])
  })

  it('a tab the person took over (now, or earlier in the run) is released as taken over, so it is never closed', async () => {
    vi.useFakeTimers()
    const r = rig()
    await r.open('w1', 'H1')
    await r.open('w1', 'H2')
    r.run.handedOverTabs.add('H1') // the person signed in there earlier and handed it back
    r.run.takeovers.set('H2', { handback: { resolve: () => undefined } }) // the person holds it right now
    await r.reg.releaseTab(r.run, 'H1')
    await r.reg.releaseTab(r.run, 'H2')
    expect(r.calls.released.map((c) => [c.tabId, (c.opts as { takenOver: boolean }).takenOver])).toEqual([['H1', true], ['H2', true]])
  })

  it('the end of the run releases every tab with its own worker id and mark', async () => {
    vi.useFakeTimers()
    const r = rig()
    await r.open('root', 'A')
    await r.open('w1', 'H1')
    await r.open('w1', 'H2')
    r.run.changedTabs.add('H2')
    r.run.terminal = true
    await r.reg.releaseRun(r.run)
    const by = Object.fromEntries(r.calls.released.map((c) => [c.tabId, c.opts]))
    expect(by).toEqual({
      A: { workerId: 'root', changed: false, takenOver: false },
      H1: { workerId: 'w1', changed: false, takenOver: false },
      H2: { workerId: 'w1', changed: true, takenOver: false },
    })
  })
})

describe('UX3 a2: what counts as a change on a tab (the ledger records it when a step is sent)', () => {
  const mk = () => {
    const run: any = { inflight: new Map(), writesStarted: 0, changedTabs: new Set<string>() }
    const ledger = new Ledger({ appendEvent: () => undefined } as never, () => undefined, () => 1)
    const send = (op: { tool: string; effect: 'read' | 'write'; tabId?: string }) => ledger.markSent(run, { opId: `op${run.inflight.size}`, workerId: 'w1', digest: 'd', startedAt: 1, ...op })
    return { run, send }
  }

  it('a click, typing or a choice on a tab marks it changed', () => {
    const { run, send } = mk()
    expect(send({ tool: 'act', effect: 'write', tabId: 'T1' })).toBe(true)
    expect([...run.changedTabs]).toEqual(['T1'])
  })

  it('moving to an address, tab bookkeeping, a read and a write with no tab change nothing', () => {
    const { run, send } = mk()
    send({ tool: 'navigate', effect: 'write', tabId: 'T1' })
    send({ tool: 'tabs', effect: 'write', tabId: 'T2' })
    send({ tool: 'snapshot', effect: 'read', tabId: 'T3' })
    send({ tool: 'act', effect: 'read', tabId: 'T4' }) // a hover or a scroll
    send({ tool: 'act', effect: 'write' })
    expect([...run.changedTabs]).toEqual([])
    expect(run.writesStarted).toBe(3) // the existing count is unchanged
  })

  it('a run without the set (an older caller) is not broken by it', () => {
    const run: any = { inflight: new Map(), writesStarted: 0 }
    const ledger = new Ledger({ appendEvent: () => undefined } as never, () => undefined, () => 1)
    expect(ledger.markSent(run, { opId: 'o', tool: 'act', workerId: 'root', tabId: 'T1', digest: 'd', startedAt: 1, effect: 'write' })).toBe(true)
  })
})

describe('UX3 a2: a helper opens its tab in the background, always', () => {
  function openRig(workerId: string) {
    const options: Array<Record<string, unknown>> = []
    const tabs: TabInfo[] = []
    const host = {
      listTabs: async () => tabs,
      listProfiles: async () => [{ profileId: 'p', name: 'Me' }],
      activeProfileId: async () => 'p',
      openTab: async (o: Record<string, unknown>) => {
        options.push(o)
        const t: TabInfo = { tabId: `new-${options.length}`, profileId: 'p', url: String(o.url), title: 'New', visible: false }
        tabs.push(t)
        return t
      },
      getTab: async (id: string) => tabs.find((t) => t.tabId === id),
      onTabClosed: () => () => undefined,
    }
    const ctx = {
      host, runId: 'r1', workerId, signal: new AbortController().signal, canUseTab: () => true, claimTab: () => undefined,
      userMessages: () => ['open https://shop.test/a and https://shop.test/b'], siteNamed: () => false,
    } as unknown as ToolContext
    const open = async (args: Record<string, unknown>) => {
      try {
        await tabsTool.run(ctx, { action: 'open', ...args } as never, { tool: 'tabs', kind: 'tab_open', effect: 'write' } as never)
      } catch {
        /* only the options the host was called with matter here */
      }
      return options.at(-1)
    }
    return { open }
  }

  it('a helper that asks for a foreground tab gets a background tab, and the host is told it is the helper\'s', async () => {
    const o = await openRig('w2').open({ url: 'https://shop.test/a', background: false })
    expect(o).toMatchObject({ background: true, workerId: 'w2' })
  })

  it('a helper that says nothing gets a background tab marked as its own', async () => {
    const o = await openRig('w1').open({ url: 'https://shop.test/b' })
    expect(o).toMatchObject({ background: true, workerId: 'w1' })
  })

  it('the lead keeps what it asked for and passes no worker id', async () => {
    const fg = await openRig('root').open({ url: 'https://shop.test/a', background: false })
    expect(fg).toMatchObject({ background: false })
    expect(fg).not.toHaveProperty('workerId')
    const bg = await openRig('root').open({ url: 'https://shop.test/b' })
    expect(bg).toMatchObject({ background: true })
    expect(bg).not.toHaveProperty('workerId')
  })
})
