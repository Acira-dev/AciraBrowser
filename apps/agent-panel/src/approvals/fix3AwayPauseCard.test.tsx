// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// FIX3 item 4: the pause offer of the away mode (approval.guard_away_pause) says how often Acira asked and what the buttons do:
// the title is "Acira has asked you N times while its safety server is away. Pause this task until it’s back?", the deny button is
// "Pause until reconnected", the allow button stays "Keep going" (say.ask_budget.keep). Before: the title was the plain away status line
// and the button was the bare "Pause".
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { renderApproval } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const offer = (count: number): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'root', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'unknown', tpl: 'approval.guard_away_pause',
  values: { count }, origin: '', ruleIds: ['guard.away'], whyTpl: 'why.guard_away_pause', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false,
})

beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true, status: 'applied' })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('FIX3 item 4: the away-mode pause card', () => {
  it('the title names the count and the question; the template carries nothing else', () => {
    expect(renderApproval(offer(5)).title).toBe("Acira has asked you 5 times while its safety server is away. Pause this task until it’s back?")
    expect(renderApproval(offer(7)).title).toContain('7 times')
  })

  it('Pause until reconnected (the deny button) and Keep going (the allow button, on its own key)', () => {
    render(<ApprovalCard approval={offer(5)} />)
    // the heading carries a screen-reader-only "Acira wants to:" lead-in in front of the visible title (the card's own markup, unchanged)
    expect(document.querySelector('.ap-approval__title')!.textContent).toContain("Acira has asked you 5 times while its safety server is away. Pause this task until it’s back?")
    expect(document.querySelector('[data-choice="deny"]')!.textContent).toBe('Pause until reconnected')
    expect(screen.getByText('Keep going')).toBeTruthy()
  })
})
