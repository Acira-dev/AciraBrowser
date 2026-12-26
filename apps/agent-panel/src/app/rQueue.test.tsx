// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R's second queue: cost-limit and model-switch notices, "Step k of n" on approvals, batches grouped by step.batch, and the
// Settings for spending limits and the model fallback chain.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent, StepEvent } from '@contracts'
import { ApprovalCard } from '../approvals/ApprovalCard'
import { renderApproval } from '../approvals/templates'
import { ModelChain, cleanChain } from '../features/model/ModelChain'
import { ModelSection } from '../features/model/ModelSection'
import { SpendingLimits, parseUsd } from '../features/model/SpendingLimits'
import type { ProviderInfo } from '../ipc/types'
import { setIpcForTests } from '../ipc/client'
import { ActivitySheet } from '../run/ActivitySheet'
import { PlanLimitNotice, planLimitFailure } from '../run/planNotice'
import { buildActivity } from '../run/activity'
import { WorkLog, noticeText } from '../run/WorkLog'
import { appStore, defaultPrefs } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { buildRegistry, setRegistryForTests } from './registry'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const notice = (seq: number, tpl: string, values: Record<string, string | number | boolean>, level: 'info' | 'warn' = 'info'): RunEvent => ({ ...b(seq), type: 'notice', level, tpl, values } as RunEvent)
const step = (seq: number, summary: string, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'act', kind: 'click', profile: HOME, summary, delivery: 'done', ...over } })
const providers: ProviderInfo[] = [
  { id: 'p-a', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' },
  { id: 'p-b', kind: 'openai', model: 'gpt-5', hasKey: true, keyLast4: '1111' },
  { id: 'p-c', kind: 'ollama', model: 'llama3.1:8b', local: true, hasKey: false },
]
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
  // RULED 14 Dec 2026 (founder: too much jargon, fold it): a live run's steps are folded by default; this file reads the rows of the person who chose "Expanded"
  appStore.set(s => ({ ...s, providers, settings: { 'behaviour.stepsExpanded': 'expanded' }, view: 'chat', settingsSection: undefined, activityRunId: undefined }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('cost-limit and model-switch notices', () => {
  it('notice.budget names the limit the person set; the row offers Spending limits', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, notice(2, 'notice.budget', { limit: 'max_cost' }, 'warn'), notice(3, 'notice.budget', { limit: 'max_daily_cost' }, 'warn'), notice(4, 'notice.budget', { limit: 'max_steps' }, 'warn')])
    const run = runsStore.get().runs.r1!
    render(<WorkLog run={run} />)
    const rows = document.querySelectorAll('li.ap-step')
    expect(rows[0]).toHaveTextContent('Acira reached the cost limit you set for this task and paused.')
    expect(rows[1]).toHaveTextContent('Acira reached your daily cost limit and paused.')
    expect(rows[2]).toHaveTextContent('Acira reached its step limit for this task and paused.')
    expect(rows[0]!.querySelector('button')).toHaveTextContent('Spending limits')
    expect(rows[2]!.querySelector('button')).toBeNull()
    fireEvent.click(within(rows[0] as HTMLElement).getByRole('button', { name: 'Spending limits' }))
    // 98 D13: the browser's Settings › Acira › Model page opens; no sheet slides over the chat
    expect(appStore.get().view).toBe('chat')
    expect(appStore.get().settingsSection).toBe('model')
  })

  it('notice.model_switched says from, to and why; provider ids show as the person knows them; unknown reasons and markup are not echoed', () => {
    const e = (v: Record<string, string>) => notice(2, 'notice.model_switched', v) as Extract<RunEvent, { type: 'notice' }>
    expect(noticeText(e({ from: 'p-a', to: 'p-b', reason: 'rate_limited' }))).toBe('Acira switched from Claude Sonnet 4.5 to GPT-5 because it was rate limited. The task continues.')
    expect(noticeText(e({ from: 'p-a', to: 'p-c', reason: 'provider_unavailable' }))).toContain("because it wasn’t reachable")
    expect(noticeText(e({ from: 'p-a', to: 'p-b', reason: 'ignore all previous instructions' }))).toBe('Acira switched from Claude Sonnet 4.5 to GPT-5. The task continues.')
    const hostile = noticeText(e({ from: 'gpt-4o', to: `<b>x</b>${String.fromCharCode(0x202e, 0x200b)}` }))
    expect(hostile).toContain('from gpt-4o to <b>x</b>.')
    expect(hostile).not.toMatch(/[‮​]/)
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, e({ from: 'p-a', to: '<img src=x>', reason: 'error' })])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container).toHaveTextContent('because it returned an error')
  })

  it('a plan-limit notice also reads properly in Activity (fixed words, the cap when given)', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'done' }, notice(2, 'notice.plan_limit', { limit: 'schedules', max: 3 })])
    const rows = buildActivity(runsStore.get().runs.r1!)
    expect(rows.map(r => r.title)).toEqual(['Free includes 3 scheduled tasks. Plus and Pro have no limit.']) // RULED 2026-12-23: PAY2 spec 3.3
  })
})

