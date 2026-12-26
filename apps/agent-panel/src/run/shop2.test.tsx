// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SHOP2 in the panel (real app REAL37): (1) a site's refusal is an OFFER, not a pause: a run that goes on with other sources never reads "paused" or "waiting for you" (the card only appears when the model really
// has nothing else to do); (2) that card says so in ONE sentence and has a way to finish without the site ("Answer without <site>"), which is the declined hand-back (nothing is lifted).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { StatusLine } from './StatusLine'
import { ARM_MS } from '../approvals/arming'

/** past the 300 ms in which a card's answers are inert (approvals/arming.ts) */
const arms = () => act(async () => { await new Promise(r => setTimeout(r, ARM_MS + 40)) })

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const invoke = vi.fn(async () => ({ ok: true }))

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: invoke as never })
  invoke.mockClear()
  resetRunsForTests()
  appStore.set((s) => ({ ...s, tabs: [{ tabId: 't1', profileId: 'p1', url: 'https://shop.example/ip/1', title: 'Shop', visible: false }] }))
})
afterEach(() => {
  setIpcForTests(undefined)
  setRegistryForTests(undefined)
})

const base = (): RunEvent[] => [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
  { ...b(3), type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site: 'shop.example', why: 'status', button: true } },
] as RunEvent[]

describe('SHOP2: the offer is no pause', () => {
  it('a refusal the run goes on from is a working run: no "paused", no "waiting for you", no hand-over card', () => {
    ingestEvents(base())
    const { container } = render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(container.textContent ?? '').not.toMatch(/paused|waiting for you|take care of something/i)
    expect(screen.queryByTestId('answer-without')).toBeNull()
  })
})

describe('SHOP2: nothing else is left to do', () => {
  const ask = (): RunEvent[] => [...base(), { ...b(4), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason: 'other', refused: 'shop.example' } as RunEvent]

  it('says so in one sentence and offers to finish without the site', () => {
    ingestEvents(ask())
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.getByRole('status').querySelector('.ac-title')).toHaveTextContent('shop.example won’t let the agent in, and nothing else is left to do')
    expect(screen.getByRole('status').querySelector('.ac-line')).toHaveTextContent('Do its check yourself and give it back, or finish without it.')
    expect(screen.getByTestId('answer-without')).toHaveTextContent('Answer without shop.example')
  })

  it('"Answer without" is the declined hand-back for that tab (the trusted channel lifts nothing on a decline)', async () => {
    ingestEvents(ask())
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    await arms()
    fireEvent.click(screen.getByTestId('answer-without'))
    expect(invoke).toHaveBeenCalledWith('takeover.handback', { runId: 'r1', tabId: 't1', declined: true })
  })

  it('a hand-over for anything else keeps its own words and has no such button', () => {
    ingestEvents([...base(), { ...b(4), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason: 'login' } as RunEvent])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.queryByTestId('answer-without')).toBeNull()
    expect(screen.getByRole('status').textContent ?? '').toMatch(/sign in/)
  })
})
