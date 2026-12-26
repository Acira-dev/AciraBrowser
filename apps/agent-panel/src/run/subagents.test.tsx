// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PAR-U3: the Subagents block, one helper's read-only view, and a helper's question in the main chat. Synthetic events only (the shapes of PAR-U1: `worker.state` with goal, site, startedAt, endedAt,
// resultLine; the state `idle` for a helper waiting its turn; `worker.say`). Nothing here launches the app.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { handleKeyDown, resetEscForTests } from '../app/keyboard'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { PendingApproval } from '../approvals/PendingApproval'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { SubagentSheet } from './SubagentView'
import { resetSubagentFoldsForTests, SubagentsBlock } from './SubagentsBlock'
import { buildSubRows, helperState, subCounts } from './subagents'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: 1000 + seq * 10, ...e }) as RunEvent
const runState = (state: string): RunEvent => ev({ type: 'run.state', state })
const worker = (no: number, state: string, extra: Record<string, unknown> = {}): RunEvent =>
  ev({ type: 'worker.state', workerId: `w${no}`, label: `Helper ${no}`, profile: HOME, state, goal: `Task of helper ${no}`, site: `site${no}.test`, ...extra })
const step = (no: number, summary: string, kind = 'navigate'): RunEvent =>
  ev({ type: 'step', step: { workerId: `w${no}`, tool: kind, kind, profile: HOME, summary, delivery: 'done', origin: `https://site${no}.test` } })
const say = (no: number, text: string): RunEvent => ev({ type: 'worker.say', workerId: `w${no}`, text })
const ask = (no: number, id = `a${no}`, over: Partial<ApprovalRequest> = {}): RunEvent => ev({
  type: 'approval.requested',
  approval: {
    id, runId: 'r1', workerId: `w${no}`, principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'input_text', tpl: 'approval.input_text',
    values: { kind: 'type', role: 'textbox', name: 'Search', label: 'Search', field: 'Search', text: 'salt', site: `https://site${no}.test` },
    origin: `https://site${no}.test`, ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny', 'allow_task'], notInRequest: false, ...over,
  },
})
const run = () => runsStore.get().runs.r1!
const rowOf = (no: number): HTMLElement => document.querySelector<HTMLElement>(`[data-testid="subagent-row"][data-worker="w${no}"]`)!
const rows = (): string[] => Array.from(document.querySelectorAll('[data-testid="subagent-row"]')).map(r => r.getAttribute('data-worker')!)
const openBtn = (no: number): HTMLElement => rowOf(no).querySelector<HTMLElement>('.ap-sub__open')!
const preset = (el: Element | null): string | null | undefined => el?.querySelector('canvas')?.getAttribute('data-preset')

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  seq = 0
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  setRegistryForTests(buildRegistry({}))
  resetRunsForTests()
  resetSubagentFoldsForTests()
  resetEscForTests()
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', viewHelper: undefined, replayRunId: undefined, activityRunId: undefined, settings: {}, chats: [{ id: 'c1', title: 'Compare steak prices' } as never] }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined); appStore.set(s => ({ ...s, viewHelper: undefined })) })

const three = (): RunEvent[] => [runState('running'), worker(1, 'running', { startedAt: 1000 }), worker(2, 'running', { startedAt: 1000 }), worker(3, 'done', { startedAt: 1000, endedAt: 43_000, resultLine: 'Found 3 steaks under $12' })]

