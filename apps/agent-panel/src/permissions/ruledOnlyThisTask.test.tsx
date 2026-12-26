// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (review round, N2; seen in the running app): a press on "Only this task" next to a row of the plan card asked the core to KEEP the rule for the site, and the words did not change. The control with that
// label only ever keeps the row to this task, and the words say what the core will store (`CardRow.keep`). The core's side: packages/agent-core/test/policy/ruled-only-this-task.test.ts.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRow, PermissionCard as Card, Rule } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { RuleRow } from '../features/rules/RuleRow'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { PermissionCard } from './PermissionCard'
import { openMay } from './testMay'

const SITE = 'https://form-fx.test'
const rule = (over: Partial<Rule> = {}): Rule => ({ id: 'r', revision: 1, layer: 'task', scope: 'website', origin: SITE, actionClass: 'submit_form', decision: 'allow', locked: false, source: 'from_message', createdAt: 0, ...over })
const row = (over: Partial<Rule> = {}, extra: Partial<CardRow> = {}): CardRow => ({ rule: rule(over), provenance: 'from_message', suggested: false, source: 'your_request', label: 'Submit a form', ...extra })
const card = (rows: CardRow[], over: Partial<Card> = {}): Card => ({ cardId: 'k1_1', runId: 'r1', revision: 1, sites: [SITE], profiles: [], hiddenDefaults: 2, state: 'draft', raisedBy: 'engine', rows, ...over } as Card)

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => undefined)
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })
const scope = () => document.querySelector<HTMLButtonElement>('.au-rule__scope')!
const sentScopes = () => invoke.mock.calls.filter((c) => c[0] === 'card.edit').flatMap((c) => (c[1] as { edits: Array<{ scope?: string }> }).edits.map((e) => e.scope))

describe('N2: the plan card', () => {
  it('"Only this task": every press keeps the row to this task, however often; nothing lasting is ever asked for', async () => {
    render(<PermissionCard card={card([row()])} chatId="c1" interactive />)
    openMay()
    expect(scope()).toHaveTextContent('Only this task')
    for (let n = 0; n < 3; n++) await act(async () => { fireEvent.click(scope()) })
    expect(sentScopes()).toEqual(['task', 'task', 'task'])
    expect(scope()).toHaveTextContent('Only this task')
  })
  it('a row the core will keep says "Always on form-fx.test"; a press takes it back to this task and the words follow what the core answers', async () => {
    render(<PermissionCard card={card([row({}, { keep: 'saved' })])} chatId="c1" interactive />)
    openMay()
    expect(scope()).toHaveTextContent('Always on form-fx.test')
    invoke.mockResolvedValueOnce({ card: card([row()], { cardId: 'k1_2', revision: 2 }) })
    await act(async () => { fireEvent.click(scope()) })
    expect(sentScopes()).toEqual(['task'])
    expect(scope()).toHaveTextContent('Only this task')
  })
})

describe('N2: the row of a proposed rule ("This task" or "Always on …")', () => {
  const pick = (keep?: 'saved') => {
    const { container, unmount } = render(<ul><RuleRow editable onChange={() => undefined} row={row({ source: 'ai_suggested', decision: 'ask' }, { provenance: 'ai_suggestion', ...(keep ? { keep } : {}) })} /></ul>)
    fireEvent.click(screen.getByRole('button', { name: /^Edit rule/ }))
    const on = [...container.querySelectorAll('[role=radiogroup] [role=radio][aria-checked=true]')].map((n) => n.textContent)
    unmount()
    return on.at(-1)
  }
  it('the choice that is on is the one that will be stored', () => {
    expect(pick('saved')).toBe('Always on form-fx.test')
    expect(pick()).toBe('This task')
  })
})
