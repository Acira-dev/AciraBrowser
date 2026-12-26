// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ASK2 (RULED 14 Dec 2026, the team): the small "change this rule" card the runtime raises when a rule the person set on this chat's card stopped a step. It names the sites, shows only the rule that changes
// (old -> new), and has three answers (Allow, the quiet "Allow relevant sites for this chat", Keep it blocked) plus one link, "More rules", that opens the chat's Rules sheet.
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const card = (rule: 'block' | 'only', choices = ['allow_once', 'allow_task', 'deny']): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.rule_change', origin: '',
  values: { count: 2, sites: 'other-shop.test,irs.gov|government', rule }, whyTpl: 'approval.why.rule_change', digest: 'd', choices, notInRequest: false,
} as unknown as ApprovalRequest)

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('ASK2: the small "change this rule" card', () => {
  it('POS: title says the person blocked it earlier in this chat, the sites are named, one row shows old -> new, three answers and the "More rules" link', () => {
    const { container, getByTestId } = render(<ApprovalCard approval={card('block')} chatId="c1" />)
    act(() => { vi.advanceTimersByTime(350) })
    const text = container.textContent ?? ''
    expect(text).toContain('Acira needs sites you blocked earlier in this chat:')
    expect(text).toContain('other-shop.test')
    expect(text).toContain('irs.gov (government)')
    expect(text).toContain('Open a new website')
    expect(text).toContain('Block → Allow for these sites')
    const buttons = [...container.querySelectorAll('button[data-choice]')]
    expect(buttons.map((b) => b.getAttribute('data-choice')).sort()).toEqual(['allow_once', 'allow_task', 'deny'])
    expect(container.querySelector('button[data-choice="deny"]')?.textContent).toBe('Keep it blocked')
    expect(container.querySelector('button[data-choice="allow_once"]')?.textContent).toBe('Allow')
    const quiet = container.querySelector('button[data-testid="plan-sites-all"]')
    expect(quiet?.textContent).toBe('Allow relevant sites for this chat')
    expect(quiet?.className).toContain('au-tb')
    expect(getByTestId('plan-sites-all-line').textContent).toBe('Any site it needs here: open, read, search. Sign-in, payments and downloads still ask.')
    // the link opens the chat's Rules sheet (the full card); it answers nothing
    fireEvent.click(getByTestId('rule-change-more'))
    expect(appStore.get().rulesSheetChatId).toBe('c1')
    expect(invoke.mock.calls.some((c) => c[0] === 'approval.answer')).toBe(false)
  })
  it('POS: a list rule shows its own row ("Only these sites")', () => {
    const { container } = render(<ApprovalCard approval={card('only')} chatId="c1" />)
    act(() => { vi.advanceTimersByTime(350) })
    expect(container.textContent).toContain('Only these sites')
    expect(container.textContent).toContain('Your list → your list plus these sites')
    expect(container.textContent).not.toContain('Block → Allow for these sites')
  })
  it('NEG: a core that does not offer the quiet choice shows two answers only; the card never shows a rules table beyond its one row', () => {
    const { container } = render(<ApprovalCard approval={card('block', ['allow_once', 'deny'])} chatId="c1" />)
    act(() => { vi.advanceTimersByTime(350) })
    expect(container.querySelector('button[data-testid="plan-sites-all"]')).toBeNull()
    expect([...container.querySelectorAll('button[data-choice]')].map((b) => b.getAttribute('data-choice')).sort()).toEqual(['allow_once', 'deny'])
  })
})
