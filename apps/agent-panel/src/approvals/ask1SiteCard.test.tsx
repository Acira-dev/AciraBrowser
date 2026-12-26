// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ASK1 R3 (RULED 14 Dec 2026, the team): the site question ("ChatGPT also needs these sites") carries a third, quieter answer: allow relevant sites for this chat. It is there only when the core offers it.
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const siteCard = (choices: string[]): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.plan_sites', origin: '',
  values: { count: 1, sites: 'amazon.com' }, whyTpl: 'approval.why.plan_sites', digest: 'd', choices, notInRequest: false,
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

describe('ASK1 R3: the site question', () => {
  it('POS: three answers, the third quiet and last of the quiet kind: "Allow relevant sites for this chat", with what it covers beside it', () => {
    const { container } = render(<ApprovalCard approval={siteCard(['allow_once', 'allow_task', 'deny'])} />)
    act(() => { vi.advanceTimersByTime(350) })
    const buttons = [...container.querySelectorAll('button[data-choice]')]
    expect(buttons.map((b) => b.getAttribute('data-choice'))).toEqual(expect.arrayContaining(['deny', 'allow_task', 'allow_once']))
    const all = container.querySelector('button[data-testid="plan-sites-all"]')
    // RULED 14 Dec 2026 (founder: the choice holds for the whole chat, so its label says so; the independent security review asked for a truthful label)
    expect(all?.textContent).toBe('Allow relevant sites for this chat')
    expect(container.querySelector('[data-testid="plan-sites-all-line"]')?.textContent).toBe('Any site it needs here: open, read, search. Sign-in, payments and downloads still ask.')
    expect(all?.className).toContain('au-tb')
  })
  it('NEG: a core that does not offer it (no allow_task choice) shows the two answers only', () => {
    const { container } = render(<ApprovalCard approval={siteCard(['allow_once', 'deny'])} />)
    act(() => { vi.advanceTimersByTime(350) })
    expect(container.querySelector('button[data-testid="plan-sites-all"]')).toBeNull()
    expect([...container.querySelectorAll('button[data-choice]')].map((b) => b.getAttribute('data-choice')).sort()).toEqual(['allow_once', 'deny'])
  })
  it('NEG: another question that happens to offer allow_task never shows this button', () => {
    const other = { ...siteCard(['allow_once', 'allow_task', 'deny']), tpl: 'approval.tab_open' } as ApprovalRequest
    const { container } = render(<ApprovalCard approval={other} />)
    act(() => { vi.advanceTimersByTime(350) })
    expect(container.querySelector('button[data-testid="plan-sites-all"]')).toBeNull()
  })
})
