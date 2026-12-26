// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, the founder's price comparison): five web searches held back by the data rule each read "Rule: Read and browse pages" in the work log.
// A web search is classed `read`, so the line named the action family; UX1 D had fixed the same words in Activity only. The work log now names the rule that held it.
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { appStore } from '../state/app'
import { WorkLog } from './WorkLog'
import { ruleLabel } from './labels'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent>): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: 's', delivery: 'done', ...over } as StepEvent })
const HELD = 'Held back by Acira: search the web would have sent words chosen by the AI after it read a page Acira could not confirm as public. Nothing was sent.'

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } })) })
afterEach(() => setRegistryForTests(undefined))

describe('a web search held back by the data rule names that rule in the work log', () => {
  it('five held searches (one folded row, 5x, as on the founder\'s screen): it says the data stays in the task, never "Read and browse pages"', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      ...[2, 3, 4, 5, 6].map((n) => step(n, { tool: 'search', summary: HELD, kind: 'meta', actionClass: 'read', verdict: 'block', decidedBy: 'rule', delivery: 'not_sent', ruleIds: ['default.ask_first.read', 'egress.private_data'] })),
    ])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    const rows = [...container.querySelectorAll('li.ap-step[data-tone="blocked"]')]
    expect(rows).toHaveLength(1)
    expect(rows[0]!.textContent).toContain('(5×)')
    expect(rows[0]!.textContent).toContain('Rule: information from this task stays in this task')
    expect(rows[0]!.textContent).not.toMatch(/Read and browse/)
  })
  it('the cap of the same rule too; a refusal by an ordinary rule of the read family still names that family', () => {
    expect(ruleLabel(['egress.cap'], 'read')).toBe('information from this task stays in this task')
    expect(ruleLabel(['default.ask_first.read', 'egress.private_data'], 'read')).toBe('information from this task stays in this task')
    expect(ruleLabel(['default.ask_first.tab_open'], 'tab_open')).toBe('Read and browse pages')
    expect(ruleLabel(['floor.payment_entry'], 'payment_entry')).toBe('Passwords and card numbers')
  })
})
