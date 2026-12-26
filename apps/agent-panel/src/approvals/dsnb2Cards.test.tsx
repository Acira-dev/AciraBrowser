// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB2 item 3 (RULED 14 Dec 2026, the team): the small "change this rule" card, the site question, the held card and the plan card are ONE family: the same answers in the same order,
// the same button species, the helper label that never depends on another block's stylesheet. The look itself is judged in the harness frames (shots-dsnb2); here: the order and the rules that make it.
import { readFileSync } from 'node:fs'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const ask = (tpl: string, values: Record<string, unknown>, choices: string[]): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl, origin: '',
  values, whyTpl: 'approval.why.plan_sites', digest: 'd', choices, notInRequest: false,
} as unknown as ApprovalRequest)
const css = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('DSNB2 item 3: one family of question cards', () => {
  it('the quietest answer is drawn LEFT, before Not these / Allow, and has the class that does it (Tab order = reading order)', () => {
    const { container } = render(<ApprovalCard approval={ask('approval.plan_sites', { count: 1, sites: 'amazon.com' }, ['allow_once', 'allow_task', 'deny'])} />)
    act(() => { vi.advanceTimersByTime(350) })
    // the two keys come first (the quieter, then the main one); the third, quietest answer is a plain word under them
    const order = [...container.querySelectorAll('button[data-choice]')].map(b => b.getAttribute('data-choice'))
    expect(order).toEqual(['deny', 'allow_once', 'allow_task'])
    expect(container.querySelector('[data-choice="allow_task"]')?.className).toContain('au-tb')
    expect(container.querySelector('[data-choice="allow_once"]')?.getAttribute('data-kind')).toBe('main')
  })
  it('the "change this rule" card keeps the same order and puts its sentence-long facts label over the value', () => {
    const { container } = render(<ApprovalCard approval={ask('approval.rule_change', { count: 2, sites: 'other-shop.test,irs.gov|government', rule: 'block' }, ['allow_once', 'allow_task', 'deny'])} chatId="c1" />)
    act(() => { vi.advanceTimersByTime(350) })
    expect([...container.querySelectorAll('button[data-choice]')].map(b => b.getAttribute('data-choice'))).toEqual(['deny', 'allow_once', 'allow_task'])
    expect(container.querySelector('.ap-approval__rows')?.hasAttribute('data-stack')).toBe(true)
  })
  it('the helper label brings its own stylesheet, so a question card is the same with or without the Subagents block mounted', () => {
    expect(css('./HelperAskLabel.tsx')).toContain("import '../run/subagents.css'")
    expect(css('../run/subagents.css')).toMatch(/\.ap-helperask__view \{[^}]*text-decoration: underline/)
  })
})