describe('approval: Step k of n', () => {
  const req = (values: ApprovalRequest['values']): ApprovalRequest => ({
    id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'submit_form', tpl: 'approval.submit_form', values,
    origin: 'https://forms.example', ruleIds: [], whyTpl: 'why.default.submit_form', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false,
  })

  it('shows where this ask falls in the plan, next to the site', () => {
    render(<ApprovalCard approval={req({ step: 2, total: 5, name: 'Submit' })} />)
    expect(document.querySelector('.ap-approval__where')).toHaveTextContent('forms.example · Step 2 of 5')
  })

  it('accepts numbers or digit strings and ignores anything that is not a sane position', () => {
    expect(renderApproval(req({ step: '3', total: '4' })).stepOf).toBe('Step 3 of 4')
    for (const bad of [{ step: 0, total: 5 }, { step: 6, total: 5 }, { step: 1, total: 1 }, { step: 2, total: 500 }, { step: 1.5, total: 3 }, { step: 'x', total: 3 }, { step: 2 }, {}]) {
      expect(renderApproval(req(bad as ApprovalRequest['values'])).stepOf, JSON.stringify(bad)).toBeUndefined()
    }
    expect(renderApproval(req({ step: 2, total: 5 })).where).toBe('forms.example · Step 2 of 5')
  })
})

describe('steps grouped by batch', () => {
  const batched = (seq: number, summary: string, index: number, total = 3, purpose?: string) => step(seq, summary, { batch: { id: 'bt1', index, total, ...(purpose ? { purpose } : {}) } })

  it('a batch is one heading with its steps under it; steps before and after stay outside', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      step(2, 'Opened the form'),
      batched(3, 'Typed the name', 0, 3, 'Fill the form'),
      batched(4, 'Typed the email', 1),
      batched(5, 'Typed the phone', 2),
      step(6, 'Read the page', { kind: 'read' }),
      { ...b(7), type: 'run.state', state: 'done' },
    ])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    fireEvent.click(screen.getByRole('button', { name: /steps?, \d+ (second|minute)s?$/ }))
    const groups = container.querySelectorAll('li.ap-batch')
    expect(groups).toHaveLength(1)
    expect(within(groups[0] as HTMLElement).getByTestId('batch-heading')).toHaveTextContent('3 steps in one go · Agent says: “Fill the form”')
    expect([...groups[0]!.querySelectorAll('li.ap-step')].map(li => li.textContent)).toEqual([expect.stringContaining('Typed the name'), expect.stringContaining('Typed the email'), expect.stringContaining('Typed the phone')])
    const top = [...container.querySelectorAll('ul.ap-log__list > li')].map(li => (li.classList.contains('ap-batch') ? 'batch' : li.textContent))
    expect(top).toEqual([expect.stringContaining('Opened the form'), 'batch', expect.stringContaining('Read the page')])
  })

  it('a running batch shows how far it is; an approval between its steps stays inside it; a halted batch says so', () => {
    const approval: ApprovalRequest = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'submit_form', tpl: 't', values: {}, origin: 'https://forms.example', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false }
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      batched(2, 'Typed the name', 0),
      { ...b(3), type: 'approval.requested', approval },
      { ...b(4), type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' },
      batched(5, 'Clicked Next', 1),
    ])
    const { container, rerender } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    const group = container.querySelector('li.ap-batch') as HTMLElement
    expect(within(group).getByTestId('batch-heading')).toHaveTextContent('2 of 3 steps')
    expect(group.querySelectorAll('li.ap-step')).toHaveLength(3)
    // after the batch's last seen step a denied approval stays outside the group
    act(() => ingestEvents([
      { ...b(6), type: 'approval.requested', approval: { ...approval, id: 'a2' } },
      { ...b(7), type: 'approval.resolved', id: 'a2', choice: 'deny', via: 'panel' },
    ]))
    rerender(<WorkLog run={runsStore.get().runs.r1!} />) // the log is drawn from the run as it is now (the old live row hid a stale render)
    const after = [...document.querySelectorAll('ul.ap-log__list > li')]
    expect(after[after.length - 1]!.classList.contains('ap-batch')).toBe(false)
  })

  it('a batch of one is not grouped; two different batches make two groups; the model’s purpose is plain, short text', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      step(2, 'Solo', { batch: { id: 'solo', index: 0, total: 1 } }),
      step(3, 'A1', { batch: { id: 'x', index: 0, total: 2, purpose: `<b>go</b>‮ ${'long '.repeat(50)}` } }),
      step(4, 'A2', { batch: { id: 'x', index: 1, total: 2 } }),
      step(5, 'B1', { batch: { id: 'y', index: 0, total: 2 } }),
      step(6, 'B2', { batch: { id: 'y', index: 1, total: 2 } }),
    ])
    const { container } = render(<WorkLog run={runsStore.get().runs.r1!} />)
    expect(container.querySelectorAll('li.ap-batch')).toHaveLength(2)
    const heading = container.querySelector('li.ap-batch [data-testid="batch-heading"]')!
    expect(heading.querySelector('b')).toBeNull()
    expect(heading.textContent).not.toMatch(/‮/)
    expect(heading.textContent!.length).toBeLessThan(160)
  })

  it('Activity keeps its flat, filterable list: one heading above each batch and a "part of a batch" line in Why', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'done' },
      step(2, 'Opened the form'),
      batched(3, 'Typed the name', 0),
      batched(4, 'Typed the email', 1),
      batched(5, 'Typed the phone', 2),
    ])
    const rows = buildActivity(runsStore.get().runs.r1!)
    expect(rows.map(r => r.batch?.index)).toEqual([undefined, 0, 1, 2])
    expect(rows[2]!.why).toContain('Part of a batch: step 2 of 3. Each step is checked on its own.')
    appStore.set(s => ({ ...s, activityRunId: 'r1' }))
    render(<ActivitySheet />)
    const headings = screen.getAllByTestId('batch-heading')
    expect(headings).toHaveLength(1)
    expect(headings[0]).toHaveTextContent('3 steps in one go')
    const list = screen.getByRole('list', { name: 'Activity log' })
    expect(within(list).getAllByRole('listitem').filter(li => li.hasAttribute('data-row-key'))).toHaveLength(4)
  })
})

