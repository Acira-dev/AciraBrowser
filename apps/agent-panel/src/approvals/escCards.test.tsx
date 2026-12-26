// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW L2 / L3: Escape on the cards. On the "Always allow" confirm card it presses Cancel and brings the question back and never counts toward stopping the task; on the question itself the first Escape
// says in the card what a second one does; nothing is ever allowed by Escape. "Change it" on the plan has a way back (Escape, or its own key again) that keeps the request; only Not now refuses.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { installKeyboard, resetEscForTests } from '../app/keyboard'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { PermissionCard } from '../permissions/PermissionCard'
import { openChange } from '../permissions/testMay'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase',
  values: { label: 'Place order', amount: '$18.40', destination: 'Home' }, origin: 'https://bluebottle.com', frameSeq: 2, box: { x: 10, y: 10, width: 50, height: 20 },
  ruleIds: ['floor.purchase'], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny', 'always_site'], notInRequest: false, agentSays: 'Ready to order.', ...over,
})
let invoke: ReturnType<typeof vi.fn>, off: () => void
beforeEach(() => {
  vi.useFakeTimers(); resetRunsForTests(); resetEscForTests()
  invoke = vi.fn(async () => ({ ok: true, status: 'applied' }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
  setRegistryForTests(buildRegistry({}))
  ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'awaiting_approval' }])
  appStore.set(s => ({ ...s, chatId: 'c1', replayRunId: undefined, activityRunId: undefined, settings: {} }))
  off = installKeyboard()
})
afterEach(() => { off(); resetEscForTests(); resetRunsForTests(); setIpcForTests(undefined); setRegistryForTests(undefined); vi.useRealTimers() })
const esc = (at: Element = document.body) => act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
/** an element outside every card that has the focus: an Escape from there belongs to something else (another sheet, the header menu) */
const elsewhere = () => { const b = document.createElement('button'); document.body.append(b); b.focus(); return b }
const stopped = () => invoke.mock.calls.some(c => c[0] === 'stop')
const answered = () => invoke.mock.calls.some(c => c[0] === 'approval.answer')

describe('L2: Escape on the cards', () => {
  it('the question card: the first Escape shows "Press Esc again to stop" in the card, the second stops, and nothing is answered', () => {
    render(<ApprovalCard approval={req()} />)
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.queryByTestId('esc-hint')).toBeNull()
    esc()
    expect(screen.getByTestId('esc-hint')).toHaveTextContent(/Esc again to stop/i)
    expect(stopped()).toBe(false)
    esc()
    expect(stopped()).toBe(true); expect(answered()).toBe(false)
  })
  it('the "Always allow" confirm card: Escape presses Cancel, the question is back, and Escape never counts toward stopping', async () => {
    render(<ApprovalCard approval={req()} />)
    act(() => { vi.advanceTimersByTime(400) })
    fireEvent.click(screen.getByText('This time'))
    fireEvent.click(screen.getByText('Always here'))
    act(() => { vi.advanceTimersByTime(400) })
    await act(async () => { fireEvent.click(screen.getByText('Pay $18.40')) })
    expect(screen.getByTestId('confirm-actions')).toBeInTheDocument()
    esc(elsewhere()) // not this card's: an Escape from elsewhere (another sheet, the header menu) is left alone (security review L-3)
    expect(screen.getByTestId('confirm-actions')).toBeInTheDocument()
    esc(screen.getByTestId('confirm-actions'))
    expect(screen.queryByTestId('confirm-actions')).toBeNull()
    expect(screen.getByText('Pay $18.40')).toBeInTheDocument() // the question is back
    expect(stopped()).toBe(false); expect(answered()).toBe(false)
    expect(screen.queryByTestId('esc-hint')).toBeNull() // that Escape did not arm Stop
    esc() // a first Escape of the two that stop, on the question itself
    expect(screen.getByTestId('esc-hint')).toBeInTheDocument(); expect(stopped()).toBe(false)
  })
})