describe('derivation from the events', () => {
  it('a helper that waits for its turn is idle, one with a pending question needs the person, an ended one is done / stopped / failed', () => {
    ingestEvents([runState('running'), worker(1, 'running'), worker(2, 'idle'), worker(3, 'running'), worker(4, 'done'), worker(5, 'stopped'), worker(6, 'error'), ask(3)])
    const states = Object.fromEntries(Object.values(run().workers).map(w => [w.workerId, helperState(run(), w)]))
    expect(states).toEqual({ w1: 'working', w2: 'waiting', w3: 'needs', w4: 'done', w5: 'stopped', w6: 'failed' })
    expect(subCounts(buildSubRows(run()))).toEqual({ needs: 1, working: 1, waiting: 1, done: 1, stopped: 1, failed: 1 })
  })
  it('a helper still live when its run ended reads stopped, never working (its own end event never came)', () => {
    ingestEvents([runState('running'), worker(1, 'running'), runState('stopped')])
    expect(helperState(run(), run().workers.w1!)).toBe('stopped')
  })
  it('worker.state keeps what an earlier state said (goal, site, start) and worker.say never lands in the main timeline', () => {
    ingestEvents([runState('running'), worker(1, 'idle', {}), worker(1, 'running', { startedAt: 5000 }), say(1, 'Looking at the first result'), worker(1, 'done', { endedAt: 9000, resultLine: 'Done: 12 dollars' })])
    const w = run().workers.w1!
    expect(w).toMatchObject({ goal: 'Task of helper 1', site: 'site1.test', startedAt: 5000, endedAt: 9000, resultLine: 'Done: 12 dollars', state: 'done' })
    expect(w.says?.map(s => s.text)).toEqual(['Looking at the first result'])
    expect(run().timeline.some(t => t.kind === 'event' && t.event.type === 'worker.say')).toBe(false)
  })
})

