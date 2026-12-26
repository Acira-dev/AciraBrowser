// FOLLOW (23 Nov): the run's working tab is ONE fact. The glow / pill follow it the moment it changes, the page the agent opened and left closes (after a while, or when the run ends),
// the person's own page only loses the light, and nothing closes while the run waits for the person or acts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabRegistry, type PagesPolicy } from '../../src/runtime/tab-registry'

function rig(opts: { policy?: PagesPolicy; leftMs?: number } = {}) {
  let now = 1_000
  const kept = new Set<string>()
  const closed: Array<{ tabId: string; quiet?: boolean }> = []
  const indicators: Array<{ tabId: string; mode: string }> = []
  const deferred: string[] = []
  const moves: Array<{ runId: string; tabId: string; from?: string }> = []
  const events: Array<Record<string, unknown>> = []
  let front: string | undefined
  const host: Record<string, unknown> = {
    prepareAgentTab: async () => undefined,
    getTab: async (tabId: string) => ({ tabId, profileId: 'p', url: 'https://shop.test/', title: 'Shop', visible: false }),
    groupTabs: async () => undefined,
    setWorkingIndicator: async (tabId: string, s: { mode: string }) => void indicators.push({ tabId, mode: s.mode }),
    releaseAgentTab: async () => undefined,
    closeTab: async (tabId: string, o?: { quiet?: boolean }) => void closed.push({ tabId, ...(o?.quiet !== undefined ? { quiet: o.quiet } : {}) }),
    activeTab: async () => (front ? { tabId: front } : undefined),
    agentPageInfo: (tabId: string) => ({ seen: false, kept: kept.has(tabId) }),
    pagesConfig: () => ({ policy: opts.policy ?? 'closeUnopened', afterReadMs: 3_600_000, unreadMs: 86_400_000, leftMs: opts.leftMs ?? 60_000 }),
    deferWorkingIndicator: (tabId: string) => void deferred.push(tabId),
    workingTab: (runId: string, tabId: string, from?: string) => void moves.push({ runId, tabId, ...(from ? { from } : {}) }),
  }
  const runs = new Map<string, any>()
  const mkRun = (id = 'r1', chatId = 'chat-1') => {
    const run: any = {
      id, chatId, title: 'Buy socks', principal: { kind: 'agent', chatId }, scopeOrigins: new Set(), takeovers: new Map(), needsSnapshot: new Set(), terminal: false,
      inflightPromises: new Set(), blockers: { approvals: 0, quarantine: 0, rules: 0 },
      isTerminal() { return this.terminal }, syncState() {},
    }
    runs.set(id, run)
    return run
  }
  const reg = new TabRegistry({
    host: host as never,
    ledger: { emit: (_run: unknown, e: Record<string, unknown>) => void events.push(e) } as never,
    profiles: { ref: async () => ({ profileId: 'p', label: 'Me' }) } as never,
    findRun: (id) => runs.get(id),
    now: () => now,
  })
  return {
    reg, closed, indicators, deferred, moves, events, mkRun, kept,
    setFront: (t?: string) => { front = t },
    advance: async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms) },
    // DEMO-C2: `open` = the agent opened the page AND looked at it (read / acted: the left-page timer runs only on looked pages); `opened` = opened only
    open: async (run: any, tab: string, mode: 'owned' | 'borrowed' = 'owned', worker = 'root', looked = true) => {
      reg.claim(run, worker, tab, mode)
      reg.noteWorking(run, worker, tab, { looked })
      await reg.whenReady(run.id, worker)
      await vi.advanceTimersByTimeAsync(0)
    },
    on: (tab: string) => indicators.filter((i) => i.tabId === tab).at(-1)?.mode,
  }
}

