// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB3 05 (RULED 14 Dec 2026, the team, from the browser line's real-app pass): one card never says "Tell Acira" and "Tell <the AI>" at once: the card's button, its More item and the composer's hint
// under it share ONE wording (tellWords.ts). The in-page takeover bar wraps its buttons instead of cutting them, ends a long hint in an ellipsis and fades its words only when they do not fit.
import { readFileSync } from 'node:fs'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { tellInsteadWords } from './tellWords'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const ask = (choices: string[], over: Record<string, unknown> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.click', origin: 'https://shop.example',
  values: { name: 'Place order', label: 'Place order' }, whyTpl: 'approval.why.default', digest: 'd', choices, notInRequest: false, ...over,
} as unknown as ApprovalRequest)
const src = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

beforeEach(() => {
  vi.useFakeTimers()
  setIpcForTests({ available: true, invoke: vi.fn(async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
})
afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('DSNB3 05: one wording for "say what to do instead"', () => {
  it('the words are the AI\'s name when it is known and Acira when it is not, from ONE function', () => {
    expect(tellInsteadWords('')).toBe('Tell Acira what to do instead')
    expect(tellInsteadWords('Claude')).toBe('Tell Claude what to do instead')
  })
  it('a connected AI: the card (the repeat card\'s button and the More item) names it, and never says Acira in the same words', () => {
    appStore.set(s => ({ ...s, chatId: 'c1', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true }))
    const { container } = render(<ApprovalCard approval={ask(['deny', 'deny_note', 'repeat_once'], { repeatOf: { at: Date.UTC(2026, 10, 16, 14, 2), state: 'done', label: 'Buy now' } })} chatId="c1" />)
    act(() => { vi.advanceTimersByTime(350) })
    expect(container.textContent).toContain('Tell Claude what to do instead')
    expect(container.textContent).not.toMatch(/Tell Acira what to do instead/)
    const more = render(<ApprovalCard approval={ask(['allow_once', 'deny', 'deny_note'])} chatId="c1" />)
    act(() => { vi.advanceTimersByTime(350) })
    fireEvent.click(more.container.querySelector('[data-testid="approval-details-toggle"]')!)
    expect(more.container.textContent).toContain('Tell Claude what to do instead')
    expect(more.container.textContent).not.toMatch(/Tell Acira what to do instead/)
  })
  // 22 Dec 2026 (the drawing): the box's line under a question is the panel's own "Or tell me what to do instead"; the card's own key keeps the wording above
  it('the composer\'s hint under a question is the drawing\'s line', () => {
    expect(src('../chat/Composer.tsx')).toMatch(/props\.waiting \? tr\('pn\.ac\.orInstead'\)/)
    expect(src('./ApprovalCard.tsx')).not.toMatch(/tr\("pn\.approvals\.ApprovalCard\.tellAciraWhatToDo"\)/)
  })
})

describe('DSNB3 05: the in-page takeover bar at a narrow page', () => {
  const page = src('../../../../desktop/agent/overlay.cjs')
  it('its row wraps (the buttons drop under the words), the words may shrink to 160 px, the note field keeps no fixed minimum and ends a long hint in an ellipsis', () => {
    expect(page).toMatch(/\.bar \.main\{display:flex;flex-wrap:wrap;/)
    expect(page).toMatch(/\.bar \.text\{flex:1 1 160px;min-width:0;/)
    expect(page).toMatch(/\.bar input\{flex:1 1 auto;min-width:0;text-overflow:ellipsis;/)
    expect(page).toMatch(/\.bar input::placeholder\{[^}]*text-overflow:ellipsis\}/)
  })
  it('the pill\'s words fade only when they do not fit: measured again when the font arrives and when their box changes', () => {
    expect(page).toMatch(/const fit=\(\)=>\{text\.classList\.toggle\('fits',text\.scrollWidth<=text\.clientWidth\+1\);\};/)
    expect(page).toMatch(/new ResizeObserver\(fit\)\.observe\(text\)/)
    expect(page).toMatch(/document\.fonts\.ready\.then\(fit\)/)
  })
})