describe('the Subagents block', () => {
  it('is not drawn at all when the run has no helper (no empty header)', () => {
    ingestEvents([runState('running'), step(1, 'Opened a page')])
    const { container } = render(<SubagentsBlock run={run()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('counts the helpers in the header: "Subagents · 2 working · 1 done", and "· N need you" first when a helper waits for the person', () => {
    ingestEvents(three())
    const { rerender } = render(<SubagentsBlock run={run()} />)
    expect(screen.getByRole('button', { name: /Subagents/ })).toHaveTextContent('Subagents · 2 working · 1 done')
    ingestEvents([ask(2)])
    rerender(<SubagentsBlock run={run()} />)
    expect(screen.getByRole('button', { name: /Subagents/ })).toHaveTextContent('Subagents · 1 needs you · 1 working · 1 done')
    ingestEvents([ask(1)])
    rerender(<SubagentsBlock run={run()} />)
    expect(screen.getByRole('button', { name: /Subagents/ })).toHaveTextContent('Subagents · 2 need you · 1 done')
  })

  it('groups the rows Needs you, Working, Waiting, then the ended ones; each row shows its label, its site, its state and the live last line', () => {
    ingestEvents([runState('running'), worker(1, 'done', { startedAt: 1000, endedAt: 43_000, resultLine: 'Found 3 steaks under $12' }), worker(2, 'idle'), worker(3, 'running', { startedAt: 1000 }), worker(4, 'running', { startedAt: 1000 }), step(3, 'Opened the search results'), say(3, 'Comparing the first three prices'), ask(4)])
    render(<SubagentsBlock run={run()} />)
    expect(rows()).toEqual(['w4', 'w3', 'w2', 'w1'])
    expect(rowOf(4)).toHaveTextContent('Needs your OK')
    expect(rowOf(3)).toHaveTextContent('Task of helper 3')
    expect(rowOf(3)).toHaveTextContent('site3.test')
    expect(rowOf(3)).toHaveTextContent('Comparing the first three prices') // the helper's own line is newer than its step
    expect(rowOf(2)).toHaveTextContent('Waiting its turn')
    // a finished helper folds to its result line, with the time it took
    expect(rowOf(1)).toHaveTextContent('Found 3 steaks under $12')
    expect(rowOf(1)).toHaveTextContent('0:42')
  })

  it('a step newer than the helper’s last line is the live line', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), say(1, 'Looking around'), step(1, 'Opened the cart page')])
    render(<SubagentsBlock run={run()} />)
    expect(rowOf(1)).toHaveTextContent('Opened the cart page')
    expect(rowOf(1)).not.toHaveTextContent('Looking around')
  })

  it('folds behind "Show all" past four rows, but a row that needs the person is never folded away', () => {
    ingestEvents([runState('running'), ...[1, 2, 3, 4, 5].map(n => worker(n, 'running', { startedAt: 1000 })), worker(6, 'running', { startedAt: 1000 }), ask(6)])
    render(<SubagentsBlock run={run()} />)
    expect(rows()).toEqual(['w6', 'w1', 'w2', 'w3', 'w4'].slice(0, 4)) // needs first, then three of the working
    expect(rows()).toContain('w6')
    const more = screen.getByRole('button', { name: 'Show all 6' })
    fireEvent.click(more)
    expect(rows()).toHaveLength(6)
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(rows()).toHaveLength(4)
  })

  it('five rows with none needing the person: four show, one is behind "Show all"', () => {
    ingestEvents([runState('running'), ...[1, 2, 3, 4, 5].map(n => worker(n, 'running', { startedAt: 1000 }))])
    render(<SubagentsBlock run={run()} />)
    expect(rows()).toHaveLength(4)
    expect(screen.getByRole('button', { name: 'Show all 5' })).toBeInTheDocument()
  })

  it('the dot matrix moves only on a row that really works: still (at rest) for waiting, needs-you and stopping; a check, a square or a cross for the ended ones', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), worker(2, 'idle'), worker(3, 'running', { startedAt: 1000 }), worker(4, 'done', { startedAt: 1000, endedAt: 2000 }), worker(5, 'stopped', { startedAt: 1000, endedAt: 2000 }), worker(6, 'error', { startedAt: 1000, endedAt: 2000 }), ask(3), step(1, 'Read the page', 'read')])
    render(<SubagentsBlock run={run()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 6' }))
    expect(preset(rowOf(1))).toBe('scan') // working, and its last step reads a page
    expect(preset(rowOf(2))).toBe('mark') // waiting its turn: steady
    expect(preset(rowOf(3))).toBe('mark') // waiting for the person: steady (the card in the chat is the signal)
    for (const n of [4, 5, 6]) expect(rowOf(n).querySelector('canvas')).toBeNull()
    expect(rowOf(4).querySelector('svg')).not.toBeNull()
    expect(rowOf(5).querySelector('.ap-stop-glyph')).not.toBeNull()
    // the header's mark moves while one works, and is gone when none does
    const head = screen.getByRole('button', { name: /Subagents/ })
    expect(preset(head)).toBe('loader')
  })

  it('a stepping working row (not reading) loads; with nobody working the header has no mark', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), step(1, 'Opened a page')])
    const { rerender } = render(<SubagentsBlock run={run()} />)
    expect(preset(rowOf(1))).toBe('loader')
    ingestEvents([worker(1, 'done', { endedAt: 4000, resultLine: 'ok' })])
    rerender(<SubagentsBlock run={run()} />)
    expect(preset(screen.getByRole('button', { name: /Subagents/ }))).toBeUndefined()
  })

  it('open while a helper is live; folded to its header line when all ended; the person’s click holds, and a new state never opens a folded block', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 })])
    const { rerender } = render(<SubagentsBlock run={run()} />)
    expect(rows()).toEqual(['w1'])
    // the person folds it; then a question arrives: it stays folded (the count says so)
    fireEvent.click(screen.getByRole('button', { name: /Subagents/ }))
    expect(rows()).toEqual([])
    ingestEvents([ask(1)])
    rerender(<SubagentsBlock run={run()} />)
    expect(rows()).toEqual([])
    expect(screen.getByRole('button', { name: /Subagents/ })).toHaveTextContent('1 needs you')
    // an untouched block of an ended run is one line
    resetRunsForTests(); resetSubagentFoldsForTests()
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), worker(2, 'done', { startedAt: 1000, endedAt: 3000, resultLine: 'ok' }), worker(1, 'done', { endedAt: 5000, resultLine: 'ok too' }), runState('done')])
    rerender(<SubagentsBlock run={run()} />)
    expect(rows()).toEqual([])
    expect(screen.getByRole('button', { name: /Subagents/ })).toHaveTextContent('Subagents · 2 done')
    fireEvent.click(screen.getByRole('button', { name: /Subagents/ }))
    expect(rows()).toEqual(['w1', 'w2'])
  })

  it('when the run was stopped, every helper still shown live is stopped and nothing moves', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), worker(2, 'idle'), runState('stopped')])
    render(<SubagentsBlock run={run()} />)
    fireEvent.click(screen.getByRole('button', { name: /Subagents/ })) // an ended run's block is folded: open it to look
    expect(rowOf(1)).toHaveAttribute('data-state', 'stopped')
    expect(rowOf(2)).toHaveAttribute('data-state', 'stopped')
    expect(document.querySelector('canvas[data-preset="loader"], canvas[data-preset="scan"]')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Stop / })).toBeNull()
  })

  it('hostile text from a helper is plain text: markup is not drawn, invisible characters are dropped, long lines are cut', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000, goal: '<img src=x onerror=alert(1)> cheap steak' }), say(1, `<b>bold</b>​ ${'x'.repeat(400)}`)])
    render(<SubagentsBlock run={run()} />)
    expect(document.querySelector('[data-testid="subagents"] img')).toBeNull()
    expect(document.querySelector('[data-testid="subagents"] b')).toBeNull()
    expect(rowOf(1).textContent).toContain('<b>bold</b>')
    expect(rowOf(1).textContent!.length).toBeLessThan(300)
  })
})

