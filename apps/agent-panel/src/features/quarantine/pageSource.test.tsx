// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX18 item 2 (RULED 10 Dec 2026 by the team). Seen on BBC News (E2E4): nothing the agent did was refused (the receipt says blocked 0), yet the run's details said "Blocked: this action tried to send data to a new
// site · 74 times [Why] [Details] [Let it through this once]". Those were the PAGE's own requests to other sites, held and dropped by the sentinel. The wording follows the event's `source` (FIX14): only
// `source: 'agent'` says "Blocked: this action ..." and offers "Let it through this once"; `source: 'page'` joins the existing calm line ("Skipped N requests ...", [Details], no button); `source: 'effect'` and an
// event with no `source` (a run stored before the field) are drawn as they were.
import type { ProfileRef, QuarantineCaseSummary, RunEvent, Trigger } from '@contracts'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { QuarantineDecided } from './QuarantineLine'

const HOME: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true }
const base = { runId: 'r1', chatId: 'c1', at: 1 }
type Source = 'agent' | 'effect' | 'page' | undefined
const blocked = (caseId: string, source: Source): QuarantineCaseSummary => ({
  caseId, workerId: 'w0', profile: HOME, triggers: ['new_origin_egress'] as Trigger[],
  decision: { outcome: 'block', ruleIds: ['R3'], tpl: 'b5.exfil_shape', caseId }, decidedBy: 'engine', latencyMs: 5, ...(source ? { source } : {}),
})
const decided = (seq: number, s: QuarantineCaseSummary): Extract<RunEvent, { type: 'quarantine.decided' }> => ({ ...base, seq, type: 'quarantine.decided', summary: s })
const draw = (events: Array<Extract<RunEvent, { type: 'quarantine.decided' }>>, props: { activity?: boolean } = {}) => {
  ingestEvents(events)
  return render(<>{events.map((e) => <QuarantineDecided key={e.seq} event={e} chatId="c1" runId="r1" runState="done" {...props} />)}</>)
}
const many = (n: number, source: Source, from = 1) => Array.from({ length: n }, (_, i) => decided(from + i, blocked(`case-${from + i}`, source)))

beforeEach(() => resetRunsForTests())
afterEach(() => cleanup())

