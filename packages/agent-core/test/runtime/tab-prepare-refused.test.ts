// 14.10 (an earlier pass): a host that REFUSES to prepare a tab ("That tab is not available") was logged as "prepareAgentTab timed out": withTimeout turns a rejection into its fallback.
// The refusal is reported as itself; only a host that really never answers is a time-out.
import { describe, expect, it, vi } from 'vitest'
import { TabRegistry } from '../../src/runtime/tab-registry'

function rig(prepareAgentTab: () => Promise<void>) {
  const errors: Array<{ where: string; message: string }> = []
  const notices: string[] = []
  const run: any = { id: 'r1', chatId: 'c1', title: 'T', principal: { kind: 'agent', chatId: 'c1' }, scopeOrigins: new Set(), visitedOrigins: new Set(), userOrigins: new Set(), takeovers: new Map(), needsSnapshot: new Set(), terminal: false, isTerminal() { return this.terminal }, syncState() {} }
  const reg = new TabRegistry({
    host: { prepareAgentTab, getTab: async (tabId: string) => ({ tabId, profileId: 'p', url: 'https://shop.test/', title: 'Shop', visible: false }), releaseAgentTab: async () => undefined, closeTab: async () => undefined } as never,
    ledger: { emit: (_r: unknown, e: { tpl?: string }) => void (e.tpl && notices.push(e.tpl)) } as never,
    profiles: { ref: async () => ({ profileId: 'p', label: 'Me' }) } as never,
    findRun: () => run,
    now: () => 1000,
    onError: (where: string, e: unknown) => void errors.push({ where, message: e instanceof Error ? e.message : String(e) }),
  } as never)
  return { reg, run, errors, notices }
}

describe('a tab the host refuses to prepare', () => {
  it('is reported with the host\'s own reason, not as a time-out', async () => {
    const r = rig(async () => { throw new Error('That tab is not available.') })
    r.reg.claim(r.run, 'root', 't1', 'owned')
    await r.reg.whenReady(r.run.id, 'root')
    expect(r.errors).toEqual([{ where: 'tabs.prepare', message: 'That tab is not available.' }])
    expect(r.notices).toContain('notice.tab_prepare_failed')
  })
  it('a host that never answers is still a time-out after 10 s', async () => {
    vi.useFakeTimers()
    try {
      const r = rig(() => new Promise<void>(() => undefined))
      r.reg.claim(r.run, 'root', 't1', 'owned')
      const ready = r.reg.whenReady(r.run.id, 'root')
      await vi.advanceTimersByTimeAsync(10_001)
      await ready
      expect(r.errors).toEqual([{ where: 'tabs.prepare', message: 'prepareAgentTab timed out' }])
    } finally { vi.useRealTimers() }
  })
})