describe('Stop', () => {
  it('a row’s Stop asks first; "Keep working" leaves everything as it was; "Stop" stops that helper only and the row says Stopping…', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), worker(2, 'running', { startedAt: 1000 })])
    render(<SubagentsBlock run={run()} />)
    fireEvent.click(within(rowOf(2)).getByRole('button', { name: 'Stop Task of helper 2' }))
    expect(screen.getByTestId('sub-confirm')).toHaveTextContent('Stop Task of helper 2?')
    expect(invoke).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep working' }))
    expect(screen.queryByTestId('sub-confirm')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
    fireEvent.click(within(rowOf(2)).getByRole('button', { name: 'Stop Task of helper 2' }))
    fireEvent.click(within(screen.getByTestId('sub-confirm')).getByRole('button', { name: 'Stop' }))
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('stop', { runId: 'r1', workerId: 'w2' })
    expect(invoke).not.toHaveBeenCalledWith('stop', { runId: 'r1', chatId: 'c1' })
    expect(rowOf(2)).toHaveTextContent('Stopping…')
    expect(rowOf(1)).toHaveAttribute('data-state', 'working') // the others keep going
  })

  it('Esc in the confirm is its Cancel, not the task’s Stop', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 })])
    render(<SubagentsBlock run={run()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop Task of helper 1' }))
    fireEvent.keyDown(screen.getByTestId('sub-confirm'), { key: 'Escape' })
    expect(screen.queryByTestId('sub-confirm')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('a helper that only waits for its turn can be stopped too; an ended one has no Stop', () => {
    ingestEvents([runState('running'), worker(1, 'idle'), worker(2, 'done', { startedAt: 1000, endedAt: 2000, resultLine: 'ok' })])
    render(<SubagentsBlock run={run()} />)
    expect(within(rowOf(1)).getByRole('button', { name: 'Stop Task of helper 1' })).toBeInTheDocument()
    expect(within(rowOf(2)).queryByRole('button', { name: /^Stop / })).toBeNull()
  })

  it('when the person stopped the whole task, the helper rows read Stopping… while it ends', () => {
    ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), runState('stopping')])
    render(<SubagentsBlock run={run()} />)
    expect(rowOf(1)).toHaveTextContent('Stopping…')
  })
})

