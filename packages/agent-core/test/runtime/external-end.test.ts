// SPDX-License-Identifier: AGPL-3.0-only
// When an outside agent's session ends, nothing of it may start from that moment on, not only once the end has been tidied up (which waits for the browser).

import { afterEach, describe, expect, it } from 'vitest'
import { type Harness, makeHarness, startExternal } from './helpers'

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
})

describe('the end of an outside session', () => {
  it('is in force at once: the old turn cannot execute, its signal is aborted and a call sent just after is not run', async () => {
    const h = makeHarness()
    harnesses.push(h)
    const handle = await startExternal(h)
    const run = h.runObj(handle.runId)
    const tab = h.host.addTab('https://shop.test/', { active: false })
    h.rt.tabs.claim(run, 'root', tab.tabId, 'owned')
    await h.rt.tabs.whenReady(run.id, 'root')
    h.world.elements.set('search', { role: 'button', name: 'Search', backendNodeId: 1 })
    const epoch = run.epoch
    const ending = handle.end('done')
    expect(run.canExecute(epoch)).toBe(false)
    expect(run.abort.signal.aborted).toBe(true)
    const late = await handle.dispatch({ tool: 'act', args: { tab: tab.tabId, kind: 'click', ref: 'search' } })
    expect(late.ok).toBe(false)
    expect(h.world.ran('act')).toHaveLength(0)
    await ending
    expect(h.rt.getRun(handle.runId)?.state).toBe('done')
  })
})
