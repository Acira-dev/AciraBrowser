// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FOLLOW2 (founder: "the agent goes from site A to site B in the SAME tab and the line keeps saying A"): the live line is derived from the working
// tab's CURRENT address, which main pushes on every committed navigation of a tab the agent holds (`tab-address`). It used to come from a tab list read
// when the tab became the working tab (and every 4 s), so for a stretch the first site stayed on screen.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, applyTabAddress, refreshTabs, resetTabAddressesForTests } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { LiveMeta } from './StatusLine'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const events: RunEvent[] = [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
  { ...b(3), type: 'tab.working', tabId: 't1', workerId: 'w0' },
  { ...b(4), type: 'tab.claimed', tabId: 't2', profile: HOME, workerId: 'w1', mode: 'owned' },
  { ...b(5), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed bestbuy.com', delivery: 'done', origin: 'https://www.bestbuy.com' } },
]
const tabs = () => [
  { tabId: 't1', profileId: 'p1', url: 'https://www.bestbuy.com/', title: 'Best Buy', visible: false },
  { tabId: 't2', profileId: 'p1', url: 'https://other.example/', title: 'Other', visible: false },
]
const line = () => screen.getByRole('status').textContent ?? ''

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
  resetRunsForTests()
  resetTabAddressesForTests()
  appStore.set(s => ({ ...s, tabs: tabs() }))
  ingestEvents(events)
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const meta = () => render(<LiveMeta run={runsStore.get().runs.r1!} />)

describe('FOLLOW2: the live line follows the working tab\'s current address', () => {
  it('the SAME tab goes from site A to site B: the line moves with it, with no new tab event', () => {
    meta()
    expect(line()).toMatch(/Working on bestbuy.com/)
    act(() => applyTabAddress('t1', 'https://www.ebay.com/itm/1', 'eBay'))
    expect(line()).toMatch(/Working on ebay.com/)
    expect(line()).not.toMatch(/bestbuy/)
  })

  it('a navigation in a tab that is NOT the working tab leaves the line where it is', () => {
    meta()
    act(() => applyTabAddress('t2', 'https://www.ebay.com/', 'eBay'))
    expect(line()).toMatch(/Working on bestbuy.com/)
    expect(appStore.get().tabs.find(t => t.tabId === 't2')!.url).toBe('https://www.ebay.com/')
  })

  it('a redirect chain ends on the final site', () => {
    meta()
    act(() => applyTabAddress('t1', 'https://track.example/r?to=1', 'Redirecting'))
    act(() => applyTabAddress('t1', 'https://login.example/step', 'Sign in'))
    act(() => applyTabAddress('t1', 'https://www.ebay.com/final', 'eBay'))
    expect(line()).toMatch(/Working on ebay.com/)
  })

  it('an in-page #hash change does not change the list at all (no flicker, no render)', () => {
    meta()
    const before = appStore.get().tabs
    act(() => applyTabAddress('t1', 'https://www.bestbuy.com/#reviews', 'Best Buy'))
    expect(appStore.get().tabs).toBe(before)
    expect(line()).toMatch(/Working on bestbuy.com/)
  })

  it('a title that settles after the address changes only the title, not the site on the line', () => {
    meta()
    act(() => applyTabAddress('t1', 'https://www.bestbuy.com/', 'Best Buy: TVs'))
    expect(appStore.get().tabs[0]!.title).toBe('Best Buy: TVs')
    expect(line()).toMatch(/Working on bestbuy.com/)
  })

  it('a tab list read that was already in flight when the move committed cannot put the old address back', async () => {
    let release: (v: unknown) => void = () => undefined
    const stale = new Promise(r => { release = r })
    setIpcForTests({ invoke: vi.fn(async () => { await stale; return tabs() /* the host read it before the page committed */ }) as never })
    meta()
    const reading = refreshTabs()
    act(() => applyTabAddress('t1', 'https://www.ebay.com/', 'eBay'))
    release(undefined)
    await act(async () => { await reading })
    expect(line()).toMatch(/Working on ebay.com/)
  })

  it('a read that started AFTER the move is the truth again (the page was sent back to site A)', async () => {
    meta()
    act(() => applyTabAddress('t1', 'https://www.ebay.com/', 'eBay'))
    setIpcForTests({ invoke: vi.fn(async () => tabs()) as never })
    await act(async () => { await refreshTabs() })
    expect(line()).toMatch(/Working on bestbuy.com/)
  })
})