describe('a helper’s own view', () => {
  const setup = () => {
    ingestEvents([...three(), step(1, 'Opened site1.test'), say(1, 'The cheapest is the ribeye'), step(2, 'Typed the search'), ask(1), ev({ type: 'approval.resolved', id: 'a1', choice: 'allow_once', via: 'panel' }), step(1, 'Read the product page', 'read')])
    return render(<><SubagentsBlock run={run()} /><SubagentSheet /></>)
  }

  it('opens only when the person clicks the row, in the same panel: Back at the top, its own steps and lines, no message box', () => {
    setup()
    expect(screen.queryByTestId('subagent-view')).toBeNull()
    expect(appStore.get().viewHelper).toBeUndefined()
    fireEvent.click(openBtn(1))
    expect(appStore.get().viewHelper).toEqual({ runId: 'r1', workerId: 'w1', chatId: 'c1' })
    const view = screen.getByTestId('subagent-view')
    expect(within(view).getAllByRole('button', { name: 'Back' })).toHaveLength(2) // Back at the top, and again in the footer
    expect(view.querySelector('header')!.querySelector('button')).toHaveAccessibleName('Back')
    expect(view.querySelector('h2')).toHaveTextContent('Task of helper 1')
    expect(view).toHaveTextContent('Compare steak prices') // the breadcrumb: the task, then the helper
    expect(view).toHaveTextContent('Opened site1.test')
    expect(view).toHaveTextContent('The cheapest is the ribeye')
    expect(view).toHaveTextContent('Read the product page')
    expect(view).not.toHaveTextContent('Typed the search') // another helper's step
    expect(within(view).queryByRole('textbox')).toBeNull()
    expect(view.querySelector('textarea, input')).toBeNull()
  })

  it('Back (and Esc) close it; focus returns to the row; the main chat’s draft and scroll position are exactly as they were', () => {
    function Chat() {
      const [draft, setDraft] = useState('')
      return (
        <div className="app">
          <div data-testid="chat-scroll" style={{ overflow: 'auto', height: 100 }}>
            <textarea aria-label="draft" value={draft} onChange={e => setDraft(e.target.value)} />
            <SubagentsBlock run={run()} />
          </div>
          <SubagentSheet />
        </div>
      )
    }
    ingestEvents(three())
    render(<Chat />)
    const box = screen.getByLabelText('draft') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'half a sentence' } })
    const scroller = screen.getByTestId('chat-scroll')
    scroller.scrollTop = 37
    const opener = openBtn(2)
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByTestId('subagent-view')).toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('subagent-view')).getAllByRole('button', { name: 'Back' })[0]!)
    expect(screen.queryByTestId('subagent-view')).toBeNull()
    expect((screen.getByLabelText('draft') as HTMLTextAreaElement)).toBe(box) // the same element: never re-created
    expect(box.value).toBe('half a sentence')
    expect(scroller.scrollTop).toBe(37)
    expect(document.activeElement).toBe(opener)
  })

  it('events arriving never change what is open: the view stays on its helper and shows the new lines; nothing else opens, scrolls or takes focus', () => {
    setup()
    fireEvent.click(openBtn(1))
    const before = appStore.get().viewHelper
    act(() => { ingestEvents([step(1, 'Added it to the list'), worker(2, 'done', { endedAt: 9000, resultLine: 'Done' }), worker(4, 'running', { startedAt: 5000 }), ask(4), say(2, 'late word')]) })
    expect(appStore.get().viewHelper).toEqual(before)
    const view = screen.getByTestId('subagent-view')
    expect(view.querySelector('h2')).toHaveTextContent('Task of helper 1')
    expect(view).toHaveTextContent('Added it to the list')
    expect(view).not.toHaveTextContent('late word')
  })

  it('a helper that asks shows a one-line pointer to the chat (the question is answered there), and "Go to the question" returns', () => {
    setup()
    act(() => { ingestEvents([ask(1, 'a9')]) })
    fireEvent.click(openBtn(1))
    const note = screen.getByTestId('subview-needs')
    expect(note).toHaveTextContent('Waiting for your answer in the chat')
    expect(within(screen.getByTestId('subagent-view')).queryByRole('button', { name: /^Allow/ })).toBeNull() // no card, no answer here
    fireEvent.click(within(note).getByRole('button', { name: 'Go to the question' }))
    expect(screen.queryByTestId('subagent-view')).toBeNull()
  })

  it('a live helper has Stop (with a confirm) in the footer; an ended one says Read only; the view of another chat closes', () => {
    setup()
    fireEvent.click(openBtn(2))
    const view = screen.getByTestId('subagent-view')
    fireEvent.click(within(view).getByRole('button', { name: 'Stop Task of helper 2' }))
    expect(invoke).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByTestId('sub-confirm')).getByRole('button', { name: 'Stop' }))
    expect(invoke).toHaveBeenCalledWith('stop', { runId: 'r1', workerId: 'w2' })
    act(() => { appStore.set(s => ({ ...s, viewHelper: { runId: 'r1', workerId: 'w3', chatId: 'c1' } })) })
    expect(screen.getByTestId('subagent-view')).toHaveTextContent('Read only')
    act(() => { appStore.set(s => ({ ...s, chatId: 'another' })) })
    expect(appStore.get().viewHelper).toBeUndefined()
  })

  it('a helper that is gone reads plainly, with Back', () => {
    setup()
    act(() => { appStore.set(s => ({ ...s, viewHelper: { runId: 'r1', workerId: 'w9', chatId: 'c1' } })) })
    expect(screen.getByTestId('subagent-view')).toHaveTextContent('This helper is no longer available.')
    expect(within(screen.getByTestId('subagent-view')).getAllByRole('button', { name: 'Back' }).length).toBeGreaterThan(0)
  })
})

