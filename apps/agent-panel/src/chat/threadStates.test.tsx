// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 (B3): the thread's live states and end states. THR-1 the answer is the bubble while it streams (never "Starting"), a step turns it into
// the live line; THR-2 the working clock stops while the run waits; THR-3 a plain answer has no receipt line; ERR-1 a limit stop is a card, not
// "Done"; THR-6/7 one stopped line, "Ran again" as a divider; ERR-2..5 plain error cards that keep their category.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, isBlockedOnPerson, resetRunsForTests, runsStore, waitedMs, workedMs } from '../state/runs'
import { limitStopOf, unansweredEnd } from '../run/endState'
import { describeError, ErrorCard, runErrorView } from './ChatError'
import { Messages, rerunKeysOf } from './Messages'
import { Markdown, parseBlocks } from './markdown'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (over: Partial<Receipt> = {}): Receipt => ({ durationMs: 10_000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...over })
const step = (seq: number, summary = 'Read the page'): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary, delivery: 'done' } })

beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never }) })
afterEach(() => { setRegistryForTests(undefined); setIpcForTests(undefined) })

const show = (messages: UIMessage[], streaming: boolean, onRunAgain: (t: string) => void = () => undefined) => render(<Messages chatId="c1" messages={messages} streaming={streaming} onRunAgain={onRunAgain} />)

describe('THR-1: the answer streams into the thread', () => {
  it('shows the words at once in the answer bubble, with no live line and never the word "Starting"', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }])
    const { container } = show([msg('u1', 'user', 'capital of australia?'), msg('a1', 'assistant', 'Canberra is the capital of Australia.')], true)
    expect(container.querySelector('.ap-bubble--agent')).toHaveTextContent('Canberra is the capital')
    expect(container.querySelector('[data-testid="live-line"]')).toBeNull()
    expect(container).not.toHaveTextContent('Starting')
  })

  it('says "Thinking" until the first word, and the text before a step is a preamble (the live line), not the answer', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }])
    const a = show([msg('u1', 'user', 'go')], true)
    expect(a.container.querySelector('[data-testid="live-line"]')).toHaveTextContent('Thinking')
    a.unmount()
    // the model said something: it is the answer in progress...
    const msgs = [msg('u1', 'user', 'go'), msg('a1', 'assistant', 'Opening the page.')]
    const { container, rerender } = show(msgs, true)
    expect(container.querySelector('.ap-bubble--agent')).toHaveTextContent('Opening the page.')
    // ...until a step follows it: then it was a preamble, and it moves to the live line
    act(() => { ingestEvents([step(2)]) })
    rerender(<Messages chatId="c1" messages={msgs} streaming onRunAgain={() => undefined} />)
    // RULED 13 Dec 2026 (the team, SMOOTH 3): the first narration bubble STAYS where it appeared (nothing is removed at the first tool call); the live line is below it
    expect(container.querySelector('.ap-bubble--agent')).toHaveTextContent('Opening the page.')
    expect(container.querySelector('[data-testid="live-line"]')).toHaveTextContent('Opening the page')
  })

  it('a finished run keeps the last words as the answer (no blink while the chunk stream closes)', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'receipt', receipt: receipt() }, { ...b(3), type: 'run.state', state: 'done' }])
    // the stream is still "streaming" for its 400 ms grace: the answer stays
    const { container } = show([msg('u1', 'user', 'q'), msg('a1', 'assistant', 'The answer.')], true)
    expect(container.querySelector('.ap-bubble--agent')).toHaveTextContent('The answer.')
  })
})

