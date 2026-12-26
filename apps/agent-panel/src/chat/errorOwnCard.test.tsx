// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat): a run that ended with its OWN words (pages that stay on this computer, an unfinished task, a shortfall) shows that card in the person's language. The stream's
// synthesized error (the run's reason, in the core's English) used to arrive after the run card and replace it.
import { act, render, screen } from '@testing-library/react'
import { setLocale } from '@browser/i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { sayText } from '../ui/tr'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))
import { ChatView } from './ChatView'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'

const CHAT = 'c1'
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
void HOME
const ev = (seq: number, at: number) => ({ runId: 'r1', chatId: CHAT, seq, at })
const CHAIN = 'The model stopped working, and this task holds pages that stay on this computer. Acira stopped instead of handing them to a model that is not on it.'
const contentStop = (): RunEvent[] => [
  { ...ev(1, 1000), type: 'run.state', state: 'running' },
  { ...ev(2, 1500), type: 'notice', level: 'warn', tpl: 'notice.content_stop', values: { site: 'bank-fx.test' } },
  { ...ev(3, 2000), type: 'run.state', state: 'error', reason: CHAIN },
]

beforeEach(() => {
  seedGate(seedInitial(), false) // INS13: the account is read (a build with no account service): the agent is not held back by an unknown account
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never })
  resetRunsForTests()
  mock.chat.error = undefined
  mock.chat.errorAt = 0
  mock.chat.clearError = vi.fn(() => { mock.chat.error = undefined })
  finishOnboarding()
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { [CHAT]: defaultPrefs() } }))
})
afterEach(async () => { setIpcForTests(undefined); setRegistryForTests(undefined); await setLocale('en') })

describe('a task that stopped to keep pages on this computer (C01)', () => {
  // the stream ends in error AFTER the run card is in place (the transport's grace period): the synthesized error carries the run's reason
  const streamEnds = () => { mock.chat.error = new Error(CHAIN); mock.chat.errorAt = 2500 }

  it.each(['en', 'de', 'ja'] as const)('%s: the card is the engine’s own sentence for it, in the person’s language, with no English leftovers', async lang => {
    await setLocale(lang)
    ingestEvents(contentStop()); streamEnds()
    render(<ChatView chatId={CHAT} />)
    const cards = screen.getAllByTestId('error-card')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toHaveTextContent(sayText({ id: 'say.content.stop' }, '').slice(0, 20))
    if (lang !== 'en') expect(cards[0]).not.toHaveTextContent('The model stopped working')
    expect(cards[0]).not.toHaveTextContent(/Something went wrong|Etwas ist schiefgelaufen/)
  })

  it('Try again carries on from where it stopped (the continue request), not a second copy of the task', async () => {
    ingestEvents(contentStop()); streamEnds()
    render(<ChatView chatId={CHAT} />)
    act(() => { screen.getAllByRole('button').find(b => /try again/i.test(b.textContent ?? ''))!.click() })
    expect(mock.chat.submit).toHaveBeenCalledWith('Continue where you stopped.')
    expect(mock.chat.retry).not.toHaveBeenCalled()
  })
})

describe('the record offer does not sit over an error card (C15)', () => {
  it('a failed task: the error card only; a calm chat: the offer', async () => {
    appStore.set(s => ({ ...s, settings: {}, settingsLoaded: true }))
    ingestEvents([{ ...ev(1, 1000), type: 'run.state', state: 'running' }, { ...ev(2, 2000), type: 'run.state', state: 'error', reason: 'the model provider is limiting requests' }])
    const failed = render(<ChatView chatId={CHAT} />)
    await new Promise(r => setTimeout(r, 80))
    expect(screen.getAllByTestId('error-card')).toHaveLength(1)
    expect(screen.queryByTestId('recording-choice')).toBeNull()
    failed.unmount()
    resetRunsForTests()
    render(<ChatView chatId={CHAT} />)
    expect(await screen.findByTestId('recording-choice')).toBeInTheDocument()
  })
})