describe('FOLLOW: the working tab moves the light', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('the glow and pill leave the tab the agent left and show on the one it works in', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    expect(r.on('A')).toBe('working')
    await r.open(run, 'B')
    expect(r.on('A')).toBe('off')
    expect(r.on('B')).toBe('working')
    expect(r.reg.workingTabOf('r1')).toBe('B')
    // the host is told, with the tab it left, so it can apply the focus rule
    expect(r.moves).toEqual([{ runId: 'r1', tabId: 'A' }, { runId: 'r1', tabId: 'B', from: 'A' }])
    // and the panel learns it from the ledger
    expect(r.events.filter((e) => e.type === 'tab.working')).toEqual([{ type: 'tab.working', tabId: 'A', workerId: 'root' }, { type: 'tab.working', tabId: 'B', workerId: 'root', from: 'A' }])
  })

  it('going back to the old tab shows the light there again and cancels its closing', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    await r.open(run, 'B')
    await r.advance(30_000)
    r.reg.noteWorking(run, 'root', 'A')
    await vi.advanceTimersByTimeAsync(0)
    expect(r.on('A')).toBe('working')
    expect(r.on('B')).toBe('off')
    await r.advance(61_000) // A's timer is gone; B (left just now) runs out
    expect(r.closed.map((c) => c.tabId)).toEqual(['B'])
  })

  it('a popup claimed while the worker works elsewhere shows no light until the worker goes there', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    r.reg.claim(run, 'root', 'P', 'owned')
    await r.reg.whenReady('r1', 'root')
    expect(r.on('P')).toBeUndefined()
    r.reg.noteWorking(run, 'root', 'P')
    await vi.advanceTimersByTimeAsync(0)
    expect(r.on('P')).toBe('working')
    expect(r.on('A')).toBe('off')
  })

  it('a tab another worker still works in keeps its light', async () => {
    const r = rig()
    const run = r.mkRun()
    r.reg.claim(run, 'root', 'S', 'owned')
    r.reg.noteWorking(run, 'root', 'S')
    await r.reg.whenReady('r1', 'root')
    r.reg.noteWorking(run, 'w2', 'S')
    r.reg.claim(run, 'root', 'T', 'owned')
    await r.reg.whenReady('r1', 'root')
    r.reg.noteWorking(run, 'root', 'T')
    await vi.advanceTimersByTimeAsync(0)
    expect(r.on('S')).toBe('working') // never turned off by the root worker leaving it
    await r.advance(120_000)
    expect(r.closed).toEqual([])
  })

  it('the person\'s own page (borrowed) only loses the light: it is never closed', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'mine', 'borrowed')
    expect(r.deferred).toEqual(['mine'])
    await r.open(run, 'B')
    expect(r.on('mine')).toBe('off')
    await r.advance(10 * 60_000)
    expect(r.closed.map((c) => c.tabId)).not.toContain('mine')
    run.terminal = true
    await r.reg.releaseRun(run)
    expect(r.closed.map((c) => c.tabId)).not.toContain('mine')
  })

  it('a hand-over in progress on the left tab keeps its own light', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    run.takeovers.set('A', {})
    const before = r.indicators.length
    await r.open(run, 'B')
    expect(r.indicators.slice(before).some((i) => i.tabId === 'A')).toBe(false)
  })
})

describe('FOLLOW: the page the agent left', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('closes quietly once it has been left for a while', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    await r.open(run, 'B')
    await r.advance(59_000)
    expect(r.closed).toEqual([])
    await r.advance(1_500)
    expect(r.closed).toEqual([{ tabId: 'A', quiet: true }])
    expect(r.events.some((e) => e.type === 'tab.released' && e.tabId === 'A')).toBe(true) // the panel drops the tab from the run
  })

  it('waits while the run waits for the person, acts, or the person is looking at it', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    run.blockers.approvals = 1
    await r.open(run, 'B')
    await r.advance(61_000)
    expect(r.closed).toEqual([]) // an approval is open
    run.blockers.approvals = 0
    r.setFront('A')
    await r.advance(5_100)
    expect(r.closed).toEqual([]) // in front: never under the person's eyes
    r.setFront('B')
    await r.advance(5_100)
    expect(r.closed).toEqual([{ tabId: 'A', quiet: true }])
  })

  it('"Keep as tab" pages and the "keep" policy are never closed', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    r.kept.add('A')
    await r.open(run, 'B')
    await r.advance(120_000)
    expect(r.closed).toEqual([])
    const k = rig({ policy: 'keep' })
    const run2 = k.mkRun()
    await k.open(run2, 'A')
    await k.open(run2, 'B')
    await k.advance(120_000)
    run2.terminal = true
    await k.reg.releaseRun(run2)
    expect(k.closed).toEqual([])
  })
})

describe('FOLLOW: the end of the run', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('closes the agent\'s leftover tabs at once, except the page its last action was in', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    await r.open(run, 'B')
    await r.open(run, 'C')
    run.terminal = true
    await r.reg.releaseRun(run)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.closed.map((c) => c.tabId).sort()).toEqual(['A', 'B'])
    expect(r.closed.every((c) => c.quiet === true)).toBe(true)
    expect(r.reg.idleTabs()).toEqual(['C']) // the answer's page waits for the old sort (read + 1 h, never looked at)
    expect(r.reg.workingTabOf('r1')).toBeUndefined()
  })

  it('leaves the page the person is looking at, and kept pages', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    await r.open(run, 'B')
    await r.open(run, 'C')
    r.setFront('A')
    r.kept.add('B')
    run.terminal = true
    await r.reg.releaseRun(run)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.closed).toEqual([])
  })

  it('a stopped run ends the same way (nothing is left lit or open but the last page)', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A')
    await r.open(run, 'B')
    run.terminal = true
    await r.reg.releaseRun(run, { settleMs: 1200 })
    await vi.advanceTimersByTimeAsync(0)
    expect(r.closed).toEqual([{ tabId: 'A', quiet: true }])
    expect(r.on('A')).toBe('off')
    expect(r.on('B')).toBe('off')
  })
})

