// 99 §26.4 (One Acira tab): the end-of-task sort and the sweep of Acira's own pages, and SIDE-7 (a borrowed tab's glow only while the agent acts on it).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabRegistry, type PagesPolicy } from '../../src/runtime/tab-registry'

type Info = { seen: boolean; kept: boolean }
function rig(opts: { policy?: PagesPolicy; viewed?: boolean; noExtras?: boolean } = {}) {
  let now = 1_000
  const pages = new Map<string, Info>()
  const closed: Array<{ tabId: string; quiet?: boolean }> = []
  const indicators: Array<{ tabId: string; mode: string }> = []
  const deferred: string[] = []
  const watched: string[] = []
  const groups: Array<{ runId: string; tabIds: string[] }> = []
  let readHandler: ((chatId: string) => void) | undefined
  let viewed = opts.viewed === true
  const host: Record<string, unknown> = {
    prepareAgentTab: async () => undefined,
    getTab: async (tabId: string) => ({ tabId, profileId: 'p', url: 'https://shop.test/', title: 'Shop', visible: false }),
    groupTabs: async (runId: string, tabIds: string[]) => void groups.push({ runId, tabIds: [...tabIds] }),
    setWorkingIndicator: async (tabId: string, s: { mode: string }) => void indicators.push({ tabId, mode: s.mode }),
    releaseAgentTab: async () => undefined,
    closeTab: async (tabId: string, o?: { quiet?: boolean }) => void closed.push({ tabId, ...(o?.quiet !== undefined ? { quiet: o.quiet } : {}) }),
  }
  if (!opts.noExtras) {
    Object.assign(host, {
      agentPageInfo: (tabId: string) => pages.get(tabId),
      pagesConfig: () => ({ policy: opts.policy ?? 'closeUnopened', afterReadMs: 3_600_000, unreadMs: 86_400_000 }),
      chatViewed: () => viewed,
      watchChatRead: (chatId: string) => void watched.push(chatId),
      onChatRead: (h: (chatId: string) => void) => {
        readHandler = h
        return () => undefined
      },
      deferWorkingIndicator: (tabId: string) => void deferred.push(tabId),
    })
  }
  const runs = new Map<string, any>()
  const mkRun = (id: string, chatId = 'chat-1') => {
    const run: any = { id, chatId, title: 'Buy socks', principal: { kind: 'agent', chatId }, scopeOrigins: new Set(), visitedOrigins: new Set(), userOrigins: new Set(), takeovers: new Map(), needsSnapshot: new Set(), terminal: false, isTerminal() { return this.terminal }, syncState() {} }
    runs.set(id, run)
    return run
  }
  const reg = new TabRegistry({
    host: host as never,
    ledger: { emit: () => undefined } as never,
    profiles: { ref: async () => ({ profileId: 'p', label: 'Me' }) } as never,
    findRun: (id) => runs.get(id),
    now: () => now,
  })
  return {
    reg, pages, closed, indicators, deferred, watched, groups, mkRun,
    advance: async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms) },
    read: (chatId: string) => readHandler?.(chatId),
    setViewed: (v: boolean) => { viewed = v },
  }
}

async function finish(r: ReturnType<typeof rig>, run: any, tabs: string[], mode: 'owned' | 'borrowed' = 'owned') {
  for (const t of tabs) {
    r.reg.claim(run, 'root', t, mode)
    if (mode === 'owned') r.pages.set(t, { seen: false, kept: false })
  }
  await r.reg.whenReady(run.id, 'root')
  run.terminal = true
  await r.reg.releaseRun(run)
}

