// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The parts the box and the plan share (the design of 21 Dec 2026): the choice of three, the task's line of steps, and the place the plan is drawn in.
import { Seg } from '@browser/features/agent-ui/Parts'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPlanPlace, useBoxOver, useIsOver, usePlanPlace } from './boxState'
import { setIpcForTests } from '../ipc/client'
import { ProgressBar, takeOverNow } from './workRow'

afterEach(() => { cleanup(); act(() => setPlanPlace(null)) })
const OPTIONS = [{ id: 'allow', name: 'Allow', locked: true }, { id: 'ask', name: 'Ask' }, { id: 'block', name: 'Block' }] as const

describe('the choice of three', () => {
  it('by keyboard: one stop, the arrows choose the next one that can be chosen and never a locked one', () => {
    const pick = vi.fn()
    render(<Seg value="ask" options={OPTIONS} onPick={pick} label="Pay" />)
    expect(screen.getAllByRole('radio').filter(n => n.tabIndex === 0)).toEqual([screen.getByRole('radio', { name: 'Ask' })])
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Ask' }), { key: 'ArrowLeft' })
    expect(pick).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Ask' }), { key: 'ArrowRight' })
    expect(pick.mock.calls).toEqual([['block']])
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Block' }))
  })
  it('a press on a lock says why and chooses nothing', () => {
    const pick = vi.fn(), why = vi.fn()
    render(<Seg value="ask" options={OPTIONS} onPick={pick} onLocked={why} label="Pay" />)
    fireEvent.click(screen.getByRole('radio', { name: 'Allow' }))
    expect(pick).not.toHaveBeenCalled(); expect(why).toHaveBeenCalledTimes(1)
  })
})

describe('the task\'s line of steps', () => {
  it('is the task\'s own checklist: a part per step, how many are done, and the words of the one it is on', () => {
    render(<ProgressBar items={[{ text: 'Open the shop', status: 'done' }, { text: 'Find the steak', status: 'in_progress' }, { text: 'Add it', status: 'pending' }]} />)
    const bar = screen.getByRole('progressbar')
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax'), bar.getAttribute('aria-valuetext')]).toEqual(['1', '3', 'Find the steak'])
    expect([...bar.children].map(n => n.getAttribute('data-status'))).toEqual(['done', 'in_progress', 'pending'])
  })
})

describe('what the thread and the box share', () => {
  it('the plan is told its place in the box, and when it has none; the chat steps back only while something is open inside it', () => {
    const Probe = () => <p>{usePlanPlace() ? 'in the box' : 'where it is'} {useIsOver() ? 'behind' : 'in front'}</p>
    const Plan = ({ open }: { open: boolean }) => { useBoxOver(open); return null }
    const { rerender } = render(<><Probe /><Plan open={false} /></>)
    expect(screen.getByText('where it is in front')).toBeTruthy()
    act(() => setPlanPlace(document.createElement('div'))); rerender(<><Probe /><Plan open /></>)
    expect(screen.getByText('in the box behind')).toBeTruthy()
    rerender(<Probe />)
    expect(screen.getByText('in the box in front')).toBeTruthy()
  })
})

describe('Take over', () => {
  it('starts the takeover and then brings the tab to the front, also when the takeover channel is not there yet', async () => {
    for (const missing of [false, true]) {
      const invoke = vi.fn(async (name: string) => { if (missing && name === 'takeover.start') throw new Error('Channel not allowed'); return { ok: true } })
      setIpcForTests({ invoke } as never)
      takeOverNow('r1', 't1'); await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(invoke.mock.calls.filter(c => c[0] !== 'settings.set')).toEqual([['takeover.start', { runId: 'r1', tabId: 't1' }], ['tabs.activate', { tabId: 't1' }]])
    }
    setIpcForTests(undefined)
  })
})
