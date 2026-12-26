// SPDX-License-Identifier: AGPL-3.0-only
// CREDIT13: a chat-only turn (its start was refused for no credits left) has NO guard task. `Dispatcher.dispatch` is the one place every tool call passes (dispatchFor, workers and sub-runs, MCP and connector tools, the vault
// fill all end in it; `tool.run` is called nowhere else, see the header of dispatcher.ts), and its first lines refuse a chat-only run. This proves the stop directly: nothing reaches the browser, the decision client or the ledger.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idle = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })

describe('CREDIT13: Dispatcher.dispatch refuses every call of a chat-only run', () => {
  it('navigation, click, type, download, upload, an internal tool and a worker call: ok:false / not_sent; nothing decided, nothing run, the run aborted, ONE notice', async () => {
    const h = makeHarness({ agent: idle() }); hs.push(h)
    const { run } = await startIdleAgentRun(h)
    const tab = h.host.addTab('https://shop.test/cart', { active: false })
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    h.world.elements.set('buy', { role: 'button', name: 'Buy now', backendNodeId: 2 })
    const verdict = vi.spyOn(h.rt.dispatcher, 'stepVerdict')
    const ranBefore = JSON.stringify(h.world)
    run.chatOnly = true
    const calls: Array<[string, unknown, boolean?, string?]> = [
      ['tabs', { action: 'open', url: 'https://example.com/' }], ['navigate', { url: 'https://example.com/' }], ['act', { tab: tab.tabId, kind: 'click', ref: 'buy' }],
      ['act', { tab: tab.tabId, kind: 'type', ref: 'buy', text: 'x' }], ['download', { url: 'https://example.com/a.zip' }], ['upload', { path: 'C:/x.txt' }],
      ['snapshot', { tab: tab.tabId }, true], ['act', { tab: tab.tabId, kind: 'click', ref: 'buy' }, false, 'worker-2'],
    ]
    for (const [tool, args, internal, workerId] of calls) {
      const res = await h.rt.dispatcher.dispatch(run, { tool, args, workerId: workerId ?? 'root', signal: new AbortController().signal, ...(internal ? { internal: true } : {}) } as never)
      expect(res.ok, tool).toBe(false)
      expect(res.delivery, tool).toBe('not_sent')
    }
    expect(verdict).not.toHaveBeenCalled()
    expect(h.world.ran('tabs').length + h.world.ran('act').length + h.world.ran('snapshot').length).toBe(0)
    expect(JSON.stringify(h.world)).toBe(ranBefore)
    expect(run.abort.signal.aborted).toBe(true)
    expect(h.events.filter((e) => e.type === 'notice' && (e as { tpl?: string }).tpl === 'notice.run_failed')).toHaveLength(1)
    expect(h.steps(run.id)).toHaveLength(0)
  })
})
