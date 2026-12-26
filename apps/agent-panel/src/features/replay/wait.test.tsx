// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// A 20 s approval wait in the replay: one "Waited for your decision · 0:20 · Deny" row, the playback does not sit through it (the display clock caps it),
// and the step after the Deny is listed after it.
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { buildTimeline, MAX_IDLE_MS, normalizePlan } from './plan'
import { ReplayView } from './ReplayView'

const profile = { profileId: 'p', label: 'A', name: 'Personal', home: true }
const plan = {
  runId: 'run-w', chatId: 'chat-w',
  clock: { startAt: 0, endAt: 24_000, durationMs: 24_000 },
  tabs: [{ tabId: 't1' }],
  frames: [{ seq: 1, tMs: 0, tabId: 't1', kind: 'tick' }, { seq: 2, tMs: 1500, tabId: 't1', kind: 'pre' }, { seq: 3, tMs: 22_000, tabId: 't1', kind: 'tick' }, { seq: 4, tMs: 23_500, tabId: 't1', kind: 'post' }],
  markers: [{ id: 'w3', tMs: 1500, kind: 'wait', severity: 'block', tpl: 'replay.wait', values: { what: 'approval', ms: 20_500, choice: 'deny' }, eventSeq: 3, frameSeq: 2 }],
  steps: [
    { eventSeq: 1, tMs: 1000, tool: 'snapshot', kind: 'snapshot', tabId: 't1', profile, summary: 'Looked at the page', delivery: 'done', workerId: 'root' },
    { eventSeq: 7, tMs: 23_000, tool: 'act', kind: 'click', tabId: 't1', profile, summary: 'Clicked Cancel', delivery: 'done', workerId: 'root' },
  ],
}

beforeEach(() => setIpcForTests({ available: true, invoke: vi.fn(async (name: string) => (name === 'replay.get' ? plan : { ok: true })) as unknown as IpcClient['invoke'] }))
afterEach(() => setIpcForTests(undefined))

describe('a wait in the replay', () => {
  it('is one row with how long it was and the answer, between the step before and the step after', async () => {
    render(<ReplayView runId="run-w" />)
    const row = await screen.findByText('You said no before another sensitive step · waited 0:20')
    const rows = [...document.querySelectorAll('.rp-steps li')].map((li) => li.textContent ?? '')
    const at = rows.findIndex((t) => t.includes('You said no before'))
    expect(row).toBeTruthy()
    expect(rows[at - 1]).toContain('Looked at the page')
    expect(rows[at + 1]).toContain('Clicked Cancel')
  })
  it('the playback does not sit through it: the 20 s wait plays as at most MAX_IDLE_MS', () => {
    const t = buildTimeline(normalizePlan(plan)!)
    expect(t.totalDisplayMs).toBeLessThan(24_000 - 20_000 + 3 * MAX_IDLE_MS)
  })
})