describe('THR-2: two clocks', () => {
  it('the wait for the person is measured apart: worked = length - waits, and the run reads as blocked while a card waits', () => {
    ingestEvents([
      { ...b(1, 1000), type: 'run.state', state: 'running' },
      { ...b(2, 4000), type: 'run.state', state: 'awaiting_rules' },
      { ...b(3, 14_000), type: 'run.state', state: 'running' },
      { ...b(4, 20_000), type: 'run.state', state: 'done' },
    ])
    const run = runsStore.get().runs.r1!
    expect(run.waits).toEqual([[4000, 14_000]])
    expect(waitedMs(run)).toBe(10_000)
    expect(workedMs(run)).toBe(9000)
    expect(isBlockedOnPerson(run)).toBe(false)
    ingestEvents([{ ...b(5, 21_000), runId: 'r2', type: 'run.state', state: 'awaiting_rules' }])
    expect(isBlockedOnPerson(runsStore.get().runs.r2!)).toBe(true)
  })

  it('the fold reads "Waiting for you" and its clock does not move while a card waits', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(10_000)
      ingestEvents([{ ...b(1, 1000), type: 'run.state', state: 'running' }, step(2), { ...b(3, 6000), type: 'run.state', state: 'awaiting_rules' }])
      const { container } = show([msg('u1', 'user', 'go')], false)
      const fold = () => container.querySelector('.ap-log__toggle')?.textContent ?? ''
      expect(fold()).toMatch(/^Waiting for you · /)
      const before = fold()
      await act(async () => { vi.advanceTimersByTime(5000) })
      expect(fold()).toBe(before)
    } finally { vi.useRealTimers() }
  })
})

describe('THR-3: the receipt', () => {
  it('a plain answer (no step, no approval) has no receipt line, only its actions', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'receipt', receipt: receipt() }, { ...b(3), type: 'run.state', state: 'done' }])
    const { container } = show([msg('u1', 'user', 'q'), msg('a1', 'assistant', 'A.')], false)
    expect(container.querySelector('.ap-result__line')).toBeNull()
    expect(screen.getByRole('button', { name: 'Copy answer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument()
  })

  it('sweep 99: pages touched but nothing asked has no "0 approvals" line; Details is reachable through More', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'receipt', receipt: receipt({ steps: 1, approvals: 0 }) }, { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = show([msg('u1', 'user', 'q'), msg('a1', 'assistant', 'A.')], false)
    expect(container.querySelector('.ap-result__line')).toBeNull()
    expect(container).not.toHaveTextContent('0 approvals')
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('button', { name: /^Details/ }))
    expect(screen.getByTestId('receipt-breakdown')).toBeInTheDocument()
  })

  it('a run that touched pages has one quiet line and Details', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'receipt', receipt: receipt({ steps: 1, approvals: 1 }) }, { ...b(4), type: 'run.state', state: 'done' }])
    const { container } = show([msg('u1', 'user', 'q'), msg('a1', 'assistant', 'A.')], false)
    expect(container.querySelector('.ap-result__line')).toBeNull()
    fireEvent.click(container.querySelector('.ap-log__toggle')!) // inside the one line of the work
    expect(container.querySelector('.ap-result__line')).toHaveTextContent('1 approval')
    expect(screen.getByRole('button', { name: /Details/ })).toBeInTheDocument()
  })
})

describe('ERR-1: a limit stop is not "Done"', () => {
  const stopped = (limit: string): RunEvent[] => [
    { ...b(1), type: 'run.state', state: 'running' }, step(2),
    { ...b(3), type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit } } as RunEvent,
    { ...b(4), type: 'receipt', receipt: receipt({ steps: 1 }) }, { ...b(5), type: 'run.state', state: 'done' },
  ]
  it('reads the stop from the run\'s notice: a token limit ends the task, the action limit does too since LONGRUN2, a single refused tab does not', () => {
    ingestEvents(stopped('max_tokens'))
    expect(limitStopOf(runsStore.get().runs.r1!)).toBe('max_tokens')
    resetRunsForTests()
    ingestEvents(stopped('max_tool_calls'))
    expect(limitStopOf(runsStore.get().runs.r1!)).toBe('max_tool_calls') // LONGRUN2: the action limit ends the task like the others (the last step is a wrap-up)
    resetRunsForTests()
    ingestEvents(stopped('max_tabs'))
    expect(limitStopOf(runsStore.get().runs.r1!)).toBeUndefined() // a refused tab only refuses that tab
  })
  it('draws a card where the answer would be, hides the preamble, and Continue sends the continue line', () => {
    ingestEvents(stopped('max_tokens'))
    const onRunAgain = vi.fn()
    const { container } = show([msg('u1', 'user', 'q'), msg('a1', 'assistant', 'Reading again.')], false, onRunAgain)
    expect(screen.getByTestId('limit-card')).toHaveTextContent('This task ran long, so Acira paused it for you to check.') // RULED 14 Dec 2026 (founder: LIM1 B, the task's own brake says it ran long; never "token limit", never read as credits)
    expect(container.querySelector('.ap-bubble--agent')).toBeNull() // "Reading again." is not an answer
    fireEvent.click(container.querySelector('.ap-log__toggle')!) // inside the one line of the work
    expect(container.querySelector('.ap-result__line')).toHaveTextContent('Paused at the limit')
    expect(container).not.toHaveTextContent(/Worked for 0:10 · 1 step · 0 approvals/)
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    expect(onRunAgain).toHaveBeenCalledWith('Continue where you stopped.')
  })
})

