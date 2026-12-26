// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// F30 Activity and F31 receipt breakdown, computed from ledger events only.
import { setLocale } from '@browser/i18n'
import { LOCALES } from '@browser/i18n/locales'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, openActivityForChat } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { ActivitySheet } from './ActivitySheet'
import { applyFilter, buildActivity, filterCounts, receiptBreakdown, ruleWords } from './activity'
import { formatCost, runCost } from './format'
import { sayText } from '../ui/tr'
import { ResultFooter } from './RunBlock'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const WORK: ProfileRef = { profileId: 'p2', label: 'B', name: 'Work', home: false }
const b = (seq: number, runId = 'r1', chatId = 'c1') => ({ runId, chatId, seq, at: 10_000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent> = {}): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'navigate', profile: HOME, summary: 'Browsed a.com', delivery: 'done', ...over } })
const approval = (id: string): ApprovalRequest => ({ id, runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase', values: { name: 'Place order' }, origin: 'https://shop.example', ruleIds: ['floor.purchase'], whyTpl: 'why.default.purchase', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false })
const receipt = { durationMs: 72_000, steps: 6, approvals: 2, blocked: 1, autoCleared: 1, asked: 2, profilesUsed: [HOME, WORK], secretsToAi: 0 as const, sentWithoutOk: 0 as const, unknownOutcomes: 0 }

function fullRun(): RunEvent[] {
  return [
    { ...b(1), type: 'run.state', state: 'running' },
    step(2, { summary: 'Browsed shop.example', kind: 'navigate', origin: 'https://shop.example', verdict: 'allow', decidedBy: 'rule', actionClass: 'navigate' }),
    step(3, { summary: 'Read the page as Work (B)', kind: 'read', profile: WORK, verdict: 'allow', decidedBy: 'rule', actionClass: 'read' }),
    step(4, { summary: 'Typing a card number', kind: 'type', actionClass: 'payment_entry', verdict: 'block', decidedBy: 'rule', ruleIds: ['floor.payment_entry'], delivery: 'not_sent' }),
    { ...b(5), type: 'quarantine.opened', caseId: 'k1', workerId: 'w0', profile: HOME, triggers: ['unknown_action'], stage: 'evidence' },
    { ...b(6), type: 'quarantine.decided', summary: { caseId: 'k1', workerId: 'w0', profile: HOME, triggers: ['unknown_action'], decision: { outcome: 'allow', ruleIds: ['A3'], tpl: 'q', caseId: 'k1' }, decidedBy: 'engine', latencyMs: 1800 } },
    step(7, { summary: 'Clicked the unfamiliar button', kind: 'click', verdict: 'quarantine', decidedBy: 'quarantine_engine', ruleIds: ['A3'], actionClass: 'unknown' }),
    { ...b(8), type: 'approval.requested', approval: approval('a1') },
    { ...b(9), type: 'approval.resolved', id: 'a1', choice: 'deny', via: 'panel' },
    step(10, { summary: 'Place order', kind: 'click', actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', delivery: 'not_sent' }),
    { ...b(11), type: 'approval.requested', approval: approval('a2') },
    { ...b(12), type: 'approval.resolved', id: 'a2', choice: 'allow_once', via: 'phone' },
    step(13, { summary: 'Place order', kind: 'click', actionClass: 'purchase', verdict: 'ask', decidedBy: 'phone', delivery: 'unknown' }),
    { ...b(14), type: 'budget', steps: 6, maxSteps: 60, tokensIn: 12_000, tokensOut: 800, elapsedMs: 72_000, costMicroUsd: 42_000 },
    { ...b(15), type: 'receipt', receipt },
    { ...b(16), type: 'run.state', state: 'done' },
  ]
}

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  resetRunsForTests()
  setIpcForTests({ invoke: vi.fn(async () => ({ ok: true })) as never })
})
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

describe('activity model', () => {
  it('lists every step in order, including blocked, denied and auto-decided ones, with account, delivery and rule ids', () => {
    ingestEvents(fullRun())
    const rows = buildActivity(runsStore.get().runs.r1!)
    expect(rows.map(r => r.title)).toEqual([
      'Browsed shop.example', 'Read the page as Work (B)', 'Typing a card number', 'Checked and cleared', 'Clicked the unfamiliar button',
      'Denied: Place an order', 'Place order', 'Allowed once: Place an order', 'Place order',
    ])
    expect(rows.map(r => r.offsetMs)).toEqual([...rows.map(r => r.offsetMs)].sort((a, c) => a - c))
    const typing = rows[2]!
    expect(typing).toMatchObject({ tone: 'blocked', delivery: 'not_sent', ruleIds: ['floor.payment_entry'] })
    // RULED 16 Dec 2026 (DSNB10, the team: ONE count of steps): a refused attempt never ran, so it is no "Steps" chip row (it stays in "all" and under Blocked); the chip counts what the running view and the end line count
    expect(typing.filters).toEqual(['blocked'])
    expect(typing.why).toEqual(expect.arrayContaining(['A rule decided', 'Rule: Passwords and card numbers', 'It was not sent.']))
    expect(rows[1]!.profile).toBe(WORK)
    expect(rows[4]!.filters).toEqual(expect.arrayContaining(['checked'])) // auto-decided by the safety check
    expect(rows[4]!.why).toEqual(expect.arrayContaining(['The safety check decided', 'Rule: Buttons Acira can’t identify']))
    expect(rows[8]!.delivery).toBe('unknown')
    expect(rows[8]!.why.at(-1)).toBe('The outcome is not confirmed. Check the site before retrying.')
  })

  it('POLISH: a rule shows in plain words (its action family); an id with no words of its own shows nothing, never the raw id', () => {
    expect(ruleWords(['default.ask_first.tab_open'], 'tab_open')).toBe('Read and browse pages')
    expect(ruleWords(['default.ask_first.click'], undefined)).toBe('Click on pages')
    expect(ruleWords(['some.internal.rule_x'], undefined)).toBeUndefined()
    expect(ruleWords(undefined, undefined)).toBeUndefined()
    ingestEvents([step(1, { summary: 'Opened a tab', kind: 'tab_open', actionClass: 'tab_open', ruleIds: ['default.ask_first.tab_open'] }), step(2, { summary: 'Did x', ruleIds: ['some.internal.rule_x'], actionClass: undefined })])
    const rows = buildActivity(runsStore.get().runs['r1']!)
    expect(JSON.stringify(rows.map(r => r.why))).not.toMatch(/default\.ask_first|internal\.rule_x/)
    expect(rows[0]!.why).toContain('Rule: Read and browse pages')
  })
  it('UX1 D: a refusal of the data rule of the engine names that rule in plain words, never the action family of the step (a web search is classed read)', () => {
    expect(ruleWords(['default.ask_first.read', 'egress.private_data'], 'read')).toBe('information from this task stays in this task')
    expect(ruleWords(['egress.cap'], 'read')).toBe('information from this task stays in this task')
    ingestEvents([step(1, { summary: 'Held back', kind: 'meta', actionClass: 'read', verdict: 'block', decidedBy: 'rule', ruleIds: ['default.ask_first.read', 'egress.private_data'], delivery: 'not_sent' })])
    const why = buildActivity(runsStore.get().runs['r1']!)[0]!.why
    expect(why).toContain('Rule: information from this task stays in this task')
    expect(why.join(' ')).not.toMatch(/Read and browse/)
  })
  it('UX1 D: the held-back sentence of a task with no plan does not speak of a plan; the one of a task with a plan still does', () => {
    const open = sayText({ id: 'say.step.out.held_private_open', p: { do: 'search the web' } }, 'x')
    expect(open).toBe('Held back by Acira: search the web would have sent words chosen by the AI after it read a page Acira could not confirm as public. Nothing was sent.')
    expect(open).not.toMatch(/plan/i)
    expect(sayText({ id: 'say.step.out.held_private', p: { do: 'search the web' } }, 'x')).toMatch(/add it to the plan/)
  })
  it('a decided quarantine case replaces its opened line', () => {
    ingestEvents(fullRun())
    const q = buildActivity(runsStore.get().runs.r1!).filter(r => r.kind === 'quarantine')
    expect(q).toHaveLength(1)
    expect(q[0]!.ruleIds).toEqual(['A3'])
  })

  it('filters by type and counts them', () => {
    ingestEvents(fullRun())
    const rows = buildActivity(runsStore.get().runs.r1!)
    const counts = filterCounts(rows)
    // RULED 16 Dec 2026 (DSNB10): Steps = the steps that happened (4 of the 6 rows: the blocked and the denied one never ran), the number the running view and the end line say
    expect(counts).toMatchObject({ steps: 4, blocked: 1, denied: 2, asked: 4, checked: 2 })
    expect(applyFilter(rows, 'blocked').map(r => r.title)).toEqual(['Typing a card number'])
    expect(applyFilter(rows, 'all')).toHaveLength(rows.length)
  })

  it('a task of less than a second has no "0:00": its time begins with when it was', () => {
    ingestEvents([{ runId: 'q1', chatId: 'c1', seq: 1, at: 5000, type: 'run.state', state: 'running' }, { runId: 'q1', chatId: 'c1', seq: 2, at: 5400, type: 'run.state', state: 'error' }] as never)
    const time = receiptBreakdown(runsStore.get().runs.q1!).find(r => r.label === 'Time')!
    expect(time.value).toMatch(/^Started /)
    expect([time.value, ...(time.detail ?? [])].join(' ')).not.toMatch(/0:00/)
  })
  it('the time row is in the panel\'s own language: worked, started and finished', async () => {
    ingestEvents(fullRun())
    const said = () => { const t = receiptBreakdown(runsStore.get().runs.r1!)[0]!; return [t.value, ...(t.detail ?? [])].join(' | ') }
    expect(said()).toMatch(/^Worked 1:10 \| .*Started \d.* \| Finished \d/)
    try { for (const { code } of LOCALES) if (code !== 'en') { await setLocale(code); expect(said(), code).toMatch(/1:10/); expect(said(), code).not.toMatch(/Worked|Started|Finished|Waited|[{}]/) } } finally { await setLocale('en') }
  })
  it('the receipt breakdown is derived from the events (time, steps by verb, asks, blocks, accounts, not confirmed, cost)', () => {
    ingestEvents(fullRun())
    const rows = receiptBreakdown(runsStore.get().runs.r1!)
    const by = Object.fromEntries(rows.map(r => [r.label, r]))
    // THR-2: the time is the time worked: the 2 s the run waited for the person at its approval are left out and shown beside it
    expect(by.Time!.value).toBe('Worked 1:10')
    expect(by.Time!.detail).toEqual(expect.arrayContaining(['Waited for you 0:02']))
    // UX pass FB: the count is the steps that happened (the fold and the receipt count the same); the blocked and the denied one never ran
    expect(by.Steps!.value).toBe('4')
    expect(by.Steps!.detail).toEqual(expect.arrayContaining(['Browsed: 1', 'Read: 1', 'Clicked: 2']))
    expect(by['You were asked']!.value).toBe('2')
    expect(by['You were asked']!.detail).toEqual(expect.arrayContaining(['Denied: 1', 'Allowed once: 1']))
    expect(by.Blocked!.detail).toEqual(['Type card details: 1'])
    expect(by['Checked and cleared']!.value).toBe('1')
    expect(by['Accounts used']!.detail).toEqual(expect.arrayContaining(['Personal (A): 3 steps', 'Work (B): 1 step']))
    expect(by['Not confirmed']!.value).toBe('1')
    expect(by.Cost!.value).toBe('about $0.04')
    expect(by.Cost!.detail).toEqual(['An estimate, not a charge', '12,000 tokens in, 800 out'])
  })

  it('cost is always an estimate: "about", never precise, and tolerant of both field names', () => {
    expect(formatCost(0.04)).toBe('about $0.04')
    expect(formatCost(0.004)).toBe('less than $0.01')
    expect(formatCost(2.5)).toBe('about $2.50')
    expect(formatCost(14.37)).toBe('about $14.4')
    expect(runCost({ costUsd: 0.12, tokensIn: 5, cachedInputTokens: 3 })).toEqual({ usd: 0.12, tokensIn: 5, tokensOut: undefined, cachedInputTokens: 3 })
    expect(runCost({ costMicroUsd: 250_000 })?.usd).toBe(0.25)
    expect(runCost(undefined)).toBeUndefined()
  })
})

describe('Activity sheet', () => {
  function open() {
    ingestEvents(fullRun())
    appStore.set(s => ({ ...s, activityRunId: 'r1' }))
    return render(<ActivitySheet />)
  }

  it('shows the entries with badge, delivery chip and rule ids; filters by type; expands Why', () => {
    open()
    const sheet = screen.getByRole('dialog', { name: 'Activity' })
    expect(within(sheet).getAllByRole('listitem').length).toBeGreaterThanOrEqual(9)
    const blocked = screen.getByText('Typing a card number').closest('li')!
    expect(blocked).toHaveTextContent('Not sent')
    // POLISH: plain words only; the raw rule id stays in the Audit log and the export
    expect(blocked).not.toHaveTextContent('floor.payment_entry')
    expect(blocked).not.toHaveTextContent(/rules:/)
    expect(blocked.querySelector('[data-profile="p1"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Blocked 1/ }))
    const list = screen.getByRole('list', { name: 'Activity log' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(within(list).getByRole('button', { name: /Why/ }))
    expect(within(list).getByText('Rule: Passwords and card numbers')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    expect(screen.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it("quarantine entries are drawn by D’s renderer (it carries D’s own Why / Details)", () => {
    const Quarantine = ({ event }: { event: RunEvent }) => <span data-testid="d-renderer">{event.type}</span>
    setRegistryForTests(buildRegistry({ d: { feature: { eventRenderers: { 'quarantine.decided': Quarantine as never } } } }))
    open()
    expect(screen.getByTestId('d-renderer')).toHaveTextContent('quarantine.decided')
  })

  it('Watch replay opens from the same place; export copies the redacted JSON; the sheet says it is read-only', async () => {
    const Replay = () => null
    setRegistryForTests(buildRegistry({ f: { feature: { ReplayView: Replay } } }))
    const invoke = vi.fn(async () => ({ runId: 'r1', redacted: true, events: [] }))
    setIpcForTests({ invoke: invoke as never })
    const write = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true })
    open()
    fireEvent.click(screen.getByRole('button', { name: /Watch replay/ }))
    expect(appStore.get().replayRunId).toBe('r1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Copy JSON/ })) })
    expect(invoke).toHaveBeenCalledWith('audit.export', { runId: 'r1' })
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"redacted": true'))
    expect(screen.getByText(/never runs anything again/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(appStore.get().activityRunId).toBeUndefined()
  })

  it('has a run picker when the chat has several runs', () => {
    ingestEvents([...fullRun(), { ...b(1, 'r2'), type: 'run.state', state: 'done' } as RunEvent])
    appStore.set(s => ({ ...s, activityRunId: 'r1' }))
    render(<ActivitySheet />)
    expect(screen.getByRole('button', { name: /^Run:/ })).toBeInTheDocument()
  })

  it('opens the latest run of a chat that is not loaded yet from the Chats list', async () => {
    const events = fullRun()
    setIpcForTests({ invoke: vi.fn(async (name: string) => (name === 'chats.get' ? { chat: { id: 'c1', title: 'x' }, messages: [], events } : undefined)) as never })
    expect(runsStore.get().order).toEqual([])
    await act(async () => { expect(await openActivityForChat('c1')).toBe(true) })
    expect(appStore.get().activityRunId).toBe('r1')
    expect(await openActivityForChat('missing')).toBe(false)
  })
})

describe('receipt: one line plus an expandable breakdown', () => {
  it('Details expands the event-derived breakdown; Activity opens the sheet', () => {
    ingestEvents(fullRun())
    render(<><ResultFooter runId="r1" part="facts" /><ResultFooter runId="r1" answer="done" /></>) // inside the line of the work, and under the answer
    expect(screen.queryByTestId('receipt-breakdown')).toBeNull()
    expect(screen.getByTestId('receipt-facts')).toHaveTextContent('Worked for 1:10')
    expect(screen.getByTestId('receipt')).not.toHaveTextContent('Worked for')
    fireEvent.click(screen.getByRole('button', { name: /Details/ }))
    const dl = screen.getByTestId('receipt-breakdown')
    expect(dl).toHaveTextContent('Cost')
    expect(dl).toHaveTextContent('about $0.04')
    expect(dl).toHaveTextContent('Type card details: 1')
    expect(screen.getByRole('button', { name: /Details|Hide details/ })).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('button', { name: /What it did/ }))
    expect(appStore.get().activityRunId).toBe('r1')
  })
})
