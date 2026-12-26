// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 REPM (Part A): in a chat of several runs every run that has a recording has its own "Watch replay" under its own answer (not only the newest), a run with no recording shows none,
// and the chat-wide question is ONE light recordings.list, not a replay plan per run.
import { render, screen, waitFor, within, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { forgetRecorded } from '../features/replay/useRecorded'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ResultFooter } from './RunBlock'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const ev = (runId: string, seq: number) => ({ runId, chatId: 'c1', seq, at: 10_000 + seq * 1000 })
const receipt = (steps: number) => ({ durationMs: 5000, steps, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0 as const, sentWithoutOk: 0 as const, unknownOutcomes: 0 })
const run = (runId: string, steps: number): RunEvent[] => [
  { ...ev(runId, 1), type: 'run.state', state: 'running' } as RunEvent,
  { ...ev(runId, 2), type: 'receipt', receipt: receipt(steps) } as RunEvent,
  { ...ev(runId, 3), type: 'run.state', state: 'done' } as RunEvent,
]

describe('Watch replay is under every answer that has a recording', () => {
  let calls: string[]
  beforeEach(() => {
    resetRunsForTests(); forgetRecorded('r1'); forgetRecorded('r2'); forgetRecorded('r3')
    calls = []
    setRegistryForTests(buildRegistry({ f: { feature: { ReplayView: () => null } } }))
    setIpcForTests({
      invoke: vi.fn(async (name: string, payload?: { runId?: string }) => {
        calls.push(name)
        if (name === 'recordings.list') return { ok: true, recordings: [{ runId: 'r1', frames: 6 }, { runId: 'r2', frames: 3 }] }
        if (name === 'replay.get') return { runId: payload?.runId, chatId: 'c1', clock: { startAt: 0, endAt: 0, durationMs: 0 }, tabs: [], frames: [], markers: [], steps: [] }
        return { ok: true }
      }) as never,
    })
    // a chat of three runs: a task with page steps, a second task, then a rule change with no page step
    ingestEvents([...run('r1', 6), ...run('r2', 3), ...run('r3', 0)])
  })
  afterEach(() => { cleanup(); setIpcForTests(undefined) })

  it('runs 1 and 2 (older) each have the button; run 3 (no page step) has none and is never asked', async () => {
    const view = render(<div>
      <section data-testid="t1"><ResultFooter runId="r1" answer="One" isLast={false} /></section>
      <section data-testid="t2"><ResultFooter runId="r2" answer="Two" isLast={false} /></section>
      <section data-testid="t3"><ResultFooter runId="r3" answer="Three" isLast /></section>
    </div>)
    await waitFor(() => expect(within(view.getByTestId('t1')).getByRole('button', { name: /Watch replay/ })).toBeInTheDocument())
    await waitFor(() => expect(within(view.getByTestId('t2')).getByRole('button', { name: /Watch replay/ })).toBeInTheDocument())
    expect(within(view.getByTestId('t3')).queryByRole('button', { name: /Watch replay/ })).toBeNull()
    expect(screen.getAllByRole('button', { name: /Watch replay/ })).toHaveLength(2)
    // one light question for the whole chat, never a plan per older run
    expect(calls.filter((n) => n === 'recordings.list')).toHaveLength(1)
    expect(calls).not.toContain('replay.get')
  })

  it('a follow-up with no page step that still holds a recorded picture (the open page of the chat, re-adopted) has the button too', async () => {
    setIpcForTests({ invoke: vi.fn(async (name: string) => (name === 'recordings.list' ? { ok: true, recordings: [{ runId: 'r3', frames: 1 }] } : { ok: true })) as never })
    forgetRecorded('r3')
    const view = render(<ResultFooter runId="r3" answer="Three" isLast />)
    await waitFor(() => expect(view.getByRole('button', { name: /Watch replay/ })).toBeInTheDocument())
  })

  it('an older run whose pictures were deleted shows no dead button', async () => {
    const view = render(<div>
      <section data-testid="t1"><ResultFooter runId="r1" answer="One" isLast={false} /></section>
      <section data-testid="t3"><ResultFooter runId="r3" answer="Three" isLast={false} /></section>
    </div>)
    await waitFor(() => expect(within(view.getByTestId('t1')).getByRole('button', { name: /Watch replay/ })).toBeInTheDocument())
    forgetRecorded('r1')
    expect(within(view.getByTestId('t3')).queryByRole('button', { name: /Watch replay/ })).toBeNull()
  })
})