// DEMO-C2 (real demo run dm-main): four tabs the lead opened at steps 6-9 were closed at exactly +60 s, never read, while the lead was inside ONE 79 s model turn; the pages were opened again.
describe('DEMO-C2: a page the agent opened and has not looked at is not closed by the left-page timer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('the dm-main case: four pages opened, then one 79 s model turn: none closes, none is released', async () => {
    const r = rig()
    const run = r.mkRun()
    for (const t of ['A', 'B', 'C', 'D']) await r.open(run, t, 'owned', 'root', false)
    await r.advance(79_000) // the model is thinking: not one run step
    expect(r.closed).toEqual([])
    await r.advance(10 * 60_000)
    expect(r.closed).toEqual([])
    expect(r.events.filter((e) => e.type === 'tab.released')).toEqual([])
    expect(r.reg.tabsOf('r1').map(([id]) => id).sort()).toEqual(['A', 'B', 'C', 'D'])
  })

  it('a page that was read and left still closes after leftMs; the unread one beside it stays', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'unread', 'owned', 'root', false)
    await r.open(run, 'read')
    await r.open(run, 'now')
    await r.advance(61_000)
    expect(r.closed).toEqual([{ tabId: 'read', quiet: true }])
  })

  it('an unread page that is read later, then left, runs its clock from that moment', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'A', 'owned', 'root', false)
    await r.open(run, 'B', 'owned', 'root', false)
    await r.advance(5 * 60_000)
    expect(r.closed).toEqual([])
    r.reg.noteWorking(run, 'root', 'A', { looked: true }) // the model reads A now
    await r.advance(10_000)
    r.reg.noteWorking(run, 'root', 'B', { looked: false }) // and goes back to B (opening is not looking)
    await r.advance(59_000)
    expect(r.closed).toEqual([])
    await r.advance(2_000)
    expect(r.closed).toEqual([{ tabId: 'A', quiet: true }])
  })

  it('the end of the run still closes every unread leftover at once (except the page of the last action)', async () => {
    const r = rig()
    const run = r.mkRun()
    for (const t of ['A', 'B', 'C']) await r.open(run, t, 'owned', 'root', false)
    run.terminal = true
    await r.reg.releaseRun(run)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.closed.map((c) => c.tabId).sort()).toEqual(['A', 'B'])
    expect(r.reg.tabsOf('r1')).toEqual([])
  })

  it('Stop releases every agent tab at once, read or not, and the light goes off', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'U1', 'owned', 'root', false)
    await r.open(run, 'U2', 'owned', 'root', false)
    await r.open(run, 'R')
    run.terminal = true
    await r.reg.releaseRun(run, { settleMs: 1200 })
    expect(r.reg.tabsOf('r1')).toEqual([])
    for (const t of ['U1', 'U2', 'R']) expect(r.events.some((e) => e.type === 'tab.released' && e.tabId === t)).toBe(true)
    for (const t of ['U1', 'U2', 'R']) expect(r.on(t)).toBe('off')
  })

  it('a handed-over tab and the person\'s own tab are never closed by it, unread or not', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'mine', 'borrowed', 'root', false)
    await r.open(run, 'T')
    run.takeovers.set('T', {})
    await r.open(run, 'X')
    await r.advance(10 * 60_000)
    expect(r.closed).toEqual([])
  })
})

describe('DEMO-C2: the tab cap takes the oldest READ page first', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('lets go of the oldest read page, never an unread one', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'u1', 'owned', 'root', false)
    await r.advance(10)
    await r.open(run, 'r1')
    await r.advance(10)
    await r.open(run, 'r2')
    await r.advance(10)
    await r.open(run, 'now', 'owned', 'root', false)
    expect(await r.reg.evictOldestRead(run)).toBe(true)
    expect(r.closed).toEqual([{ tabId: 'r1', quiet: true }])
    expect(r.reg.tabsOf('r1').map(([id]) => id).sort()).toEqual(['now', 'r2', 'u1'])
    expect(await r.reg.evictOldestRead(run)).toBe(true)
    expect(r.closed.map((c) => c.tabId)).toEqual(['r1', 'r2'])
  })

  it('with no read page to take it makes no room (the cap stays a refusal)', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'u1', 'owned', 'root', false)
    await r.open(run, 'u2', 'owned', 'root', false)
    expect(await r.reg.evictOldestRead(run)).toBe(false)
    expect(r.closed).toEqual([])
  })

  it('never takes the page the worker is in, the one in front, a kept page, or any page during a hand-over', async () => {
    const r = rig()
    const run = r.mkRun()
    await r.open(run, 'keptp')
    await r.open(run, 'front')
    await r.open(run, 'cur')
    r.kept.add('keptp')
    r.setFront('front')
    expect(await r.reg.evictOldestRead(run)).toBe(false)
    expect(r.closed).toEqual([])
    r.setFront(undefined)
    await r.open(run, 'older', 'owned', 'root', true)
    run.takeovers.set('cur', {})
    expect(await r.reg.evictOldestRead(run)).toBe(false) // a hand-over is going on
    expect(r.closed).toEqual([])
  })

  it('never takes the person\'s own (borrowed) page or another run\'s page', async () => {
    const r = rig()
    const run = r.mkRun()
    const other = r.mkRun('r2', 'chat-2')
    await r.open(run, 'mine', 'borrowed')
    await r.open(other, 'theirs')
    await r.open(run, 'cur')
    expect(await r.reg.evictOldestRead(run)).toBe(false)
    expect(r.closed).toEqual([])
  })
})
