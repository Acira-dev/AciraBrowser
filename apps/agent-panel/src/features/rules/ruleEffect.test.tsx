// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// "Effect on past actions" (R101 UI-5, §2.22): debounced and cancellable, the summary line, the counts, the expandable list, the warning only for a rule that loosens,
// "Save anyway", and a check that fails never blocks Save.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { DEBOUNCE_MS, effectLine, RuleEffect, whenWords, type EffectResult, type EffectRule, type EffectState } from './RuleEffect'
import { RuleDraft } from './RuleDraft'

const RULE: EffectRule = { scope: 'website', origin: 'amazon.com', actionClass: 'purchase', decision: 'allow' }
const item = (n: number, o: Partial<EffectResult['items'] extends (infer I)[] | undefined ? I : never> = {}) => ({ id: `i${n}`, at: Date.now() - n * 86_400_000, site: 'amazon.com', sentence: `Bought thing ${n}`, was: 'ask' as const, would: 'allow' as const, ...o })
const loosening: EffectResult = { sample: 200, changed: 5, to: { allow: 5, ask: 0, block: 0 }, loosens: true, items: [1, 2, 3, 4, 5].map((n) => item(n)) }
const tightening: EffectResult = { sample: 200, changed: 3, to: { allow: 0, ask: 2, block: 1 }, loosens: false, items: [item(1, { was: 'allow', would: 'ask' }), item(2, { was: 'allow', would: 'ask' }), item(3, { was: 'ask', would: 'block' })] }

function mock(results: Array<EffectResult | Error | (() => Promise<EffectResult>)>) {
  const calls: unknown[] = []
  const invoke = vi.fn(async (name: string, payload?: unknown) => {
    calls.push({ name, payload })
    const next = results.shift()
    if (next instanceof Error) throw next
    return typeof next === 'function' ? next() : next
  })
  setIpcForTests({ invoke: invoke as never })
  return { invoke, calls }
}
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10) })

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined) })

