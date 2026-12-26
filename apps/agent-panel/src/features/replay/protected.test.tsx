// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RP-2 (17 Nov 2026): protected snapshots of sensitive sites. In place and in order as a locked placeholder; one verification opens them for main's window;
// failed / cancelled shows nothing; they lock again at the end of the window, on "Lock now" and when the replay closes; the evidence choice is offered.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ReplayView } from './ReplayView'

const plan = {
  runId: 'run-p', chatId: 'chat-p',
  clock: { startAt: 0, endAt: 4000, durationMs: 4000 },
  tabs: [{ tabId: 'tab-1' }],
  frames: [
    { seq: 1, tMs: 0, tabId: 'tab-1', kind: 'pre', protected: { why: 'sensitive', label: 'bank site' } },
    { seq: 2, tMs: 2000, tabId: 'tab-1', kind: 'tick', protected: { why: 'sensitive', label: 'bank site' } },
  ],
  markers: [],
  steps: [{ eventSeq: 1, tMs: 0, tool: 'act', kind: 'click', tabId: 'tab-1', profile: { profileId: 'p', label: 'A', name: 'Personal', home: true }, summary: 'Clicked "Statements"', delivery: 'done', workerId: 'root' }],
}

let invoke: ReturnType<typeof vi.fn>
let unlock: { ok: boolean; remainingMs?: number; message?: string; code?: string }
const PIC = 'data:image/jpeg;base64,AAAA'
beforeEach(() => {
  unlock = { ok: true, remainingMs: 300_000 }
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'replay.get') return plan
    if (name === 'replay.unlock') return unlock
    if (name === 'replay.protectedFrame') return { ok: true, src: `${PIC}${payload.seq}` }
    if (name === 'replay.lock') return { ok: true }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined) })

describe('protected snapshots in the replay', () => {
  it('shows a locked placeholder in place (no picture, nothing fetched) with the site kind', async () => {
    render(<ReplayView runId="run-p" />)
    const locked = await screen.findByTestId('replay-locked')
    // R101 W-REC (founder Y): the Sensitive tile at full size: the lock, "Sensitive", the sentence, the site kind, the Unlock button
    expect(locked).toHaveTextContent('Sensitive')
    expect(locked).toHaveTextContent('Sensitive page. Unlock to watch.')
    expect(locked).toHaveTextContent('bank site')
    expect(within(locked).getByTestId('replay-verify')).toHaveTextContent('Unlock to watch')
    expect(document.querySelector('img.rp-frame')).toBeNull()
    expect(invoke.mock.calls.some(([n]) => n === 'replay.protectedFrame')).toBe(false)
    expect(screen.getAllByText('Clicked "Statements"').length).toBeGreaterThan(0) // the step is still there, in order
    // one clock: the core said 4 s, but the last thing shown (the second protected frame) is at 0:02, so the scrubber says 0:02 too
    expect(document.querySelector('.rp-clock')?.textContent).toBe('0:00 / 0:02')
    expect(locked).toHaveTextContent('Before the action · 0:00')
  })

  it('a failed or cancelled verification shows nothing', async () => {
    unlock = { ok: false, code: 'cancelled', message: 'Verification was cancelled, so nothing was shown.' }
    render(<ReplayView runId="run-p" />)
    fireEvent.click(await screen.findByTestId('replay-verify'))
    expect(await screen.findByTestId('replay-verify-error')).toHaveTextContent('cancelled')
    expect(screen.getByTestId('replay-locked')).toBeInTheDocument()
    expect(document.querySelector('img.rp-frame')).toBeNull()
    expect(invoke.mock.calls.some(([n]) => n === 'replay.protectedFrame')).toBe(false)
  })

  it('one verification opens the pictures; they lock again at the end of the window and when the replay closes', async () => {
    unlock = { ok: true, remainingMs: 3000 }
    const view = render(<ReplayView runId="run-p" />)
    fireEvent.click(await screen.findByTestId('replay-verify'))
    await waitFor(() => expect(document.querySelector('img.rp-frame')?.getAttribute('src')).toBe(`${PIC}1`))
    expect(invoke).toHaveBeenCalledWith('replay.unlock', { runId: 'run-p' })
    expect(screen.getByTestId('replay-unlocked')).toHaveTextContent('Sensitive pages are unlocked for')
    // the window ends (main's remainingMs): back to the placeholder, pictures dropped
    await act(async () => { await new Promise((r) => setTimeout(r, 4200)) })
    expect(screen.getByTestId('replay-locked')).toBeInTheDocument()
    expect(document.querySelector('img.rp-frame')).toBeNull()
    // verify again, then close the replay: main is told to lock at once
    unlock = { ok: true, remainingMs: 300_000 }
    fireEvent.click(screen.getByTestId('replay-verify'))
    await waitFor(() => expect(document.querySelector('img.rp-frame')).not.toBeNull())
    invoke.mockClear()
    view.unmount()
    expect(invoke).toHaveBeenCalledWith('replay.lock')
  }, 10_000)

  it('"Lock now" locks at once', async () => {
    render(<ReplayView runId="run-p" />)
    fireEvent.click(await screen.findByTestId('replay-verify'))
    await waitFor(() => expect(document.querySelector('img.rp-frame')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Lock now' }))
    expect(screen.getByTestId('replay-locked')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('replay.lock')
  })

  it('Save evidence offers to leave protected screenshots out or verify and include them', async () => {
    render(<ReplayView runId="run-p" />)
    await screen.findByTestId('replay-locked')
    fireEvent.click(screen.getByRole('button', { name: 'Save evidence' }))
    const ask = screen.getByTestId('replay-export-ask')
    expect(ask).toHaveTextContent('2 protected screenshots')
    fireEvent.click(screen.getByRole('button', { name: 'Verify and include them' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('audit.export', { runId: 'run-p', format: 'html', includeProtected: true }))
  })
})