describe('FIX18: the page\'s own held requests are never "this action was blocked"', () => {
  it('74 page rows give ONE calm line ("Skipped 74 requests ..."), [Details], no "Blocked", no [Why], no "Let it through this once"', () => {
    const { container } = draw(many(74, 'page'))
    const lines = screen.getAllByTestId('q-routine')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toHaveTextContent('Skipped 74 requests the page made to send its own data to other sites.')
    expect(container.textContent).not.toMatch(/Blocked/)
    expect(container.textContent).not.toMatch(/74 times/)
    expect(screen.queryByTestId('q-line')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Why' })).toBeNull()
    expect(screen.queryByText('Let it through this once')).toBeNull()
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument()
  })

  it('one agent row still says "Blocked: this action ..." with its [Why] and "Let it through this once"', () => {
    const { container } = draw(many(1, 'agent'))
    expect(screen.getByTestId('q-line')).toHaveAttribute('data-tone', 'blocked')
    expect(container.textContent).toMatch(/Blocked: this action tried to send data to a new site/)
    expect(screen.getByRole('button', { name: 'Why' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument()
    expect(screen.getByText('Let it through this once')).toBeInTheDocument()
    expect(screen.queryByTestId('q-routine')).toBeNull()
  })

  it('mixed: 1 agent row and 74 page rows give both lines; the agent line is not counted "75 times"', () => {
    const { container } = draw([...many(1, 'agent'), ...many(74, 'page', 2)])
    expect(screen.getAllByTestId('q-line')).toHaveLength(1)
    expect(screen.getByTestId('q-line')).toHaveTextContent(/Blocked: this action tried to send data to a new site/)
    expect(screen.getByTestId('q-line').textContent).not.toMatch(/times/)
    expect(screen.getByText('Let it through this once')).toBeInTheDocument()
    expect(screen.getAllByTestId('q-routine')).toHaveLength(1)
    expect(screen.getByTestId('q-routine')).toHaveTextContent('Skipped 74 requests the page made to send its own data to other sites.')
    expect(screen.getAllByText('Let it through this once')).toHaveLength(1)
    expect(container.textContent).not.toMatch(/75 times/)
  })

  it('3 agent rows with the same wording are still one line with the count', () => {
    draw(many(3, 'agent'))
    expect(screen.getAllByTestId('q-line')).toHaveLength(1)
    expect(screen.getByTestId('q-line')).toHaveTextContent('3 times')
  })

  it('an event with no `source` (a run stored before the field) keeps today\'s rendering: the Blocked line with its count and its button', () => {
    const { container } = draw(many(74, undefined))
    expect(screen.getAllByTestId('q-line')).toHaveLength(1)
    expect(container.textContent).toMatch(/Blocked: this action tried to send data to a new site/)
    expect(container.textContent).toMatch(/74 times/)
    expect(screen.getByText('Let it through this once')).toBeInTheDocument()
    expect(screen.queryByTestId('q-routine')).toBeNull()
  })

  // FIX21 item 2 (RULED 10 Dec 2026 by the team): on BBC the run details still showed ONE "Blocked: this action tried to send data to a new site [Why] [Details] [Let it through this once]" line. It came from
  // `source: 'effect'` rows: requests the page made while the agent's scroll ran, held. The agent was refused nothing (receipt blocked 0). An effect row says it with FIX14's own words (`us.effect.label`), collapsed
  // with a count like the page rows, with [Details], and keeps "Let it through this once". Only `source: 'agent'` says "Blocked: this action ...".
  const EFFECT = "Requests to other sites held during or just after Acira’s steps"

  it('73 `source: effect` rows give ONE line with FIX14\'s effect words and the count, [Details] and "Let it through this once": no "Blocked", no "this action", no [Why], no "73 times"', () => {
    const { container } = draw(many(73, 'effect'))
    const lines = screen.getAllByTestId('q-effect')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toHaveTextContent(EFFECT)
    expect(lines[0]).toHaveTextContent('73')
    expect(container.textContent).not.toMatch(/Blocked/)
    expect(container.textContent).not.toMatch(/this action/)
    expect(container.textContent).not.toMatch(/73 times/)
    expect(screen.queryByTestId('q-line')).toBeNull()
    expect(screen.queryByTestId('q-routine')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Why' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument()
    expect(screen.getAllByText('Let it through this once')).toHaveLength(1)
  })

  it('one `source: effect` row is the same line without a count', () => {
    draw(many(1, 'effect'))
    const line = screen.getByTestId('q-effect')
    expect(line).toHaveTextContent(EFFECT)
    expect(line.textContent).not.toMatch(/·/)
    expect(screen.getByText('Let it through this once')).toBeInTheDocument()
  })

  it('mixed: 1 agent row, 3 effect rows and 5 page rows are three lines: the agent line is "Blocked" with no count, the effect line counts 3, the page line counts 5', () => {
    const { container } = draw([...many(1, 'agent'), ...many(3, 'effect', 2), ...many(5, 'page', 5)])
    expect(screen.getAllByTestId('q-line')).toHaveLength(1)
    expect(screen.getByTestId('q-line')).toHaveTextContent(/Blocked: this action tried to send data to a new site/)
    expect(screen.getByTestId('q-line').textContent).not.toMatch(/times/)
    expect(screen.getByTestId('q-effect')).toHaveTextContent(`${EFFECT} · 3`)
    expect(screen.getByTestId('q-routine')).toHaveTextContent('Skipped 5 requests the page made to send its own data to other sites.')
    expect(container.textContent).not.toMatch(/9 times/)
  })

  it('"Let it through this once" on the collapsed effect line asks first, then lets each of its requests through once', async () => {
    const invoke = vi.fn(async (name: string) => (name === 'quarantine.allowOnce' ? { ok: true, clearanceId: 'c', note: 'n' } : undefined))
    setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
    try {
      draw(many(3, 'effect'))
      fireEvent.click(screen.getByText('Let it through this once'))
      expect(invoke).not.toHaveBeenCalled()
      fireEvent.click(screen.getByText('Let it through'))
      await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3))
      expect(invoke.mock.calls.map((c) => (c as unknown as [string, { caseId: string }])[1].caseId).sort()).toEqual(['case-1', 'case-2', 'case-3'])
    } finally { setIpcForTests(undefined) }
  })

  it('the Activity drawer keeps every case in full: an effect row drawn there is the full block line', () => {
    draw(many(1, 'effect'), { activity: true })
    expect(screen.queryByTestId('q-effect')).toBeNull()
    expect(screen.getByTestId('q-line')).toHaveAttribute('data-tone', 'blocked')
  })

  it('the Activity drawer keeps every case in full: a page row drawn there is the full block line', () => {
    const e = many(1, 'page')
    draw(e, { activity: true })
    expect(screen.queryByTestId('q-routine')).toBeNull()
    expect(screen.getByTestId('q-line')).toHaveAttribute('data-tone', 'blocked')
  })
})