describe('LONGRUN3: an answer written at a limit is shown', () => {
  const at = (answered: boolean): RunEvent[] => [
    { ...b(1), type: 'run.state', state: 'running' }, step(2),
    { ...b(3), type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_tool_calls', done: 0, total: 5, ...(answered ? { answered: true } : {}) } } as RunEvent,
    { ...b(4), type: 'receipt', receipt: receipt({ steps: 1 }) }, { ...b(5), type: 'run.state', state: 'done' },
  ]
  it('the wrap-up answer sits above the card (no "0 of 5 parts" next to real results); without the mark the last words stay hidden', () => {
    ingestEvents(at(true))
    const { container } = show([msg('u1', 'user', 'q'), msg('a1', 'assistant', '17 pages are done: 88 one-star books.')], false)
    expect(container.querySelector('.ap-bubble--agent')).toHaveTextContent('17 pages are done: 88 one-star books.')
    expect(screen.getByTestId('limit-card')).toHaveTextContent('This task ran long, so Acira paused it for you to check.') // RULED 14 Dec 2026 (founder: LIM1 B, the task's own brake says it ran long; never "token limit", never read as credits)
    expect(screen.getByTestId('limit-card')).not.toHaveTextContent('0 of 5')
    resetRunsForTests()
    cleanup()
    ingestEvents(at(false))
    const second = show([msg('u1', 'user', 'q'), msg('a1', 'assistant', 'Reading again.')], false)
    expect(second.container.querySelector('.ap-bubble--agent')).toBeNull()
    expect(screen.getByTestId('limit-card')).toHaveTextContent('0 of 5')
  })
})

describe('THR-6/7: stopping and running again', () => {
  const stoppedRun = (runId: string, at: number): RunEvent[] => [
    { runId, chatId: 'c1', seq: 1, at, type: 'run.state', state: 'running' }, { runId, chatId: 'c1', seq: 2, at: at + 1000, type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } },
    { runId, chatId: 'c1', seq: 3, at: at + 2000, type: 'receipt', receipt: receipt({ steps: 1 }) }, { runId, chatId: 'c1', seq: 4, at: at + 2000, type: 'run.state', state: 'stopped' },
  ]
  it('says it once, with ONE next step (Resume, it had started); the fold says how long it worked before it stopped', () => {
    ingestEvents(stoppedRun('r1', 1000))
    const onRunAgain = vi.fn()
    const { container } = show([msg('u1', 'user', 'do it')], false, onRunAgain)
    const line = screen.getByTestId('stopped-line')
    expect(line).toHaveTextContent('Nothing was submitted')
    expect(container.querySelector('.ap-log__toggle')?.textContent).toMatch(/^Stopped after /)
    expect(container.querySelector('.ap-result__line')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(onRunAgain).toHaveBeenLastCalledWith('Continue where you stopped.')
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull() // R101 W-UX: one next step
  })
  it('the same words sent again after a stopped run are a divider, not a second bubble', () => {
    ingestEvents(stoppedRun('r1', 1000))
    ingestEvents([{ runId: 'r2', chatId: 'c1', seq: 1, at: 9000, type: 'run.state', state: 'running' }])
    const msgs = [msg('u1', 'user', 'do it'), msg('u2', 'user', 'do it'), msg('a2', 'assistant', 'Done.')]
    const { container } = show(msgs, false)
    expect(container.querySelectorAll('.ap-bubble--user')).toHaveLength(1)
    expect(screen.getByTestId('rerun-divider')).toHaveTextContent(/^Ran again/)
  })
  it('only after a run that did not finish (a repeated question after a finished answer is a real second question)', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'receipt', receipt: receipt() }, { ...b(3), type: 'run.state', state: 'done' }])
    const turns = [{ key: 'u1', user: msg('u1', 'user', 'again'), assistants: [], runId: 'r1' }, { key: 'u2', user: msg('u2', 'user', 'again'), assistants: [] }]
    expect(rerunKeysOf(turns, runsStore.get().runs)).toEqual([])
  })
})

