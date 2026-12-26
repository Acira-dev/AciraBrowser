// SPDX-License-Identifier: AGPL-3.0-only
// Getting a tab ready takes a moment. A tab that left the task meanwhile, or a task that was stopped meanwhile, gets nothing afterwards: no light on the page, no recording,
// no "claimed" line, and no tab is taken for a task that was stopped while it was starting.

import { afterEach, describe, expect, it } from 'vitest'
import { fakeAgentFactory, FakeHost, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
})

class SlowHost extends FakeHost {
  gate: Promise<void> | undefined
  override async prepareAgentTab(tabId: string, runId: string) {
    await this.gate
    await super.prepareAgentTab(tabId, runId)
  }
}

describe('after the wait, the claim and the task are checked again', () => {
  for (const how of ['the tab was let go', 'the task was stopped'] as const) {
    it(`${how} while the tab was being prepared`, async () => {
      const host = new SlowHost()
      const h = makeHarness({ agent: idleAgent(), host })
      harnesses.push(h)
      const { run } = await startIdleAgentRun(h)
      const tab = host.addTab('https://shop.test/', { active: false })
      let open!: () => void
      host.gate = new Promise<void>((resolve) => (open = resolve))
      const rec = h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
      if (how === 'the tab was let go') await h.rt.tabs.releaseTab(run, tab.tabId)
      else {
        h.rt.stop(run.id)
        await h.waitFor(() => h.rt.getRun(run.id)?.state === 'stopped', 4000)
      }
      const lightsBefore = host.indicators.filter((i) => i.tabId === tab.tabId && i.mode === 'working').length
      const releasedBefore = host.released.filter((t) => t === tab.tabId).length
      open()
      expect(await rec.ready).toBe(false)
      expect(host.indicators.filter((i) => i.tabId === tab.tabId && i.mode === 'working')).toHaveLength(lightsBefore)
      expect(h.eventsOf('tab.claimed', run.id).filter((e) => (e as { tabId?: string }).tabId === tab.tabId)).toHaveLength(0)
      expect(h.rt.tabs.claimOf(tab.tabId)).toBeUndefined()
      // what the browser prepared after the release is given back
      expect(host.released.filter((t) => t === tab.tabId).length).toBeGreaterThan(releasedBefore)
    })
  }

  it('a task stopped while it was starting takes no tab', async () => {
    const host = new FakeHost()
    const mine = host.addTab('https://shop.test/cart', { active: true })
    let h!: Harness
    h = makeHarness({ agent: idleAgent(), host, overrides: { hooks: { runStarted: async () => { h.rt.stopAll() } } as never } })
    harnesses.push(h)
    const { runId } = await h.rt.send({ chatId: 'chat-1', text: 'check my cart' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.rt.tabs.claimOf(mine.tabId)).toBeUndefined()
    expect(h.rt.tabs.tabsOf(runId)).toHaveLength(0)
    expect(host.prepared).not.toContain(mine.tabId)
  })
})