describe('99 §26.4 end-of-task sort', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a page never looked at closes quietly one hour after the person read the answer', async () => {
    const r = rig()
    await finish(r, r.mkRun('r1'), ['t1'])
    expect(r.watched).toEqual(['chat-1'])
    await r.advance(10 * 60_000)
    r.read('chat-1')
    await r.advance(60 * 60_000 - 1)
    expect(r.closed).toEqual([])
    await r.advance(1)
    expect(r.closed).toEqual([{ tabId: 't1', quiet: true }])
    expect(r.reg.idleTabs()).toEqual([])
  })

  it('unread: it closes 24 h after the task ended', async () => {
    const r = rig()
    await finish(r, r.mkRun('r1'), ['t1'])
    await r.advance(24 * 3_600_000 - 1)
    expect(r.closed).toEqual([])
    await r.advance(1)
    expect(r.closed).toEqual([{ tabId: 't1', quiet: true }])
  })

  it('the answer on screen when the task ends counts as read at once', async () => {
    const r = rig({ viewed: true })
    await finish(r, r.mkRun('r1'), ['t1'])
    expect(r.watched).toEqual([])
    await r.advance(3_600_000)
    expect(r.closed).toEqual([{ tabId: 't1', quiet: true }])
  })

  it('looked-at pages stay; kept pages are the person\'s and never closed or adopted again', async () => {
    const r = rig()
    const run = r.mkRun('r1')
    await finish(r, run, ['seen', 'kept', 'unseen'])
    r.pages.set('seen', { seen: true, kept: false })
    r.pages.set('kept', { seen: true, kept: true })
    r.read('chat-1')
    await r.advance(25 * 3_600_000)
    expect(r.closed).toEqual([{ tabId: 'unseen', quiet: true }])
    // a follow-up in the chat adopts the looked-at page, never the kept one
    const next = r.mkRun('r2')
    expect(r.reg.adoptIdle(next)).toEqual(['seen'])
    expect(r.reg.claimOf('kept')).toBeUndefined()
  })

  it('POLISH: the chat that opened a tab is remembered after the run ends (an agent leftover is not offered to a NEW chat); a borrowed tab has none', async () => {
    const r = rig()
    const run = r.mkRun('r1', 'chat-7')
    r.reg.claim(run, 'root', 'mine', 'owned')
    r.reg.claim(run, 'root', 'theirs', 'borrowed')
    await r.reg.whenReady('r1', 'root')
    expect(r.reg.openedByChat('mine')).toBe('chat-7')
    expect(r.reg.openedByChat('theirs')).toBeUndefined()
    expect(r.reg.openedByChat('never-seen')).toBeUndefined()
    await r.reg.releaseRun?.(run as never)
    expect(r.reg.openedByChat('mine')).toBe('chat-7')
  })

  it('R101 SEC-L2a item 8: an adopted leftover page is an ordinary tab: adopting it does not put its site into the new run scope (a site the new request does not name is the scope question)', async () => {
    const r = rig()
    await finish(r, r.mkRun('r1'), ['t1'])
    const next = r.mkRun('r2')
    expect(r.reg.adoptIdle(next)).toEqual(['t1'])
    await r.reg.claimOf('t1')!.ready
    expect([...next.scopeOrigins]).toEqual([])
    expect(r.reg.claimOf('t1')).toMatchObject({ runId: 'r2', mode: 'owned', noScope: true })
    // a tab the run claims itself (opened for a site the run was allowed to go to) still joins the scope, as before
    r.reg.claim(next, 'root', 't2', 'owned')
    await r.reg.claimOf('t2')!.ready
    // R101 SECFIX1: a tab the run owns is a site it VISITS (history), not one the person named
    expect([...next.scopeOrigins]).toEqual([])
    expect([...next.visitedOrigins]).toEqual(['https://shop.test'])
  })

  it('looked at after the end but before the sweep: re-sorted, it stays', async () => {
    const r = rig()
    await finish(r, r.mkRun('r1'), ['t1'])
    r.read('chat-1')
    await r.advance(30 * 60_000)
    r.pages.set('t1', { seen: true, kept: false })
    await r.advance(31 * 60_000)
    expect(r.closed).toEqual([])
  })

  it('"Close every page I didn\'t keep": looked-at pages close too, and quietly like every close the agent makes (R101 UI-12); "Keep them": nothing closes', async () => {
    const all = rig({ policy: 'closeAll' })
    await finish(all, all.mkRun('r1'), ['seen', 'unseen'])
    all.pages.set('seen', { seen: true, kept: false })
    all.read('chat-1')
    await all.advance(3_600_000)
    expect(all.closed).toEqual([{ tabId: 'seen', quiet: true }, { tabId: 'unseen', quiet: true }])
    const keep = rig({ policy: 'keep' })
    await finish(keep, keep.mkRun('r1'), ['t1'])
    keep.read('chat-1')
    await keep.advance(48 * 3_600_000)
    expect(keep.closed).toEqual([])
    expect(keep.reg.idleTabs()).toEqual(['t1'])
  })

  it('a page a worker let go mid-task waits for the end of the task before its clock starts', async () => {
    const r = rig()
    const run = r.mkRun('r1')
    r.reg.claim(run, 'root', 't1', 'owned')
    r.pages.set('t1', { seen: false, kept: false })
    await r.reg.whenReady('r1', 'root')
    await r.reg.releaseTab(run, 't1')
    r.read('chat-1') // read while the task still runs: not the finished answer
    await r.advance(25 * 3_600_000)
    expect(r.closed).toEqual([])
    run.terminal = true
    await r.reg.releaseRun(run)
    await r.advance(24 * 3_600_000)
    expect(r.closed).toEqual([{ tabId: 't1', quiet: true }])
  })

  it('a host without the extras: every idle page closes after the unread delay', async () => {
    const r = rig({ noExtras: true })
    await finish(r, r.mkRun('r1'), ['t1'])
    await r.advance(24 * 3_600_000)
    expect(r.closed).toEqual([{ tabId: 't1', quiet: true }])
  })
})

