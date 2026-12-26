// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (an earlier pass), H14: after "The key was not accepted" the box stays whole. The card's own way back (Replace key) is there, and so are the box's page chip and row (+, the AI,
// the mode, Send): the other way back, another AI, is one press away. The row used to be folded away under any error card (only a question waiting for an answer folds the box).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))
import { ChatView } from './ChatView'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'

const CHAT = 'c1'
const ev = (seq: number, at: number) => ({ runId: 'r1', chatId: CHAT, seq, at })
const KEY = '401 Unauthorized: invalid x-api-key'
const keyRefused = (): RunEvent[] => [
  { ...ev(1, 1000), type: 'run.state', state: 'running' },
  { ...ev(2, 2000), type: 'run.state', state: 'error', reason: KEY },
]

beforeEach(() => {
  seedGate(seedInitial(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never })
  resetRunsForTests()
  mock.chat.error = undefined
  mock.chat.errorAt = 0
  finishOnboarding()
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { [CHAT]: defaultPrefs() } }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('H14: a refused key keeps the box whole', () => {
  it('the card says Replace key, and the box under it keeps its row: the AI, the mode and Send', () => {
    ingestEvents(keyRefused()); mock.chat.error = new Error(KEY); mock.chat.errorAt = 2500
    const { container } = render(<ChatView chatId={CHAT} />)
    const card = screen.getByTestId('error-card')
    expect(card).toHaveTextContent('The key was not accepted')
    expect(screen.getByRole('button', { name: 'Replace key' })).toBeInTheDocument()
    const form = container.querySelector('.ap-composer')!
    expect(form).not.toHaveAttribute('data-collapsed') // the row is drawn, not folded away under the card
    expect(container.querySelector('.ap-composer .ap-aibtn')).not.toBeNull() // the AI: another one is one press away
    expect(container.querySelector('.ap-composer .ap-mode')).not.toBeNull()
  })
  it('the box rules for "under a question" leave an error card alone: the AI key and the mode are drawn (jsdom draws no CSS, so the rules are read)', () => {
    const file = ['src/chat/composer.css', 'apps/agent-panel/src/chat/composer.css'].map(f => join(process.cwd(), f)).find(f => existsSync(f))! // a jsdom test has no file URL of its own
    const css = readFileSync(file, 'utf8')
    const underCard = css.split('\n').filter(l => /^\.ap-ask\b[^{]*\.ap-composer/.test(l))
    expect(underCard.length).toBeGreaterThan(5)
    for (const rule of underCard) expect(rule, rule).toMatch(/^\.ap-ask:not\(\[data-notice\]\) /)
    expect(css).not.toMatch(/^\.ap-ask \.ap-composer__opens/m)
  })
})
