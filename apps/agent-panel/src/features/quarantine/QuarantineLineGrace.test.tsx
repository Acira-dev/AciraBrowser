// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13 (the real-AI tester, live61, three helpers: the work block grew 28 px and shrank 28 px again 10 ms later, about thirty times in one task; flick-probe log: li.ap-step--custom 20 px new / gone, div.ap-q q-progress -20,
// the recent list +/-8 px). Most page checks are over in about 10 ms; each one drew the live pill (20 px + the list's 8 px gap) for those 10 ms. A check shows its pill only after CHECK_SHOW_MS; a quicker one is never drawn.
import type { ProfileRef, RunEvent, Trigger } from '@contracts'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { CHECK_SHOW_MS, QuarantineOpened } from './QuarantineLine'

const HOME: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true }
const base = { runId: 'r1', chatId: 'c1' }
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0)
const opened = (seq: number, caseId = 'case-1', stage: 'evidence' | 'destination' | 'rules' = 'evidence', at = NOW): Extract<RunEvent, { type: 'quarantine.opened' }> => ({ ...base, at, seq, type: 'quarantine.opened', caseId, workerId: 'w0', profile: HOME, triggers: ['unknown_action'] as Trigger[], stage })
const decided = (seq: number, caseId = 'case-1'): RunEvent => ({ ...base, at: NOW, seq, type: 'quarantine.decided', summary: { caseId, workerId: 'w0', profile: HOME, triggers: ['unknown_action'] as Trigger[], decision: { outcome: 'allow', ruleIds: ['A3'], tpl: 'a3.benign_control', caseId }, decidedBy: 'engine', latencyMs: 9 } } as RunEvent)

beforeEach(() => { resetRunsForTests(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('DSNB13: the pill of a page check is drawn only if the check takes a while', () => {
  it('nothing is drawn while the check is young; the pill comes once it has run CHECK_SHOW_MS', () => {
    ingestEvents([opened(1)])
    const { container } = render(<QuarantineOpened event={opened(1)} chatId="c1" runId="r1" />)
    expect(container).toBeEmptyDOMElement()
    act(() => { vi.advanceTimersByTime(CHECK_SHOW_MS - 50) })
    expect(screen.queryByTestId('q-progress')).toBeNull()
    act(() => { vi.advanceTimersByTime(100) })
    expect(screen.getByTestId('q-progress')).toBeInTheDocument()
  })

  it('a check that is decided 10 ms later (the real rhythm) never draws anything: no row, no gap, no flicker', () => {
    ingestEvents([opened(1)])
    const { container } = render(<QuarantineOpened event={opened(1)} chatId="c1" runId="r1" />)
    act(() => { vi.advanceTimersByTime(10) })
    act(() => { ingestEvents([decided(2)]) })
    act(() => { vi.advanceTimersByTime(CHECK_SHOW_MS * 3) })
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByTestId('q-progress')).toBeNull()
  })

  it('the 600 ms run ONCE, from the check\'s own first opened event: a later stage does not restart them', () => {
    ingestEvents([opened(1, 'case-1', 'evidence')])
    act(() => { vi.advanceTimersByTime(450) })
    ingestEvents([opened(2, 'case-1', 'destination')]) // a new stage: a new event and a new row, mounted 450 ms into the check
    const { container } = render(<QuarantineOpened event={opened(2, 'case-1', 'destination')} chatId="c1" runId="r1" />)
    expect(container).toBeEmptyDOMElement()
    act(() => { vi.advanceTimersByTime(160) }) // 610 ms after the FIRST event, 160 ms after this row mounted
    expect(screen.getByTestId('q-progress')).toBeInTheDocument()
  })

  it('a panel opened (or reloaded) while a check has been running for longer shows its pill at once', () => {
    ingestEvents([opened(1, 'case-1', 'evidence', NOW - 5000)])
    render(<QuarantineOpened event={opened(1, 'case-1', 'evidence', NOW - 5000)} chatId="c1" runId="r1" />)
    expect(screen.getByTestId('q-progress')).toBeInTheDocument()
  })

  it('the grace is short enough that a slow check is still said to be running', () => {
    expect(CHECK_SHOW_MS).toBeLessThanOrEqual(1000)
  })
})
