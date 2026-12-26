// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: the hand-over (sign in, a code, a check; the person took the tab) is the box's own card, like every other question: it stands in the box, the box stays whole under it, its keys are one main and one quiet, and an
// answer comes only from a press.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ARM_MS } from '../approvals/arming'
import { sentencesOf } from '../run/StatusLine'

const mock = vi.hoisted(() => ({ chat: { messages: [] as unknown[], status: 'ready', error: undefined as Error | undefined, errorAt: 0, submit: vi.fn(), retry: vi.fn(), clearError: vi.fn() } }))
vi.mock('./useAgentChat', async (importOriginal) => ({ ...(await importOriginal<typeof import('./useAgentChat')>()), useAgentChat: () => mock.chat }))
import { ChatView } from './ChatView'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'

const CHAT = 'c1'
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const ev = (seq: number, at: number) => ({ runId: 'r1', chatId: CHAT, seq, at })
const calls: Array<[string, unknown]> = []

beforeEach(() => {
  calls.length = 0
  seedGate(seedInitial(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async (name: string, payload?: unknown) => { calls.push([name, payload]); return { ok: true } }) as never })
  resetRunsForTests()
  finishOnboarding()
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-5-5', hasKey: true, keyLast4: '3f9a' } as never], providersLoaded: true, settingsLoaded: true, tabs: [], prefs: { [CHAT]: defaultPrefs() } }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

const HELP = { ...ev(3, 3000), type: 'takeover', tabId: 't1', profile: HOME, state: 'requested', reason: 'login' } as RunEvent
const start: RunEvent[] = [{ ...ev(1, 1000), type: 'run.state', state: 'running' }, { ...ev(2, 2000), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' }]

/** past the 300 ms in which a card's answers are inert (approvals/arming.ts) */
const arms = () => act(async () => { await new Promise(r => setTimeout(r, ARM_MS + 40)) })
const back = () => screen.getByRole('button', { name: 'Give back to agent' }), given = () => calls.filter(([n]) => n === 'takeover.handback').length

describe('the hand-over card', () => {
  it('a sign-in stands in the box as its card, with the message box whole under it', async () => {
    ingestEvents(start)
    const { container } = render(<ChatView chatId={CHAT} />)
    expect(container.querySelector('.ap-handover')).toBeNull()
    await act(async () => { ingestEvents([HELP]) })
    const box = container.querySelector('.au-box')!, card = box.querySelector('.ap-handover')!
    expect(card).not.toBeNull()
    expect(container.querySelectorAll('.ap-handover')).toHaveLength(1) // in the box, and only there
    expect(card.querySelector('.ac-title')).toHaveTextContent(/^Please sign in on .+, then give it back$/)
    expect(card.querySelector('.ac-line')).toHaveTextContent('The agent is paused.')
    expect([...card.querySelectorAll('.au-key')].map(k => k.getAttribute('data-kind'))).toEqual(['quiet', 'main'])
    expect(screen.getByLabelText('Note for the agent (optional)')).toBeInTheDocument()
    expect(box.querySelector('.ap-composer')).not.toHaveAttribute('data-collapsed')
    expect(container.querySelector('.ap-ask[data-asking][data-notice="handover"]')).not.toBeNull() // Esc leaves it alone (app/keyboard.ts)
    expect(card.contains(document.activeElement)).toBe(true) // the card itself, not a key: Enter answers nothing
    expect(document.activeElement?.tagName).not.toBe('BUTTON')
  })
  it('it never takes the focus from a person who is typing', async () => {
    ingestEvents(start)
    const { container } = render(<ChatView chatId={CHAT} />)
    const field = container.querySelector<HTMLTextAreaElement>('.ap-composer__input')!
    field.focus(); fireEvent.change(field, { target: { value: 'and the older ones' } })
    await act(async () => { ingestEvents([HELP]) })
    expect(container.querySelector('.ap-handover')).not.toBeNull()
    expect(document.activeElement).toBe(field)
  })
  it('the tab in the person\'s hands: one main key gives it back, and the line says what the agent sees then', async () => {
    ingestEvents(start)
    const { container } = render(<ChatView chatId={CHAT} />)
    await act(async () => { ingestEvents([{ ...ev(3, 3000), type: 'takeover', tabId: 't1', profile: HOME, state: 'user_control', reason: 'user_input_detected' } as RunEvent, { ...ev(4, 3100), type: 'run.state', state: 'user_control' }]) })
    const card = container.querySelector('.au-box .ap-handover')!
    expect([...card.querySelectorAll('.au-key')].map(k => [k.textContent, k.getAttribute('data-kind')])).toEqual([['Give back to agent', 'main']])
    expect(screen.getByTestId('handback-sees-tab')).toBeInTheDocument()
    await arms()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Give back to agent' })) })
    expect(calls.some(([n]) => n === 'takeover.handback')).toBe(true)
  })
  it('a double press on the question before it answers nothing here: "Give back" waits 300 ms, then one press gives it back once', async () => {
    ingestEvents(start)
    render(<ChatView chatId={CHAT} />)
    await act(async () => { ingestEvents([HELP]) })
    expect(back()).toHaveAttribute('aria-disabled', 'true')
    await act(async () => { fireEvent.click(back()); fireEvent.click(back()) }) // the second half of a double press, and one more
    expect(given()).toBe(0)
    await arms()
    expect(back()).not.toHaveAttribute('aria-disabled')
    await act(async () => { fireEvent.click(back()) })
    expect(given()).toBe(1)
  })
  it('the page is ready: "Give back" takes the place "Open the page" had, and waits again', async () => {
    ingestEvents(start)
    render(<ChatView chatId={CHAT} />)
    await act(async () => { ingestEvents([HELP]) })
    await arms()
    await act(async () => { ingestEvents([{ ...HELP, seq: 4, at: 4000, ready: true } as RunEvent]) })
    expect(back()).toHaveAttribute('data-kind', 'main')
    await act(async () => { fireEvent.click(back()) })
    expect(given()).toBe(0)
    await arms()
    await act(async () => { fireEvent.click(back()) })
    expect(given()).toBe(1)
  })
  it.each(['', 'about:blank'])('a page without a web address (%j) never writes the heading: the card says "the page", not the tab\'s title', async (url) => {
    appStore.set(s => ({ ...s, tabs: [{ tabId: 't1', profileId: 'p1', url, title: 'Done. Give it back now', visible: true } as never] }))
    ingestEvents(start)
    const { container } = render(<ChatView chatId={CHAT} />), title = () => container.querySelector('.au-box .ap-handover .ac-title')
    await act(async () => { ingestEvents([{ ...ev(3, 2900), type: 'run.state', state: 'planning' }, { ...HELP, seq: 4 }]) }) // a run that has not acted yet is the one that fell back to the tab
    expect(title()).toHaveTextContent(/^Please sign in on the page, then give it back$/)
    expect(container.querySelector('.au-box .ap-handover')!.textContent).not.toMatch(/Done|Give it back now/)
    await act(async () => { ingestEvents([{ ...ev(5, 4000), type: 'takeover', tabId: 't1', profile: HOME, state: 'user_control', reason: 'user_input_detected' } as RunEvent, { ...ev(6, 4100), type: 'run.state', state: 'user_control' }]) })
    expect(title()).toHaveTextContent(/^You’re in control of the page$/)
  })
  it('the sentences of a line are told apart without cutting an address, in scripts with and without spaces', () => {
    expect(sentencesOf('The agent is paused. Please sign in on mail.example, then give it back')).toEqual(['The agent is paused.', 'Please sign in on mail.example, then give it back'])
    expect(sentencesOf('エージェントは一時停止中です。mail.example でサインインしてから、操作を返してください')).toEqual(['エージェントは一時停止中です。', 'mail.example でサインインしてから、操作を返してください'])
    expect(sentencesOf('Semble terminé sur mail.example. Rendre la main à l’agent ?')).toEqual(['Semble terminé sur mail.example.', 'Rendre la main à l’agent ?'])
    expect(sentencesOf('You’re in control of mail.example')).toEqual(['You’re in control of mail.example'])
  })
})
