// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (architecture pass, class "an answer acts after its owner was cleaned up"): protected snapshots lock again "when this replay or the panel closes". A replay closed
// while the system check was still up (Touch ID, the password sheet) missed that: its cleanup ran before the yes, and the yes then opened main's window for a replay
// nobody was looking at, so reopening it showed the protected frames without a new check.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ReplayView } from './ReplayView'

const plan = {
  runId: 'run-p', chatId: 'chat-p',
  clock: { startAt: 0, endAt: 2000, durationMs: 2000 },
  tabs: [{ tabId: 'tab-1' }],
  frames: [{ seq: 1, tMs: 0, tabId: 'tab-1', kind: 'pre', protected: { why: 'sensitive', label: 'bank site' } }],
  markers: [],
  steps: [{ eventSeq: 1, tMs: 0, tool: 'act', kind: 'click', tabId: 'tab-1', profile: { profileId: 'p', label: 'A', name: 'Personal', home: true }, summary: 'Clicked "Statements"', delivery: 'done', workerId: 'root' }],
}

let invoke: ReturnType<typeof vi.fn>, answer: (value: unknown) => void
beforeEach(() => {
  invoke = vi.fn((name: string) => {
    if (name === 'replay.get') return Promise.resolve(plan)
    if (name === 'replay.unlock') return new Promise((resolve) => { answer = resolve })   // the system check is up until the test answers
    return Promise.resolve({ ok: true })
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { setIpcForTests(undefined) })
const calls = (name: string) => invoke.mock.calls.filter(([n]) => n === name).length

describe('a replay closed while its unlock check is up', () => {
  it('locks again as soon as the check says yes', async () => {
    const view = render(<ReplayView runId="run-p" />)
    fireEvent.click(await screen.findByTestId('replay-verify'))
    expect(calls('replay.unlock')).toBe(1)
    view.unmount()
    const locksBefore = calls('replay.lock')
    await act(async () => { answer({ ok: true, remainingMs: 300_000 }) })
    expect(calls('replay.lock')).toBe(locksBefore + 1)
    expect(calls('replay.protectedFrame')).toBe(0)
  })

  it('an open replay still opens on a yes (and locks when it closes, as before)', async () => {
    const view = render(<ReplayView runId="run-p" />)
    fireEvent.click(await screen.findByTestId('replay-verify'))
    await act(async () => { answer({ ok: true, remainingMs: 300_000 }) })
    expect(calls('replay.lock')).toBe(0)
    view.unmount()
    expect(calls('replay.lock')).toBe(1)
  })
})