describe('APQ-11: an unanswered question ends the task in words', () => {
  it('"Stopped: you did not answer" with Ask again, one receipt phrase, never "You said no"', () => {
    const approval = { id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' } as const, profile: HOME, actionClass: 'purchase' as const, tpl: 't', values: {}, origin: 'https://a.com', ruleIds: [], whyTpl: 'w', digest: 'd', choices: ['allow_once' as const], notInRequest: false }
    ingestEvents([
      { ...b(1, 1000), type: 'run.state', state: 'running' }, { ...b(2, 2000), type: 'approval.requested', approval },
      { ...b(3, 302_000), type: 'approval.resolved', id: 'a1', choice: 'expired', via: 'timeout' }, { ...b(4, 302_100), type: 'receipt', receipt: receipt({ steps: 1 }) }, { ...b(5, 302_200), type: 'run.state', state: 'done' },
    ])
    expect(unansweredEnd(runsStore.get().runs.r1!)).toEqual({ minutes: 5 })
    const { container } = show([msg('u1', 'user', 'buy it'), msg('a1', 'assistant', 'Sent.')], false)
    expect(screen.getByTestId('stopped-line')).toHaveTextContent('Stopped: you did not answer in 5 min')
    expect(screen.getByRole('button', { name: 'Ask again' })).toBeInTheDocument()
    expect(container.querySelector('.ap-result__line')).toHaveTextContent('1 asked, none answered')
    expect(container).not.toHaveTextContent('You said no')
  })
})

describe('ERR-2..5: plain error cards that keep their category', () => {
  it('maps every failure to its own plain card and one main button, and never prints a code', () => {
    const cases: Array<[string, string, string]> = [
      ['Cannot connect to API: connect ECONNREFUSED 127.0.0.1:7777', 'Couldn’t reach the model', 'Try again'],
      ['the model provider is overloaded or down', 'The model service had an error', 'Try again'],
      ['the model provider is limiting requests', 'Too many requests for now', 'Try again'], // clarity C7: the plain title
      ['401 Unauthorized: invalid x-api-key', 'The key was not accepted', 'Replace key'],
      ['maximum context length exceeded: too long', 'This chat got too long', 'New chat'],
      ['the model isn’t responding', 'The model isn’t responding', 'Try again'],
    ]
    for (const [text, title, main] of cases) {
      const v = describeError(text)
      expect(v.title).toBe(title)
      expect(v.actions[0]!.label).toBe(main)
      expect(`${v.title} ${v.text}`).not.toMatch(/ECONN|127\.0\.0\.1|x-api-key|Unauthorized|\b401\b/)
    }
  })
  it('keeps the 500 envelope as the server category, prints no number (founder, 3 Dec: no codes in chat errors), and says nothing was changed only when it is true', () => {
    const env = JSON.stringify({ error: { code: 'provider_unavailable', title: 'x', message: 'upstream failure', retryable: true, statusCode: 500 } })
    expect(describeError(env).kind).toBe('server')
    expect(describeError(env).text).not.toMatch(/\d{3}/)
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2), { ...b(3), type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: 'the model provider is overloaded or down', resumable: true } } as RunEvent, { ...b(4), type: 'run.state', state: 'error', reason: 'Acira hit a problem it could not get past. Nothing was changed beyond what the activity list shows. You can try again, or pick another model in Settings.' }])
    const v = runErrorView(runsStore.get().runs.r1!)
    expect(v.title).toBe('The model service had an error')
    expect(v.text).toContain('1 page was read, nothing else.')
  })
  it('R101 conn: a hosted coding agent\'s failed turn is a card with the agent\'s own sentence and what to do (Change model first for a model the account does not have), never "Something went wrong"', () => {
    const turn = (why: string, detail: string, model?: string) => {
      resetRunsForTests()
      ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'notice', level: 'error', tpl: 'acp.failed', values: { agent: 'Codex CLI', why, during: 'turn', detail, ...(model ? { model } : {}) } } as RunEvent, { ...b(3), type: 'run.state', state: 'error', reason: 'The task ended with an error.' }])
      return runErrorView(runsStore.get().runs.r1!)
    }
    const m = turn('model_unsupported', "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.", '6.1 Sol')
    expect(m.title).toBe('Codex CLI can’t use that model')
    expect(m.text).toContain("It said: “The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.”")
    expect(m.text).toMatch(/Pick another model .* or update Codex CLI/)
    expect(m.actions.map(a => a.label)).toEqual(['Change model', 'Try again'])
    expect(m.actions[0]!.primary).toBe(true)
    expect(m.text).not.toMatch(/Something went wrong|The task ended with an error/)
    const u = turn('usage_limit', 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 2:47 PM.')
    expect(u.title).toBe('Usage limit reached')
    expect(u.text).toContain('usage limit')
    expect(turn('needs_login', 'Authentication required').title).toBe('Codex CLI isn’t signed in')
    // the exact way to sign in, in plain words, and the button's own name: Claude Code is signed in with /login in its own terminal program (the founder's 10 Dec try build said only "Authentication required")
    const signIn = (agentId: string, command: string, name: string) => {
      resetRunsForTests()
      ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'notice', level: 'error', tpl: 'acp.failed', values: { agent: name, agentId, command, why: 'needs_login', during: 'turn', detail: 'Authentication required' } } as RunEvent, { ...b(3), type: 'run.state', state: 'error', reason: 'x' } as RunEvent])
      return runErrorView(runsStore.get().runs.r1!)
    }
    const claudeCard = signIn('claude', 'claude', 'Claude Code')
    expect(claudeCard.title).toBe('Claude Code isn’t signed in')
    expect(claudeCard.text).toBe('Claude Code is not signed in. Open a terminal window, run “claude”, then type /login. Then press Try again. It said: “Authentication required.”')
    expect(claudeCard.actions.map(a => a.label)).toEqual(['Try again'])
    expect(signIn('codex', 'codex login', 'Codex CLI').text).toContain('run “codex login” and sign in once. Then press Try again.')
    expect(turn('turn_failed', 'boom').title).toBe('Codex CLI couldn’t finish')
    // a failure to START (no `during: turn`) keeps its older words and card
    resetRunsForTests()
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'notice', level: 'error', tpl: 'acp.failed', values: { agent: 'Codex CLI', why: 'error' } } as RunEvent, { ...b(3), type: 'run.state', state: 'error', reason: 'The task ended with an error.' }])
    expect(runErrorView(runsStore.get().runs.r1!).title).toBe('Something went wrong')
  })
  it('a 429 card offers its button after a countdown; "Try again" runs the retry', () => {
    vi.useFakeTimers()
    try {
      const onRetry = vi.fn()
      render(<ErrorCard view={describeError('the model provider is limiting requests')} onRetry={onRetry} />)
      const btn = screen.getByRole('button', { name: /Try again in 60 s/ })
      expect(btn).toBeDisabled()
      for (let i = 0; i < 61; i++) act(() => { vi.advanceTimersByTime(1000) })
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(onRetry).toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
  it('a resumable error continues from its checkpoint', () => {
    const onRetry = vi.fn(); const onContinue = vi.fn()
    render(<ErrorCard view={describeError('the model provider is overloaded or down')} onRetry={onRetry} onContinue={onContinue} resumable />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })
})

describe('MDL-1: which model answered', () => {
  const withModel = (runId: string, model: string, at: number): RunEvent[] => [
    { runId, chatId: 'c1', seq: 1, at, type: 'run.state', state: 'running' },
    { runId, chatId: 'c1', seq: 2, at: at + 10, type: 'receipt', receipt: receipt({ leaves: { sites: [], pageRequests: 'not_measured', model: { provider: model, local: false, textItems: 1, textChars: 1, images: 0, imageBytes: 0 }, secrets: { toModel: 0, vaultToModel: 0, masked: 0, filledIntoSites: 0, crossProfileLeft: 0 } } as never }) },
    { runId, chatId: 'c1', seq: 3, at: at + 20, type: 'run.state', state: 'done' },
  ]
  it('names the model in the hover row of each answer, and puts "Model changed to ..." where the model changed between two runs', () => {
    ingestEvents([...withModel('r1', 'anthropic/claude-sonnet-5-5', 1000), ...withModel('r2', 'anthropic/claude-opus-5-5', 9000)])
    const msgs = [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'One.'), msg('u2', 'user', 'second'), msg('a2', 'assistant', 'Two.')]
    // each message pair belongs to its run (the transport records which run a message came from)
    runsStore.set(s => ({ ...s, runByMessage: { u1: 'r1', a1: 'r1', u2: 'r2', a2: 'r2' } }))
    const { container } = show(msgs, false)
    const dividers = container.querySelectorAll('[data-testid="model-divider"]')
    expect(dividers).toHaveLength(1)
    expect(dividers[0]).toHaveTextContent(/^Model changed to Opus 5\.5$/) // U1-12: the AI's own name
    // 100 §3.2: "Answered by" is the fact row of each answer's More panel (the model's short name, never a name in the action row)
    const answered = [...container.querySelectorAll<HTMLElement>('button[aria-label="More"]')].map(more => {
      fireEvent.click(more)
      const text = document.querySelector('[data-testid="answered-by"]')?.textContent ?? ''
      fireEvent.click(more)
      return text
    })
    expect(answered).toEqual([expect.stringContaining('Sonnet 5.5'), expect.stringContaining('Opus 5.5')])
  })
})

describe('OUT-1..4: answers', () => {
  it('keeps nested lists with their own markers and the outer numbering (1, 2, 3)', () => {
    const [blk] = parseBlocks('1. Open\n   - check the price\n   - check stock\n     - deeper\n2. Compare\n3. Pick one')
    expect(blk).toMatchObject({ type: 'ol' })
    const { container } = render(<Markdown text={'1. Open\n   - check the price\n   - check stock\n2. Compare\n\n3. Pick one'} onOpenLink={() => undefined} />)
    const outer = container.querySelector('.ap-md > ol')!
    expect([...outer.children].map(li => li.firstChild?.textContent)).toEqual(['Open', 'Compare', 'Pick one'])
    expect(outer.querySelector(':scope > li > ul')?.children).toHaveLength(2)
    // a list that continues after a blank line is still one list
    expect(container.querySelectorAll('.ap-md > ol')).toHaveLength(1)
  })
  it('a code block names its language and has a Copy that says Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    const { container } = render(<Markdown text={'```js\nconst a = 1\n```'} onOpenLink={() => undefined} />)
    expect(container.querySelector('.ap-codeblock__lang')).toHaveTextContent('js')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy code' })) })
    expect(writeText).toHaveBeenCalledWith('const a = 1')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })
  it('renders strike-through, a rule, headings, and an image as a placeholder with the host shown once', () => {
    const { container } = render(<Markdown text={'## Title\n\n~~old~~ text\n\n---\n\n![chart](https://example.com/c.png) and [review](https://example.com/r) and https://example.org/p'} onOpenLink={() => undefined} />)
    expect(container.querySelector('del')?.textContent).toBe('old')
    expect(container.querySelector('hr.ap-md__rule')).not.toBeNull()
    expect(container.querySelector('.ap-md__h')).toHaveTextContent('Title')
    expect(container.querySelector('.ap-md__image')).toHaveTextContent('Image not loaded (external images are not fetched): chart')
    // a link whose words are not its address shows the host; a bare address is its own host (no "(example.org)" repeated)
    expect(container.textContent).toContain('(example.com)')
    expect(container.textContent).not.toContain('(example.org)')
  })
  it('a link opens in a background tab; Ctrl opens it in front', () => {
    const open = vi.fn()
    render(<Markdown text="[review](https://example.com/r)" onOpenLink={open} />)
    fireEvent.click(screen.getByRole('button', { name: /review/ }))
    expect(open).toHaveBeenLastCalledWith('https://example.com/r')
    fireEvent.click(screen.getByRole('button', { name: /review/ }), { ctrlKey: true })
    expect(open).toHaveBeenLastCalledWith('https://example.com/r', { foreground: true })
  })
})
