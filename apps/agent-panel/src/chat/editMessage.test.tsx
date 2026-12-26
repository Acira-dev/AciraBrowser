// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, PHASE 3 C1: Edit on the person's latest message (the pencil of other AI chats). The whole panel against the scripted backend: the pencil puts the words back in the box with
// "Editing your message ×"; × gives the box back what it held; Enter sends the new words as the next message with `replaces` = the answered turn (no Stop, no rename, no forced plan card),
// and the old turn folds to "You changed this message". The pencil shows only on the latest message of a turn that is over and took no step on a page.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests, runsOfChat, runsStore } from '../state/runs'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { App } from '../app/App'
import { Messages } from './Messages'

let bridge: MockBridge
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined); setRegistryForTests(undefined) })

async function freshApp() {
  await bridge.invoke('acira-agent:stopAll')
  await new Promise(r => setTimeout(r, 60))
  resetRunsForTests()
  bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() } }))
  const utils = render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return { ...utils, chatId: id }
}
async function send(text: string) {
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}
const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)
const QUESTION = 'What is two plus two?'
/** the scripted backend always runs a task with steps; an answer-only turn (what the core records for a plain answer: no step) is what Edit is for. The core's own rule is tested in agent-core. */
const answerOnly = (runId: string) => act(() => { runsStore.set(s => ({ ...s, runs: { ...s.runs, [runId]: { ...s.runs[runId]!, steps: 0 } } })) })
const EDITED = 'What is three plus three?'

describe('C1: Edit on the latest message, end to end', () => {
  it('the pencil puts the words in the box; Enter sends them in the old message’s place (no Stop, no rename, no forced card); the old turn folds', async () => {
    const { chatId } = await freshApp()
    await send(QUESTION)
    await waitFor(() => expect(runsOfChat(runsStore.get(), chatId).some(r => ['done'].includes(r.state))).toBe(true), { timeout: 15000 })
    const first = runsOfChat(runsStore.get(), chatId).find(r => r.state === 'done')!
    answerOnly(first.runId)
    const pencil = await screen.findByTestId('message-edit', {}, { timeout: 5000 })
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'half typed' } })
    await act(async () => { fireEvent.click(pencil) })
    expect(box.value).toBe(QUESTION)
    expect(screen.getByTestId('editing-row')).toHaveTextContent('Editing your message')
    expect(prefsOf(appStore.get(), chatId).editing).toEqual({ runId: first.runId, before: 'half typed' })
    const sendsBefore = called('send').length
    const stopsBefore = called('stop').length
    fireEvent.change(box, { target: { value: EDITED } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    await waitFor(() => expect(called('send').length).toBe(sendsBefore + 1), { timeout: 5000 })
    const sent = called('send').at(-1)!.payload as Record<string, unknown>
    expect(sent).toMatchObject({ text: EDITED, replaces: first.runId })
    expect(sent.forceCard).toBeUndefined()
    expect(called('stop').length).toBe(stopsBefore)
    expect(called('chats.rename').filter(c => (c.payload as { title?: string }).title === EDITED)).toHaveLength(0)
    expect(prefsOf(appStore.get(), chatId).editing).toBeUndefined()
    await waitFor(() => expect(screen.getByTestId('edited-divider')).toHaveTextContent('You changed this message'), { timeout: 8000 })
  }, 40000)

  it('× gives the box back what it held, and nothing is sent', async () => {
    const { chatId } = await freshApp()
    await send(QUESTION)
    await waitFor(() => expect(runsOfChat(runsStore.get(), chatId).some(r => r.state === 'done')).toBe(true), { timeout: 15000 })
    answerOnly(runsOfChat(runsStore.get(), chatId).find(r => r.state === 'done')!.runId)
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'my own draft' } })
    await act(async () => { fireEvent.click(await screen.findByTestId('message-edit')) })
    expect(box.value).toBe(QUESTION)
    const sends = called('send').length
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel editing' })) })
    expect(box.value).toBe('my own draft')
    expect(screen.queryByTestId('editing-row')).toBeNull()
    expect(called('send').length).toBe(sends)
  }, 40000)
})