describe('Esc', () => {
  it('closes a helper’s view first, and never counts toward the task’s Stop', () => {
    ingestEvents(three())
    appStore.set(s => ({ ...s, viewHelper: { runId: 'r1', workerId: 'w1', chatId: 'c1' } }))
    const esc = () => handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    esc()
    expect(appStore.get().viewHelper).toBeUndefined()
    esc() // arms the task's Stop (first press), does not stop it
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('a helper’s question in the main chat', () => {
  const asked = () => ingestEvents([runState('running'), worker(1, 'running', { startedAt: 1000 }), worker(2, 'running', { startedAt: 1000, site: 'amazon.com', goal: 'Add the ribeye' }), ask(2, 'a2')])

  it('is the usual card, labelled "Helper 2 · amazon.com" (also when it is the only question), with a View link that opens that helper and leaves the question waiting', () => {
    asked()
    render(<><PendingApproval chatId="c1" /><SubagentSheet /></>)
    const label = screen.getByTestId('helper-ask-label')
    expect(label).toHaveTextContent('Helper 2 · amazon.com')
    expect(document.querySelector('[data-approval-id="a2"]')).not.toBeNull()
    fireEvent.click(within(label).getByRole('button', { name: 'View Helper 2' }))
    expect(appStore.get().viewHelper).toEqual({ runId: 'r1', workerId: 'w2', chatId: 'c1' })
    expect(screen.getByTestId('subagent-view')).toBeInTheDocument()
    // still waiting: nothing was answered by looking
    expect(runsStore.get().runs.r1!.approvals.a2!.resolved).toBeUndefined()
    expect(invoke.mock.calls.filter(c => c[0] !== 'shell.expand')).toEqual([]) // the only call is the report for the browser's notice (what the card asks), never an answer
  })

  it('the lead’s own question carries no helper label', () => {
    ingestEvents([runState('running'), ev({ type: 'approval.requested', approval: { ...(ask(2, 'a0') as unknown as { approval: ApprovalRequest }).approval, workerId: 'root', id: 'a0' } })])
    render(<PendingApproval chatId="c1" />)
    expect(screen.queryByTestId('helper-ask-label')).toBeNull()
    expect(document.querySelector('[data-approval-id="a0"]')).not.toBeNull()
  })

  it('an approval from a helper whose row does not exist is still labelled, with no View', () => {
    ingestEvents([runState('running'), ask(7, 'a7')])
    render(<PendingApproval chatId="c1" />)
    expect(screen.getByTestId('helper-ask-label')).toHaveTextContent('Helper 7')
    expect(within(screen.getByTestId('helper-ask-label')).queryByRole('button')).toBeNull()
  })
})
