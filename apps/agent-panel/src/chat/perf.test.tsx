// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Long chats: past 200 items only the tail renders, and a streaming chunk re-renders only the turn it belongs to.
import { fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ActivitySheet } from '../run/ActivitySheet'
import { WorkLog } from '../run/WorkLog'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { Messages, perfCounters } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const msg = (i: number, role: 'user' | 'assistant', text: string): UIMessage => ({ id: `${role}-${i}`, role, parts: [{ type: 'text', text }] }) as UIMessage
const pairs = (n: number): UIMessage[] => Array.from({ length: n }, (_, i) => [msg(i, 'user', `question ${i}`), msg(i, 'assistant', `answer ${i}`)]).flat()
const steps = (n: number, runId = 'r1'): RunEvent[] => [
  { runId, chatId: 'c1', seq: 1, at: 1000, type: 'run.state', state: 'running' },
  ...Array.from({ length: n }, (_, i): RunEvent => ({ runId, chatId: 'c1', seq: i + 2, at: 1000 + (i + 1) * 100, type: 'step', step: { workerId: 'w0', tool: 't', kind: i % 2 === 0 ? 'navigate' : 'click', profile: HOME, summary: `Read page ${i}`, delivery: 'done' } })),
]

// RULED 14 Dec 2026 (founder: too much jargon, fold it): a live run's steps are folded by default; this file reads the rows of the person who chose "Expanded"
beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } })) })
afterEach(() => setRegistryForTests(undefined))

describe('long transcript', () => {
  it('renders everything up to 200 turns', () => {
    const { container } = render(<Messages chatId="c1" messages={pairs(150)} streaming={false} onRunAgain={() => undefined} />)
    expect(container.querySelectorAll('article.ap-turn')).toHaveLength(150)
    expect(screen.queryByText(/Show earlier messages/)).toBeNull()
  })

  it('past 200 turns renders only the tail and reveals older turns a page at a time', () => {
    const { container } = render(<Messages chatId="c1" messages={pairs(500)} streaming={false} onRunAgain={() => undefined} />)
    expect(container.querySelectorAll('article.ap-turn')).toHaveLength(100)
    expect(container).toHaveTextContent('answer 499')
    expect(container).not.toHaveTextContent('question 0 ')
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages (400)' }))
    expect(container.querySelectorAll('article.ap-turn')).toHaveLength(200)
    expect(screen.getByRole('button', { name: 'Show earlier messages (300)' })).toBeInTheDocument()
  })

  it('a streaming chunk re-renders only the last turn, not the 99 above it', () => {
    const base = pairs(300)
    const { rerender, container } = render(<Messages chatId="c1" messages={base} streaming onRunAgain={() => undefined} />)
    const before = perfCounters.turnRenders
    const next = [...base.slice(0, -1), msg(299, 'assistant', 'answer 299 and a little more')]
    rerender(<Messages chatId="c1" messages={next} streaming onRunAgain={() => undefined} />)
    expect(perfCounters.turnRenders - before).toBe(1)
    expect(container).toHaveTextContent('a little more')
  })

  it('the transcript is a labelled, keyboard-scrollable log', () => {
    render(<Messages chatId="c1" messages={pairs(2)} streaming={false} onRunAgain={() => undefined} />)
    const log = screen.getByRole('log', { name: 'Conversation' })
    expect(log).toHaveAttribute('tabindex', '0')
  })
})

describe('long work log and activity', () => {
  it('work log: all rows up to 200, then the tail with "Show earlier activity" (it counts hidden rows of every kind, so it never says steps next to the step count of the header)', () => {
    ingestEvents(steps(150))
    const { container, unmount } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('li.ap-step[data-kind]')).toHaveLength(150)
    unmount()
    resetRunsForTests()
    ingestEvents(steps(1000))
    const view = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(view.container.querySelectorAll('li.ap-step[data-kind]')).toHaveLength(100)
    expect(view.container).toHaveTextContent('Read page 999')
    expect(screen.queryByRole('button', { name: /earlier steps/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier activity (900)' }))
    expect(view.container.querySelectorAll('li.ap-step[data-kind]')).toHaveLength(200)
  })

  it('activity: a 1000-step run renders 100 rows until more are asked for', () => {
    ingestEvents(steps(1000))
    appStore.set(s => ({ ...s, activityRunId: 'r1' }))
    const { container } = render(<ActivitySheet />)
    expect(container.querySelectorAll('li.ap-act')).toHaveLength(100)
    fireEvent.click(screen.getByRole('button', { name: /Show 100 earlier of 900/ }))
    expect(container.querySelectorAll('li.ap-act')).toHaveLength(200)
  })

  it('folding 3000 events into the run store stays fast and idempotent', () => {
    const t0 = performance.now()
    ingestEvents(steps(3000))
    ingestEvents(steps(3000))
    expect(performance.now() - t0).toBeLessThan(2500)
    expect(runsStore.get().runs.r1!.steps).toBe(3000)
  })
})