describe('C1: where the pencil shows', () => {
  const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
  const receipt = (): Receipt => ({ durationMs: 4000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 })
  const ev = (runId: string, seq: number) => ({ runId, chatId: 'cm', seq, at: 1000 + seq * 1000 })
  const msg = (id: string, role: 'user' | 'assistant', text: string, runId: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }], metadata: { runId } }) as UIMessage
  const step = (runId: string, seq: number): RunEvent => ({ ...ev(runId, seq), type: 'step', step: { workerId: 'w0', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } })
  const show = (messages: UIMessage[]) => render(<Messages chatId="cm" messages={messages} streaming={false} onRunAgain={() => undefined} />)
  const setup = () => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => ({ ok: true })) as never }) }

  it('a finished answer with no page step: on the latest message only', () => {
    setup()
    ingestEvents([{ ...ev('ra', 1), type: 'run.state', state: 'running' }, { ...ev('ra', 2), type: 'receipt', receipt: receipt() }, { ...ev('ra', 3), type: 'run.state', state: 'done' }])
    const { container } = show([msg('u1', 'user', QUESTION, 'ra'), msg('a1', 'assistant', 'Four.', 'ra')])
    expect(container.querySelectorAll('[data-testid=message-edit]')).toHaveLength(1)
  })
  it('a turn that took a step on a page: no pencil (what it did stays done; Run again is its way)', () => {
    setup()
    ingestEvents([{ ...ev('rb', 1), type: 'run.state', state: 'running' }, step('rb', 2), { ...ev('rb', 3), type: 'receipt', receipt: { ...receipt(), steps: 1 } }, { ...ev('rb', 4), type: 'run.state', state: 'done' }])
    const { container } = show([msg('u1', 'user', 'Read the page for me', 'rb'), msg('a1', 'assistant', 'It says hello.', 'rb')])
    expect(container.querySelector('[data-testid=message-edit]')).toBeNull()
  })
  it('while it works: no pencil', () => {
    setup()
    ingestEvents([{ ...ev('rc', 1), type: 'run.state', state: 'running' }])
    const { container } = show([msg('u1', 'user', QUESTION, 'rc')])
    expect(container.querySelector('[data-testid=message-edit]')).toBeNull()
  })
  it('a turn that holds a second message typed while the answer streamed: no pencil (CE-1: folding it would hide the earlier question)', () => {
    setup()
    ingestEvents([{ ...ev('rd', 1), type: 'run.state', state: 'running' }, { ...ev('rd', 2), type: 'receipt', receipt: receipt() }, { ...ev('rd', 3), type: 'run.state', state: 'done' }])
    const { container } = show([msg('u1', 'user', 'What is the capital of France?', 'rd'), msg('a1', 'assistant', 'Paris.', 'rd'), msg('u2', 'user', 'And of Germany?', 'rd'), msg('a2', 'assistant', 'Berlin.', 'rd')])
    expect(container.textContent).toContain('And of Germany?')
    expect(container.querySelector('[data-testid=message-edit]')).toBeNull()
  })
})

describe('C1: Edit stands beside Copy', () => {
  it('the message’s one-icon cell lays the two icons side by side when Edit is there (jsdom draws no CSS, so the rule is read)', () => {
    const file = ['src/ui/thread.css', 'apps/agent-panel/src/ui/thread.css'].map(f => join(process.cwd(), f)).find(f => existsSync(f))!
    const css = readFileSync(file, 'utf8')
    expect(css).toMatch(/\.ap-bubble--user > \.ap-mine:has\(> \[data-testid="message-edit"\]\) \{[^}]*grid-auto-flow: column;[^}]*width: auto;/)
  })
})

describe('the changed-message marker is a quiet divider (coordinator, 23 Dec: the C1 film)', () => {
  it('words over the fading line: no plate behind the words, the line in two fading halves on either side (jsdom draws no CSS, so the rules are read)', () => {
    const file = ['src/ui/thread.css', 'apps/agent-panel/src/ui/thread.css'].map(f => join(process.cwd(), f)).find(f => existsSync(f))!
    const css = readFileSync(file, 'utf8')
    const text = /\.ap-rerun__text \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(text).not.toMatch(/background/)
    expect(css).toMatch(/\.ap-rerun::before, \.ap-rerun::after \{[^}]*background: var\(--divider\);/)
  })
})