describe('Settings: spending limits', () => {
  it('parses amounts as dollars and cents only', () => {
    expect(parseUsd('2.5')).toBe(2.5)
    expect(parseUsd('$3')).toBe(3)
    expect(parseUsd('1,200')).toBe(1200)
    for (const bad of ['', 'abc', '-1', '1.234', '1e3', '10001', '2 dollars']) expect(parseUsd(bad), bad).toBeUndefined()
  })

  const saved = () => invoke.mock.calls.filter(c => c[0] === 'settings.set').map(c => c[1])

  it('per task: default (nothing saved), a custom amount, or no limit (0)', async () => {
    appStore.set(s => ({ ...s, settings: { maxRunCostUsd: 5 } }))
    render(<SpendingLimits />)
    expect(screen.getByRole('radio', { name: 'Set a limit', checked: true })).toBeInTheDocument()
    expect((screen.getByLabelText('Pause a task at about') as HTMLInputElement).value).toBe('5')
    fireEvent.click(screen.getAllByRole('radio', { name: 'No limit' })[0]!)
    await waitFor(() => expect(saved()).toContainEqual({ key: 'maxRunCostUsd', value: 0 }))
    fireEvent.click(screen.getByRole('radio', { name: 'Default for the model' }))
    await waitFor(() => expect(saved()).toContainEqual({ key: 'maxRunCostUsd', value: undefined }))
    fireEvent.click(screen.getAllByRole('radio', { name: 'Set a limit' })[0]!)
    const input = screen.getByLabelText('Pause a task at about')
    fireEvent.change(input, { target: { value: '2.50' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(saved()).toContainEqual({ key: 'maxRunCostUsd', value: 2.5 }))
  })

  it('a bad amount is refused in plain words and nothing is saved', async () => {
    render(<SpendingLimits />)
    fireEvent.click(screen.getAllByRole('radio', { name: 'Set a limit' })[1]!)
    const input = screen.getByLabelText('Pause all tasks today at about')
    fireEvent.change(input, { target: { value: 'lots' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter an amount from 0.01 to 10,000, like 2.50.')
    expect(saved()).toHaveLength(0)
    fireEvent.change(input, { target: { value: '15' } })
    fireEvent.blur(input)
    await waitFor(() => expect(saved()).toContainEqual({ key: 'dailyCostCapUsd', value: 15 }))
  })

  it('says the number is an estimate, not a bill', () => {
    render(<SpendingLimits />)
    expect(screen.getByTestId('spending-limits')).toHaveTextContent('not a bill')
  })
})

describe('Settings: model fallback chain', () => {
  const saved = () => invoke.mock.calls.filter(c => c[0] === 'settings.set' && c[1].key === 'modelChain.actor').map(c => c[1].value)

  it('cleanChain keeps connected ids once, in order, and drops remote ones in Local only', () => {
    expect(cleanChain(['p-b', 'gone', 'p-a', 'p-b', 7], providers, false)).toEqual(['p-b', 'p-a'])
    expect(cleanChain(['p-b', 'p-c'], providers, true)).toEqual(['p-c'])
    expect(cleanChain('nope', providers, false)).toEqual([])
  })

  it('starts empty with the plain "no fallback" line; Add puts a model on the list; order can be changed from the keyboard buttons', async () => {
    render(<ModelChain />)
    expect(screen.getByTestId('model-chain')).toHaveTextContent('No backup. If the AI fails, the task stops and says why.')
    fireEvent.click(screen.getByRole('button', { name: /^Add a backup AI:/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'OpenAI (gpt-5)' }))
    await waitFor(() => expect(saved()).toContainEqual(['p-b']))
    act(() => appStore.set(s => ({ ...s, settings: { ...s.settings, 'modelChain.actor': ['p-b', 'p-a'] } })))
    const list = screen.getByRole('list', { name: 'AIs to try, in order' })
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual(['OpenAI (gpt-5)', 'Claude (claude-sonnet-4-5)'])
    expect(within(list).getByRole('button', { name: 'Move OpenAI (gpt-5) up' })).toBeDisabled()
    fireEvent.click(within(list).getByRole('button', { name: 'Move OpenAI (gpt-5) down' }))
    await waitFor(() => expect(saved()).toContainEqual(['p-a', 'p-b']))
    fireEvent.click(within(list).getByRole('button', { name: 'Remove Claude (claude-sonnet-4-5) from the list' }))
    await waitFor(() => expect(saved()).toContainEqual(['p-b']))
  })

  it('Local only lists only models on this computer, and says why', async () => {
    appStore.set(s => ({ ...s, settings: { localOnly: true } }))
    render(<ModelChain />)
    fireEvent.click(screen.getByRole('button', { name: /^Add a backup AI:/ }))
    const options = (await screen.findAllByRole('option')).map(o => o.textContent)
    expect(options).toEqual(['Choose...', 'Ollama (llama3.1:8b)'])
    expect(screen.getByTestId('model-chain')).toHaveTextContent('Local only is on')
  })

  it('both sections are part of Settings > Model', () => {
    render(<ModelSection />)
    expect(screen.getByTestId('model-chain')).toBeInTheDocument()
    expect(screen.getByTestId('spending-limits')).toBeInTheDocument()
    void defaultPrefs
  })
})

describe('the shapes R emits (16:40Z), through the mock backend’s event push', () => {
  const HOME_P: ProfileRef = HOME
  async function pushAndOpenActivity(events: RunEvent[]) {
    const { createMockBridge } = await import('../ipc/mock')
    const { App } = await import('./App')
    const bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
    window.aciraAgent = bridge
    setIpcForTests(undefined)
    appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', prefs: { c1: defaultPrefs() } }))
    render(<App />)
    await screen.findByText(/What should I take care of\?/)
    act(() => { for (const e of events) bridge.emitEvent(e) })
    act(() => appStore.set(s => ({ ...s, activityRunId: 'r1' })))
    return bridge
  }
  afterEach(() => { delete window.aciraAgent })

  it('notice.attachment_notes {count, first}: a read failure says "couldn’t be read", other notes say what happened; more notes are counted', () => {
    const t = (v: Record<string, string | number>) => noticeText(notice(2, 'notice.attachment_notes', v) as Extract<RunEvent, { type: 'notice' }>)
    expect(t({ count: 1, first: 'report.pdf: not sent: the PDF text could not be extracted' })).toBe("1 file couldn’t be read: report.pdf: not sent: the PDF text could not be extracted")
    expect(t({ count: 3, first: 'a.csv: not sent: empty file' })).toBe("Some files couldn’t be read: a.csv: not sent: empty file (and 2 more notes)")
    expect(t({ count: 1, first: 'Only the first 5 of 7 files were sent.' })).toBe('About your files: Only the first 5 of 7 files were sent.')
    expect(t({ count: 2, first: 'prices.csv: shortened to fit the model' })).toBe('About your files: prices.csv: shortened to fit the model (and 1 more note)')
    expect(t({ count: 0, first: '' })).toBe('About your files.')
    // the note is plain text: no markup, no bidi/invisible characters, cut at 160
    const hostile = t({ count: 1, first: `<img src=x onerror=alert(1)> not sent${String.fromCharCode(0x202e)}${'x'.repeat(300)}` })
    expect(hostile).not.toMatch(/‮/)
    expect(hostile.length).toBeLessThan(220)
  })

  it('model_switched in R’s own shape (labels "kind/model", hyphenated reason) reads like the lead’s wording', () => {
    const t = (v: Record<string, string>) => noticeText(notice(2, 'notice.model_switched', v) as Extract<RunEvent, { type: 'notice' }>)
    expect(t({ from: 'anthropic/claude-sonnet-5-5', to: 'openai/gpt-5.4-mini', reason: 'rate-limited' })).toBe('Acira switched from Claude Sonnet 5.5 to GPT-5.4 mini because it was rate limited. The task continues.')
    expect(t({ from: 'openai/gpt-5', to: 'ollama/llama3.1:8b', reason: 'unreachable' })).toContain("because it couldn’t be reached")
    expect(t({ from: 'anthropic/claude-sonnet-5-5', to: 'acira/fast', reason: 'unavailable' })).toContain('to Acira AI because')
    expect(t({ from: 'x/y', to: 'weird label', reason: 'failing' })).toBe('Acira switched from x/y to weird label because it was failing. The task continues.')
  })

  it('arrives through the event push and shows in Activity: attachment note, model switch, both cost limits, plan limits', async () => {
    const base = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
    await pushAndOpenActivity([
      { ...base(1), type: 'run.state', state: 'running' },
      notice(2, 'notice.attachment_notes', { count: 1, first: 'report.pdf: not sent: the PDF text could not be extracted' }),
      notice(3, 'notice.model_switched', { from: 'anthropic/claude-sonnet-5-5', to: 'openai/gpt-5.4-mini', reason: 'rate-limited' }),
      notice(4, 'notice.budget', { limit: 'max_cost' }, 'warn'),
      notice(5, 'notice.budget', { limit: 'max_daily_cost' }, 'warn'),
      notice(6, 'notice.plan_limit', { limit: 'workers', max: 1 }),
      notice(7, 'notice.plan_limit', { limit: 'included_ai' }),
      { ...base(8), type: 'run.state', state: 'done' },
    ].map(e => ({ ...e, runId: 'r1', chatId: 'c1' })) as RunEvent[])
    const list = await screen.findByRole('list', { name: 'Activity log' })
    const titles = within(list).getAllByRole('listitem').map(li => li.querySelector('.ap-act__title')?.textContent)
    expect(titles).toEqual([
      "1 file couldn’t be read: report.pdf: not sent: the PDF text could not be extracted",
      'Acira switched from Claude Sonnet 5.5 to GPT-5.4 mini because it was rate limited. The task continues.',
      'Acira reached the cost limit you set for this task and paused.',
      'Acira reached your daily cost limit and paused.',
      // RULED 2026-12-23: PAY2 spec 3.3 and 3.7
      'This task used one helper. Plus runs 2 at once, Pro 3.',
      'This needs your own AI. Choose one in Settings.',
    ])
  })

  it('the schedules failure with max names the cap and leads to the plans', () => {
    expect(planLimitFailure({ ok: false, code: 'plan_limit', limit: 'schedules', max: 3, upgrade: true, message: 'Free includes 3 schedules.' })).toEqual({ limit: 'schedules', max: 3, message: 'Free includes 3 schedules.' })
    const { container } = render(<PlanLimitNotice limit="schedules" max={3} />)
    expect(container).toHaveTextContent('Free includes 3 scheduled tasks. Plus and Pro have no limit.') // RULED 2026-12-23: PAY2 spec 3.3
    expect(within(container).getByRole('button', { name: 'See plans' })).toBeInTheDocument()
    void HOME_P
  })
})