describe('99 SIDE-7: a borrowed tab\'s glow and pill only while the agent acts on it', () => {
  it('borrowed: handed to the host to show at the first agent input; owned: shown at once', async () => {
    const r = rig()
    const run = r.mkRun('r1')
    r.reg.claim(run, 'root', 'mine', 'borrowed', { readOnly: true })
    r.reg.claim(run, 'root', 'agent', 'owned')
    await r.reg.whenReady('r1', 'root')
    expect(r.deferred).toEqual(['mine'])
    expect(r.indicators).toEqual([{ tabId: 'agent', mode: 'working' }])
  })
  it('a host without the extra: a read-only attachment gets no glow at all', async () => {
    const r = rig({ noExtras: true })
    const run = r.mkRun('r1')
    r.reg.claim(run, 'root', 'att', 'borrowed', { readOnly: true })
    r.reg.claim(run, 'root', 'page', 'borrowed')
    await r.reg.whenReady('r1', 'root')
    expect(r.indicators).toEqual([{ tabId: 'page', mode: 'working' }])
  })
})

describe('UX2: a tab a chat-only follow-up merely adopted is not a tab it used', () => {
  it("adopting the chat's leftover page does not hand it to the new run (the host's 'Tabs used' follows that hand-over); working in it does", async () => {
    const r = rig()
    await finish(r, r.mkRun('r1'), ['t1'])
    expect(r.groups).toEqual([{ runId: 'r1', tabIds: ['t1'] }])
    const next = r.mkRun('r2')
    expect(r.reg.adoptIdle(next)).toEqual(['t1'])
    await r.reg.claimOf('t1')!.ready
    expect(r.groups, 'an answer that touched no page leaves the page with the run that opened it').toEqual([{ runId: 'r1', tabIds: ['t1'] }])
    // the run opens a page of its own: only that page is handed over, the adopted one it did not touch stays out
    r.reg.claim(next, 'root', 't2', 'owned')
    await r.reg.claimOf('t2')!.ready
    expect(r.groups.slice(1)).toEqual([{ runId: 'r2', tabIds: ['t2'] }])
    // and the moment it really works in the adopted page it is its page too
    r.reg.noteWorking(next, 'root', 't1', { looked: true })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(r.groups.slice(2)).toEqual([{ runId: 'r2', tabIds: ['t1'] }])
    r.reg.noteWorking(next, 'root', 't1', { looked: true })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(r.groups.length, 'handed over once').toBe(3)
  })
})
