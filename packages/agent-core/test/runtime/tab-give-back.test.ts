// SPDX-License-Identifier: AGPL-3.0-only
// Letting a tab go waits for the browser. A claim made during such a wait keeps the tab: it is not released or closed from under it.
import { describe, expect, it } from 'vitest'
import type { Run } from '../../src/runtime/run'
import type { TabClaimRec } from '../../src/runtime/tab-registry'
import { makeHarness, scriptedModel, startIdleAgentRun, type Harness } from './helpers'

async function rig() {
  const h = makeHarness({ model: scriptedModel([{ text: 'working', hang: true }]).model })
  const { run } = await startIdleAgentRun(h)
  const tabId = h.host.addTab('https://shop.test/').tabId
  return { h, run, tabId }
}

/** Runs `letting` with the browser slow to turn this tab's pill off, and claims the tab again for a helper during that wait. */
async function claimedAgainDuring(h: Harness, run: Run, tabId: string, letting: () => Promise<unknown>): Promise<TabClaimRec> {
  let open: () => void = () => {}
  const gate = new Promise<void>((resolve) => { open = resolve })
  const indicator = h.host.setWorkingIndicator.bind(h.host)
  let waiting = false
  h.host.setWorkingIndicator = async (id, state) => {
    if (id === tabId && state.mode === 'off') { waiting = true; await gate }
    return indicator(id, state)
  }
  const done = letting()
  await h.waitFor(() => waiting)
  const again = h.rt.tabs.claim(run, 'helper', tabId, 'owned')
  await again.ready
  open()
  await done
  return again
}

function keptByTheNewClaim(h: Harness, tabId: string, again: TabClaimRec): void {
  expect(h.host.released).not.toContain(tabId)
  expect(h.host.closed).not.toContain(tabId)
  expect(h.rt.tabs.claimOf(tabId)).toBe(again)
  expect(h.rt.tabs.idleTabs()).not.toContain(tabId)
}

describe('a tab claimed again while it is being let go', () => {
  it('is not released when given back after a late preparation', async () => {
    const { h, run, tabId } = await rig()
    const old = h.rt.tabs.claim(run, 'root', tabId, 'owned')
    await old.ready
    const internals = h.rt.tabs as unknown as { claims: Map<string, TabClaimRec>; giveBack(r: unknown, t: string, rec: TabClaimRec): Promise<false> }
    internals.claims.delete(tabId) // the claim ended while the browser was still preparing the tab for it
    keptByTheNewClaim(h, tabId, await claimedAgainDuring(h, run, tabId, () => internals.giveBack(run, tabId, old)))
    h.rt.stopAll()
  })

  it('is not released by releaseTab', async () => {
    const { h, run, tabId } = await rig()
    await h.rt.tabs.claim(run, 'root', tabId, 'owned').ready
    keptByTheNewClaim(h, tabId, await claimedAgainDuring(h, run, tabId, () => h.rt.tabs.releaseTab(run, tabId)))
    h.rt.stopAll()
  })

  it('is not released by releaseRun', async () => {
    const { h, run, tabId } = await rig()
    await h.rt.tabs.claim(run, 'root', tabId, 'owned').ready
    keptByTheNewClaim(h, tabId, await claimedAgainDuring(h, run, tabId, () => h.rt.tabs.releaseRun(run)))
    h.rt.stopAll()
  })

  it('is not closed when it was being let go to make room', async () => {
    const { h, run, tabId } = await rig()
    await h.rt.tabs.claim(run, 'root', tabId, 'owned').ready
    const next = h.host.addTab('https://shop.test/next').tabId
    await h.rt.tabs.claim(run, 'root', next, 'owned').ready
    h.rt.tabs.noteWorking(run, 'root', tabId, { looked: true })
    h.rt.tabs.noteWorking(run, 'root', next)
    await new Promise((resolve) => setTimeout(resolve, 20)) // leaving the page turns its pill off: let that finish first
    keptByTheNewClaim(h, tabId, await claimedAgainDuring(h, run, tabId, () => h.rt.tabs.evictOldestRead(run)))
    h.rt.stopAll()
  })
})