describe('L3: "Change it" has a way back', () => {
  // the limit starts at Block, so the person LOOSENS it (to Allow): the case that matters
  const rule = { id: 'r1', revision: 1, layer: 'default', scope: 'general', actionClass: 'input_text', decision: 'block', locked: false, source: 'acira_default', createdAt: 0 }
  const base = { cardId: 'k1', runId: 'r1', revision: 1, sites: ['https://bluebottle.com'], profiles: [], hiddenDefaults: 0, state: 'draft', rows: [{ rule, provenance: 'acira_default', suggested: false, source: 'default', label: 'Type into fields' }], plan: ['Open the shop', 'Find the print', 'Add it to the basket'], raisedBy: 'engine' }
  // the core as the card sees it: an edit of a limit comes back, when it is let go, as the changed card (or is refused)
  let current: typeof base, gate: Array<() => void>, hold: boolean, refuse: boolean
  const answerEdits = () => invoke.mockImplementation(async (name: string, arg: { edits?: Array<{ ruleId: string; decision?: string }> }) => {
    if (name !== 'card.edit') return { ok: true, status: 'applied' }
    if (hold) await new Promise<void>(r => { gate.push(r) })
    if (refuse && arg.edits?.[0]?.decision === 'block') throw new Error('refused')
    current = { ...current, rows: current.rows.map(r => { const e = arg.edits?.find(x => x.ruleId === r.rule.id); return e?.decision ? { ...r, rule: { ...r.rule, decision: e.decision } } : r }) } as never; return current
  })
  const letGo = async () => { await act(async () => { gate.splice(0).forEach(g => g()); await Promise.resolve() }) }
  const apply = () => invoke.mock.calls.filter(c => c[0] === 'card.apply').map(c => c[1] as { plan?: string[] })
  const edits = () => invoke.mock.calls.filter(c => c[0] === 'card.edit').map(c => (c[1] as { edits: Array<{ ruleId: string; decision?: string }> }).edits[0]!)
  const run = () => screen.getByRole('button', { name: /^Run/ })
  const loosen = async () => { fireEvent.click(screen.getByTestId('card-options-toggle')); await act(async () => { fireEvent.click(within(screen.getByRole('radiogroup', { name: /Type into fields/ })).getByRole('radio', { name: 'Allow' })) }) }
  const closeMay = () => fireEvent.keyDown(screen.getByTestId('card-options-body'), { key: 'Escape' }) // "What it may do" closes with its own Escape
  // the same four edits: a step deleted, one reworded, the task's words changed in the field (closed unsaved), one limit loosened
  const edit = async () => {
    fireEvent.click(screen.getByText('Open the shop')); fireEvent.click(screen.getByRole('button', { name: 'Delete plan step 1' }))
    fireEvent.click(screen.getByText('Add it to the basket')); fireEvent.change(screen.getByRole('textbox', { name: 'Plan step 2' }), { target: { value: 'Put it in the basket and stop' } })
    fireEvent.blur(screen.getByRole('textbox', { name: 'Plan step 2' }))
    fireEvent.click(screen.getByTestId('card-pencil')); const words = screen.getByRole('textbox', { name: /what acira will do/i }); fireEvent.change(words, { target: { value: 'Something else entirely' } }); fireEvent.keyDown(words, { key: 'Escape' })
    await loosen(); closeMay()
  }
  beforeEach(() => { current = JSON.parse(JSON.stringify(base)); gate = []; hold = false; refuse = false; answerEdits() })
  const render1 = () => render(<PermissionCard card={JSON.parse(JSON.stringify(base)) as never} chatId="c1" task="Buy the print" interactive />)
  const escCard = () => esc(screen.getByTestId('card-change-open'))

  it('Escape backs out: the lines, the words and the limit are as they were when "Change it" was pressed, and Run sends the original', async () => {
    render1(); openChange(); await edit()
    expect(edits().map(e => e.decision)).toEqual(['allow'])
    esc(elsewhere()); expect(screen.getByText('Add a step')).toBeInTheDocument() // an Escape from elsewhere is not this card's
    escCard()
    expect(screen.queryByText('Add a step')).toBeNull(); expect(screen.getByTestId('card-change')).toBeInTheDocument()
    await act(async () => { await Promise.resolve() })
    expect(edits().map(e => e.decision)).toEqual(['allow', 'block']) // the limit is put back
    expect(screen.getByText('Find the print')).toBeInTheDocument(); expect(screen.getByText('Add it to the basket')).toBeInTheDocument(); expect(screen.getByText('Open the shop')).toBeInTheDocument()
    expect(invoke.mock.calls.some(c => c[0] === 'chats.rename' || c[0] === 'stop')).toBe(false)
    await act(async () => { fireEvent.click(run()) })
    expect(apply()[0]!.plan).toEqual(['Open the shop', 'Find the print', 'Add it to the basket'])
  })
  it('its own key is "done": the edits stay, no limit is put back, and Run sends the edited plan', async () => {
    render1(); openChange(); await edit()
    fireEvent.click(screen.getByTestId('card-change-open'))
    expect(screen.queryByText('Add a step')).toBeNull()
    expect(edits().map(e => e.decision)).toEqual(['allow'])
    await act(async () => { fireEvent.click(run()) })
    expect(apply()[0]!.plan).toEqual(['Find the print', 'Put it in the basket and stop'])
  })
  it('a SLOW edit: Escape before it has come back waits for it, then puts the limit back; Run is off the whole time and the loosened limit never runs', async () => {
    render1(); openChange(); hold = true
    await loosen(); closeMay(); expect(run()).toBeDisabled() // the edit is on its way
    escCard()
    expect(run()).toBeDisabled(); await act(async () => { fireEvent.click(run()) }); expect(apply()).toHaveLength(0)
    await letGo() // the loosening lands...
    await letGo() // ...and the restore after it
    await act(async () => { await Promise.resolve() })
    expect(edits().map(e => e.decision)).toEqual(['allow', 'block'])
    expect(current.rows[0]!.rule.decision).toBe('block'); expect(run()).not.toBeDisabled()
    await act(async () => { fireEvent.click(run()) }); expect(apply()).toHaveLength(1)
  })
  it('a restore that FAILS keeps Run off with the plain line on the card; reopening Change it is the person deciding', async () => {
    render1(); openChange(); await loosen(); closeMay()
    refuse = true
    escCard(); await act(async () => { await Promise.resolve() }); await act(async () => { await Promise.resolve() })
    expect(current.rows[0]!.rule.decision).toBe('allow') // it is still loosened
    expect(run()).toBeDisabled(); expect(screen.getByText(/could not be put back/i)).toBeInTheDocument()
    await act(async () => { fireEvent.click(run()) }); expect(apply()).toHaveLength(0)
    refuse = false; openChange(); expect(run()).not.toBeDisabled() // the person decides again
  })
  it('a restore overtaken by a revision that still carries the loosened value keeps Run off until the card holds the old value again', async () => {
    const view = render1(); openChange(); await loosen(); closeMay()
    hold = true; escCard(); await act(async () => { await Promise.resolve() })
    const revision = (decision: string, n: number) => { const c = JSON.parse(JSON.stringify(base)); c.cardId = 'k1_' + n; c.revision = n; c.rows[0].rule.decision = decision; return c }
    view.rerender(<PermissionCard card={revision('allow', 2) as never} chatId="c1" task="Buy the print" interactive />) // a newer card of the same run, still loosened
    await letGo(); await letGo(); await act(async () => { await Promise.resolve() })
    expect(run()).toBeDisabled()
    view.rerender(<PermissionCard card={revision('block', 3) as never} chatId="c1" task="Buy the print" interactive />) // now the card holds the old value
    await act(async () => { await Promise.resolve() })
    expect(run()).not.toBeDisabled()
  })
  it('Not now stays one press away and is the only refusal', () => {
    render1(); openChange(); expect(screen.getByTestId('card-notnow')).toBeInTheDocument()
    escCard(); expect(screen.getByTestId('card-notnow')).toBeInTheDocument()
    expect(invoke.mock.calls.some(c => /deny|cancel/i.test(String(c[0])))).toBe(false)
  })
  it('an Escape on the page body is this card\'s when it is the only card being changed; it is nobody\'s once another card is in confirm', () => {
    render1(); openChange(); (document.activeElement as HTMLElement | null)?.blur?.()
    esc(document.body)
    expect(screen.queryByText('Add a step')).toBeNull()
  })
})
