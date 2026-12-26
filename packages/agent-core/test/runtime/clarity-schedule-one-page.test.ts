// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity (the team, 23 Dec: "24 tabs a day in its group isn't acceptable"): a schedule's run posts into its own chat, and when the next run of that chat starts, the page the
// previous scheduled run left (its answer's page) closes, so the schedule keeps one page, the latest. Never a page the person kept (Keep as tab), never the one in front, never a page a
// person's own run of that chat left; the person's own tabs are never in the list at all.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabRegistry } from '../../src/runtime/tab-registry'

function rig() {
  let now = 1_000
  const kept = new Set<string>()
  const unseen = new Set<string>()
  const visible = new Set<string>()
  const cfg = { policy: 'closeUnopened' }
  const closed: string[] = []
  let front: string | undefined
  const host: Record<string, unknown> = {
    prepareAgentTab: async () => undefined,
    getTab: async (tabId: string) => ({ tabId, profileId: 'p', url: 'https://board.test/', title: 'Board', visible: visible.has(tabId) }),
    groupTabs: async () => undefined,
    setWorkingIndicator: async () => undefined,
    releaseAgentTab: async () => undefined,
    closeTab: async (tabId: string) => void closed.push(tabId),
    activeTab: async () => (front ? { tabId: front } : undefined),
    agentPageInfo: (tabId: string) => ({ seen: !unseen.has(tabId), kept: kept.has(tabId) }), // seen: a page looked at is never swept by the timers, the pile-up the founder would get
    pagesConfig: () => ({ policy: cfg.policy, afterReadMs: 3_600_000, unreadMs: 86_400_000, leftMs: 60_000 }),
  }
  const runs = new Map<string, any>()
  const mkRun = (id: string, kind: 'schedule' | 'agent', chatId = 'chat-reddit') => {
    const run: any = {
      id, chatId, title: 'Reddit replies', principal: kind === 'schedule' ? { kind: 'schedule', scheduleId: 'sch-reddit' } : { kind: 'agent', chatId }, scopeOrigins: new Set(), takeovers: new Map(),
      needsSnapshot: new Set(), terminal: false, inflightPromises: new Set(), blockers: { approvals: 0, quarantine: 0, rules: 0 }, isTerminal() { return this.terminal }, syncState() {},
    }
    runs.set(id, run)
    return run
  }
  const reg = new TabRegistry({ host: host as never, ledger: { emit: () => undefined } as never, profiles: { ref: async () => ({ profileId: 'p', label: 'Me' }) } as never, findRun: (id) => runs.get(id), now: () => now })
  // one run: it opens its page, works in it, ends (the page it answered from stays, let go)
  const runOnce = async (id: string, kind: 'schedule' | 'agent', tab: string, chatId?: string) => {
    const run = mkRun(id, kind, chatId)
    reg.claim(run, 'root', tab, 'owned')
    reg.noteWorking(run, 'root', tab, { looked: true })
    await reg.whenReady(run.id, 'root')
    run.terminal = true
    await reg.releaseRun(run)
    await vi.advanceTimersByTimeAsync(0)
    now += 3_600_000
    return run
  }
  return { reg, closed, kept, unseen, visible, cfg, runOnce, setFront: (t?: string) => { front = t } }
}

describe("a schedule keeps one page, the latest", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('the next scheduled run of the chat closes the page the previous one left; its own stays', async () => {
    const r = rig()
    await r.runOnce('run-1', 'schedule', 'T1')
    expect(r.closed).toEqual([])
    expect(r.reg.idleTabs()).toEqual(['T1'])
    expect(await r.reg.closeEarlierScheduledPages('chat-reddit', 'run-2')).toBe(1)
    expect(r.closed).toEqual(['T1'])
    await r.runOnce('run-2', 'schedule', 'T2')
    expect(await r.reg.closeEarlierScheduledPages('chat-reddit', 'run-3')).toBe(1)
    expect(r.closed).toEqual(['T1', 'T2'])
  })

  it('never a page the person kept (Keep as tab), never the one in front', async () => {
    const r = rig()
    await r.runOnce('run-1', 'schedule', 'T1')
    await r.runOnce('run-2', 'schedule', 'T2')
    r.kept.add('T1')
    r.setFront('T2')
    expect(await r.reg.closeEarlierScheduledPages('chat-reddit', 'run-3')).toBe(0)
    expect(r.closed).toEqual([])
  })

  it("never a page a person's own run of that chat left, nor another chat's", async () => {
    const r = rig()
    await r.runOnce('run-me', 'agent', 'MINE')
    await r.runOnce('run-other', 'schedule', 'OTHER', 'chat-news')
    expect(await r.reg.closeEarlierScheduledPages('chat-reddit', 'run-3')).toBe(0)
    expect(r.closed).toEqual([])
  })
})

// RULED 25 Dec 2026 (F10): the page of a scheduled run closes when the run ends and nobody looked at it (five tasks made 16 tabs, and each restart left one more page behind)
describe('a scheduled run closes its own page when nobody looked at it', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('its answer page too: nothing is left behind', async () => {
    const r = rig()
    r.unseen.add('T1')
    await r.runOnce('run-1', 'schedule', 'T1')
    expect(r.closed).toEqual(['T1'])
    expect(r.reg.idleTabs()).toEqual([])
  })
  it('never one the person looked at, kept, has in front or has on screen in another window, and none with "keep the pages"', async () => {
    for (const how of ['seen', 'kept', 'front', 'visible', 'keep'] as const) {
      const r = rig()
      if (how !== 'seen') r.unseen.add('T1')
      if (how === 'kept') r.kept.add('T1')
      if (how === 'front') r.setFront('T1')
      if (how === 'visible') r.visible.add('T1')
      if (how === 'keep') r.cfg.policy = 'keep'
      await r.runOnce('run-1', 'schedule', 'T1')
      expect(r.closed, how).toEqual([])
    }
  })
  it("what must not change: a chat run (Run now included) keeps the page of its answer", async () => {
    const r = rig()
    r.unseen.add('T1')
    await r.runOnce('run-1', 'agent', 'T1')
    expect(r.closed).toEqual([])
  })
})
