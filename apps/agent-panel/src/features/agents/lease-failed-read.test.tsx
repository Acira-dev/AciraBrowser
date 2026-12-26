// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (architecture review, an earlier pass): one failed mcp.status read is no answer. It used to stand for "nothing pending": polling stopped and the access card
// said closed while the core still waited for the person. A failed read keeps the card as it was and asks again.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const calls: Array<{ ok: boolean } & Record<string, unknown>> = []
vi.mock('./model', async (importOriginal) => {
  const real = await importOriginal<typeof import('./model')>()
  return { ...real, call: vi.fn(async () => calls.shift() ?? { ok: false, code: 'unavailable', message: 'down' }) }
})
const { LeaseEvent } = await import('./LeaseEvent')

afterEach(() => { cleanup(); vi.useRealTimers(); calls.length = 0 })

describe('the access card when the status read fails', () => {
  it('stays open and asks again; it closes only when a real read says the request is gone', async () => {
    vi.useFakeTimers()
    const pendingNow = { ok: true, enabled: true, running: true, pairings: [], sessions: [], leases: [], pendingLeases: [{ pairingId: 'pair1', client: 'Claude Code', origins: [] }], harnesses: [] }
    const gone = { ...pendingNow, pendingLeases: [] }
    calls.push({ ok: false, code: 'unavailable', message: 'down' }, pendingNow, gone)
    const event = { type: 'lease.requested', seq: 1, runId: 'r1', chatId: 'c1', at: 1, pairingId: 'pair1', client: 'Claude Code', origins: [], allowActions: false } as never
    render(<LeaseEvent event={event} pinned chatId="c1" runId="r1" />)
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByTestId('lease-record'), 'one failed read does not close the card').toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(screen.queryByTestId('lease-record'), 'still pending after the next read').toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(screen.getByTestId('lease-record').getAttribute('data-status')).toBe('closed')
  })
})
