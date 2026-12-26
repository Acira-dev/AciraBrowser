// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// CALM (R101): a plain read of a web page used to show "Blocked: this action tried to send data to a new site, 5 times" with Why / Details / Let it through this once, although the model did
// nothing: the PAGE loaded its pictures from other hosts. Requests a page made, blocked for the shape of the page's own data only, are marked `routine` by the engine; the thread says
// them ONCE, quietly. What is not routine (a card, a key, text of the task, a tripwire) keeps its visible block line, and the Activity drawer keeps every case in full.
import type { ProfileRef, QuarantineCaseSummary, RunEvent, Trigger } from '@contracts'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { QuarantineDecided } from './QuarantineLine'

const HOME: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true }
const base = { runId: 'r1', chatId: 'c1', at: 1 }
const blocked = (caseId: string, routine: boolean, ruleIds = ['B5']): QuarantineCaseSummary => ({
  caseId, workerId: 'w0', profile: HOME, triggers: ['new_origin_egress'] as Trigger[],
  decision: { outcome: 'block', ruleIds, tpl: 'b5.exfil_shape', caseId }, decidedBy: 'engine', latencyMs: 5, ...(routine ? { routine: true } : {}),
})
const decided = (seq: number, s: QuarantineCaseSummary): Extract<RunEvent, { type: 'quarantine.decided' }> => ({ ...base, seq, type: 'quarantine.decided', summary: s })

beforeEach(() => resetRunsForTests())
afterEach(() => cleanup())

describe('CALM: requests the page itself made are one quiet line, not an alarm repeated', () => {
  it('five routine blocks of a run: ONE muted line with the count, no "Blocked", no Why / Let it through, the repeats draw nothing', () => {
    const events = [1, 2, 3, 4, 5].map((i) => decided(i, blocked(`case-${i}`, true)))
    ingestEvents(events)
    const { container } = render(<>{events.map((e) => <QuarantineDecided key={e.seq} event={e} chatId="c1" runId="r1" runState="running" />)}</>)
    const lines = screen.getAllByTestId('q-routine')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toHaveTextContent('Skipped 5 requests the page made to send its own data to other sites.')
    expect(lines[0]).toHaveAttribute('data-tone', 'quiet')
    expect(container.textContent).not.toMatch(/Blocked/)
    expect(screen.queryByText('Why')).toBeNull()
    expect(screen.queryByText('Let it through this once')).toBeNull()
    expect(screen.queryByTestId('q-line')).toBeNull()
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument()
  })

  it('one routine block says "1 request"', () => {
    const e = decided(1, blocked('case-1', true))
    ingestEvents([e])
    render(<QuarantineDecided event={e} chatId="c1" runId="r1" runState="done" />)
    expect(screen.getByTestId('q-routine')).toHaveTextContent('Skipped 1 request the page made to send its own data to other sites.')
  })

  it('NEG: a block that is not marked routine (a card, a key, text of the task, a tripwire) keeps the visible block line with its links', () => {
    const e = decided(1, blocked('case-1', false))
    ingestEvents([e])
    render(<QuarantineDecided event={e} chatId="c1" runId="r1" runState="running" />)
    expect(screen.queryByTestId('q-routine')).toBeNull()
    expect(screen.getByTestId('q-line')).toHaveAttribute('data-tone', 'blocked')
    expect(screen.getByTestId('q-line')).toHaveTextContent(/Blocked: this action tried to send data to a new site/)
    expect(screen.getByRole('button', { name: 'Why' })).toBeInTheDocument()
  })

  it('NEG: a routine mark never hides a case the engine decided to ask about or that the person stopped (only a block is quiet)', () => {
    const asked: QuarantineCaseSummary = { ...blocked('case-2', true), decision: { outcome: 'ask_user', ruleIds: ['C1'], tpl: 'c1.facts_conflict', caseId: 'case-2' } }
    const e = decided(1, asked)
    ingestEvents([e])
    render(<QuarantineDecided event={e} chatId="c1" runId="r1" runState="running" />)
    expect(screen.queryByTestId('q-routine')).toBeNull()
  })

  it('the Activity drawer keeps every case in full: the same event drawn there is the full block line', () => {
    const e = decided(1, blocked('case-1', true))
    ingestEvents([e])
    render(<QuarantineDecided event={e} chatId="c1" runId="r1" runState="done" activity />)
    expect(screen.queryByTestId('q-routine')).toBeNull()
    expect(screen.getByTestId('q-line')).toHaveAttribute('data-tone', 'blocked')
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument()
  })
})
