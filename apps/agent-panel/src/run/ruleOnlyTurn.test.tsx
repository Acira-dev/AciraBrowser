// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULECARD8: a turn that was only a change to the rules ("stop asking me on example.com") is not a task. After Cancel, Apply or Stop its end is the card's one answered line:
// no Retry / Run again, no "Task finished.", and the card is not actionable again (the core settles a cancelled card without a second card event, so the run's end settles it here).
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard, RunEvent } from '@contracts'
import { announcementsFor } from '../app/Announcer'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { RuleChangeCard } from '../features/rules/RuleChangeCard'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { ResultFooter, RunBlock } from './RunBlock'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const receipt = { durationMs: 900, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [], secretsToAi: 0 as const, sentWithoutOk: 0 as const, unknownOutcomes: 0 }
const change = (state: PermissionCard['state']): PermissionCard => ({
  cardId: 'rulechange_1', runId: 'r1', revision: 1, sites: ['https://example.com'], profiles: [], rows: [], hiddenDefaults: 0, state, target: 'saved', raisedBy: 'engine',
  change: { scope: 'task', rows: [], loosens: false },
} as unknown as PermissionCard)

beforeEach(() => {
  setRegistryForTests(buildRegistry({ rules: { feature: {}, RuleChangeCard } }))
  setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
  resetRunsForTests()
  appStore.set((s) => ({ ...s, chatId: 'c1' }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const ends = (state: 'done' | 'stopped', card: PermissionCard): void => {
  ingestEvents([
    { ...b(1), type: 'run.state', state: 'running' },
    { ...b(2), type: 'card', card: change('draft') },
    ...(card.state === 'draft' ? [] : [{ ...b(3), type: 'card', card } as RunEvent]),
    { ...b(4), type: 'receipt', receipt },
    { ...b(5), type: 'run.state', state },
  ] as RunEvent[])
}
const noTaskEnd = (): void => {
  expect(screen.queryByRole('button', { name: /Retry|Run again|Resume/i })).toBeNull()
  expect(screen.queryByTestId('stopped-line')).toBeNull()
  for (const name of ['Apply', 'Edit', 'Cancel']) expect(screen.queryByRole('button', { name })).toBeNull()
}

describe('a rule-only turn ends with the card line only', () => {
  for (const [label, state, card] of [['Cancel', 'done', change('draft')], ['Stop', 'stopped', change('draft')], ['Apply', 'done', change('applied')]] as const) {
    it(`after ${label}: one answered line, no Retry, no stopped line, card not actionable`, () => {
      ends(state, card)
      render(<><RunBlock runId="r1" /><ResultFooter runId="r1" answer="" onRunAgain={() => undefined} isLast /></>)
      noTaskEnd()
      expect(screen.getByTestId(label === 'Apply' ? 'rule-change-applied' : 'rule-change-cancelled')).toBeInTheDocument()
    })
  }

  it('says nothing like "Task finished." for it, but still says it for a real task', () => {
    ends('done', change('draft'))
    const prev = runsStore.get()
    const open = { ...prev, runs: { ...prev.runs, r1: { ...prev.runs.r1!, state: 'running' as const } } }
    expect(announcementsFor(open, prev, 'c1').map(a => a.text)).not.toContain('Task finished.')
    // a run that took a step is a task
    const task = { ...prev, runs: { ...prev.runs, r1: { ...prev.runs.r1!, steps: 2 } } }
    expect(announcementsFor(open, task, 'c1').map(a => a.text)).toContain('Task finished.')
  })

  it('an unanswered card of a run that is still waiting stays actionable', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'awaiting_rules' }, { ...b(2), type: 'card', card: change('draft') }] as RunEvent[])
    render(<RunBlock runId="r1" />)
    for (const name of ['Apply', 'Edit', 'Cancel']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
  })
})

describe('RULE9: a rule sentence that saved nothing shows Acira\'s own line and nothing of a task', () => {
  for (const [tpl, words] of [['notice.rule_not_saved', 'I did not save a rule from that'], ['notice.rule_needs_site', 'type the exact website address']] as const) {
    it(`${tpl}: the note is in the chat; no Retry / Run again / "nothing was done" line`, () => {
      ingestEvents([
        { ...b(1), type: 'run.state', state: 'running' },
        { ...b(2), type: 'notice', level: 'info', tpl, values: {} },
        { ...b(3), type: 'receipt', receipt },
        { ...b(4), type: 'run.state', state: 'done' },
      ] as RunEvent[])
      render(<><RunBlock runId="r1" /><ResultFooter runId="r1" answer="" onRunAgain={() => undefined} isLast /></>)
      expect(document.body.textContent).toContain(words)
      expect(screen.queryByRole('button', { name: /Retry|Run again|Resume/i })).toBeNull()
      expect(screen.queryByTestId('stopped-line')).toBeNull()
    })
  }
})