describe('RuleEffect', () => {
  it('shows nothing until the rule is complete', () => {
    mock([])
    const { container } = render(<RuleEffect rule={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('waits 300 ms after the last edit, asks once, and says when nothing would change', async () => {
    const { invoke } = mock([{ sample: 200, changed: 0, to: { allow: 0, ask: 0, block: 0 }, loosens: false, items: [] }])
    const { rerender } = render(<RuleEffect rule={{ ...RULE, decision: 'ask' }} />)
    expect(screen.getByRole('group', { name: 'Effect on past actions' })).toHaveAttribute('aria-busy', 'true')
    rerender(<RuleEffect rule={{ ...RULE, decision: 'block' }} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 50) })
    expect(invoke).not.toHaveBeenCalled()
    await settle()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('rules.backtest', expect.objectContaining({ decision: 'block', origin: 'amazon.com' }))
    expect(screen.getByTestId('rule-effect')).toHaveTextContent('In your last 200 actions, this rule would have changed nothing.')
    expect(screen.queryByLabelText('What would change')).toBeNull() // the counts line is hidden when nothing changes
  })

  it('a tightening rule is neutral: the line, the counts (zero ones dimmed) and the first three actions', async () => {
    mock([tightening])
    render(<RuleEffect rule={{ ...RULE, decision: 'ask' }} />)
    await settle()
    const box = screen.getByTestId('rule-effect')
    expect(box).toHaveTextContent('In your last 200 actions, this rule would have changed 3.')
    expect(box).not.toHaveAttribute('data-loosens')
    const counts = screen.getByLabelText('What would change')
    expect(counts).toHaveTextContent('→ Ask 2')
    expect(counts).toHaveTextContent('→ Block 1')
    expect(counts.querySelector('[data-d="allow"]')).toHaveAttribute('data-zero')
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: /Show/ })).toBeNull()
    expect(box).toHaveTextContent('Checked against what Acira actually did. Nothing is run again.')
  })

  it('a rule that LOOSENS is the only one in warning style, names what Acira would have done, and lists more on request', async () => {
    mock([loosening])
    render(<RuleEffect rule={RULE} />)
    await settle()
    const box = screen.getByTestId('rule-effect')
    expect(box).toHaveAttribute('data-loosens', 'true')
    expect(box).toHaveTextContent('This rule lets Acira do more. In your last 200 actions it would have changed 5: Acira would have gone ahead without asking you.')
    expect(screen.getByText('This rule lets Acira do more.').tagName).toBe('B')
    const more = screen.getByRole('button', { name: /Show 2 more/ })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(screen.getByRole('button', { name: /Show fewer/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByText(/^Bought thing/)).toHaveLength(5)
  })

  it('tells the host whether it loosens, so Save can say "Save anyway"', async () => {
    mock([loosening])
    const seen: EffectState[] = []
    render(<RuleEffect rule={RULE} onState={(s) => seen.push(s)} />)
    await settle()
    expect(seen.some((s) => s.status === 'checking')).toBe(true)
    expect(seen.every((s) => s.status !== 'ready' || s.loosens)).toBe(true) // never a loosening before the count says so
    expect(seen.at(-1)).toEqual({ status: 'ready', loosens: true, changed: 5 })
  })

  it('a newer edit cancels the count in flight: only the newest answer shows', async () => {
    let release!: (r: EffectResult) => void
    const slow = () => new Promise<EffectResult>((res) => { release = res })
    mock([slow, tightening])
    const { rerender } = render(<RuleEffect rule={RULE} />)
    await settle() // the first count is asked and is still running
    rerender(<RuleEffect rule={{ ...RULE, decision: 'ask' }} />)
    await settle()
    await act(async () => { release(loosening) }) // the stale answer arrives last and is ignored
    expect(screen.getByTestId('rule-effect')).toHaveTextContent('would have changed 3.')
    expect(screen.getByTestId('rule-effect')).not.toHaveAttribute('data-loosens')
  })

  it('a failed check says so, stays neutral and reports an error (Save is never blocked)', async () => {
    mock([new Error('nope')])
    const seen: EffectState[] = []
    render(<RuleEffect rule={RULE} onState={(s) => seen.push(s)} />)
    await settle()
    expect(screen.getByTestId('rule-effect')).toHaveTextContent('Couldn’t check past actions.')
    expect(seen.at(-1)).toMatchObject({ status: 'error', loosens: false })
  })

  it('with no past actions it says there is nothing to compare with', () => {
    expect(effectLine({ sample: 0, changed: 0, to: { allow: 0, ask: 0, block: 0 } }, RULE).text).toBe('No past actions to check this against yet.')
  })

  it('a result the host already has is shown as it is, with nothing asked', async () => {
    const { invoke } = mock([])
    render(<RuleEffect rule={RULE} fixed={loosening} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(5) })
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.getByTestId('rule-effect')).toHaveAttribute('data-loosens', 'true')
  })

  it('dates read as today, yesterday or the day', () => {
    const now = new Date(2026, 10, 21, 15, 0)
    expect(whenWords(new Date(2026, 10, 21, 9, 0).getTime(), now)).toBe('today')
    expect(whenWords(new Date(2026, 10, 20, 23, 0).getTime(), now)).toBe('yesterday')
    expect(whenWords(new Date(2026, 10, 12, 9, 0).getTime(), now)).toMatch(/12/)
  })
})

describe('RuleDraft', () => {
  it('Save is always there; a loosening change renames it "Save anyway"; Cancel and Save call back', async () => {
    mock([loosening])
    const onSave = vi.fn(), onCancel = vi.fn()
    render(<RuleDraft rule={RULE} onSave={onSave} onCancel={onCancel} />)
    expect(screen.getByRole('button', { name: 'Save rule' })).toBeEnabled() // before the count has answered
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }))
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Save anyway' })).toBeDisabled() // once, not twice
  })
  it('an element rule is not checked', async () => {
    const { invoke } = mock([])
    render(<RuleDraft rule={RULE} checkable={false} onSave={() => undefined} onCancel={() => undefined} />)
    await settle()
    expect(invoke).not.toHaveBeenCalled()
    expect(screen.queryByTestId('rule-effect')).toBeNull()
  })
})
