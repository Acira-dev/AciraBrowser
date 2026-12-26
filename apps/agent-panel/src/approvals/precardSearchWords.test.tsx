// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PRECARD (RULED 14 Dec 2026, founder, from a real run: "Read this page? on acira:search ... Text site:walmart.com/ip Lodge ... These search words were put together after reading a page Acira could not confirm as public"):
// the question about search words the AI put together after reading an unproven page says what it is: "Search the web for these words?", the exact words quoted and always shown, one line why, the buttons unchanged.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const WORDS = 'site:walmart.com/ip Lodge cast iron skillet 10.25 inch'
const search = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'read', tpl: 'approval.read',
  values: { tool: 'search', kind: 'meta', text: WORDS }, origin: 'acira:search', ruleIds: ['egress.unproven_words'], whyTpl: 'why.unproven_words', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...over,
} as ApprovalRequest)
beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })
const arm = () => act(() => { vi.advanceTimersByTime(350) })

describe('PRECARD: the search-words question', () => {
  it('POS: plain and exact: the title, the quoted words (never folded), one line why; no internal address, no "Read this page"', () => {
    render(<ApprovalCard approval={search()} />)
    arm()
    const card = screen.getByRole('alertdialog')
    expect(document.querySelector('.ap-approval__title')!.textContent).toBe('The agent wants to: Search the web for these words')
    expect(card.textContent).not.toContain('acira:search')
    expect(card.textContent).not.toContain('Read this page')
    const words = [...card.querySelectorAll('.ac-fact')].find(f => f.textContent?.includes('Search words'))!
    expect(words.textContent).toContain(`\u201C${WORDS}\u201D`)
    expect(words.closest('details')).toBeNull() // the decision is never folded
    const why = card.querySelector('.ap-approval__where')!
    expect(why.textContent).toBe('They were put together after reading a page Acira could not confirm as public.')
    expect(why.closest('details')).toBeNull()
    expect(card.querySelector('button[data-choice="allow_once"]')).toBeTruthy()
    expect(card.querySelector('button[data-choice="deny"]')).toBeTruthy()
  })

  it('NEG: an ordinary read of a page keeps its own wording (the card is only for the unproven search words)', () => {
    render(<ApprovalCard approval={search({ origin: 'https://example.com', ruleIds: ['floor.read'], whyTpl: 'why', values: { tool: 'read_page', kind: 'read' } } as never)} />)
    arm()
    expect(document.querySelector('.ap-approval__title')!.textContent).toContain('Read this page')
    expect(screen.getByRole('alertdialog').textContent).not.toContain('Search the web for these words')
  })
})
