// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL1, the whole panel against the scripted backend (ChatView, its real send path, the plan card): the person edits the task on the plan card and saves. What the card shows is what runs: the old proposal ends
// (Stop, nothing applied), the edited words go out as a new message of the same chat (the plan card is asked for again), a fresh card comes for them, and only THAT card can be run. What was typed in the composer stays.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, patchPrefs, prefsOf } from '../state/app'
import { resetRunsForTests, runsOfChat, runsStore } from '../state/runs'
import { App } from './App'

let bridge: MockBridge
beforeAll(() => {
  bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] })
  window.aciraAgent = bridge
  setIpcForTests(undefined)
})
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })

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
const indexOf = (name: string, nth = 0) => bridge.calls.indexOf(called(name)[nth]!)
const ORIGINAL = 'Order my usual coffee from bluebottle'
const EDITED = 'Order my usual tea from bluebottle and say ZEBRA7'

describe('PENCIL1: the edited task on the plan card is what runs', () => {
  it('the save ends the old proposal, sends the edited words as the next message, brings a fresh card, and only that card runs; the composer keeps its words', async () => {
    await freshApp()
    await send(ORIGINAL)
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    const firstCardId = (document.querySelector('.au-plan[data-card-id]') as HTMLElement).dataset.cardId!
    // something half typed in the composer while the card is open
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'half typed words' } })

    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    const field = screen.getByRole('textbox', { name: 'What Acira will do' }) as HTMLTextAreaElement
    expect(field.value).toBe(ORIGINAL)
    fireEvent.change(field, { target: { value: EDITED } })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })

    // the old card is over at once: nothing on screen can run it (it is hidden, then a record)
    expect(document.querySelector(`.au-plan[data-card-id="${firstCardId}"][data-draft]`)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
    // the old run was stopped BEFORE the edited words went out, and the words went out as a new message with the plan card asked for
    await waitFor(() => expect(called('send')).toHaveLength(2), { timeout: 5000 })
    expect(called('stop').length).toBeGreaterThanOrEqual(1)
    expect(indexOf('stop')).toBeLessThan(indexOf('send', 1))
    expect(called('send')[1]!.payload).toMatchObject({ text: EDITED, posture: 'ask_first' })
    expect(called('chats.rename').at(-1)!.payload).toMatchObject({ title: EDITED })
    expect(called('card.apply')).toHaveLength(0) // nothing was applied by the edit
    expect(box.value).toBe('half typed words') // the composer is as it was

    // the thread shows the edited words as the person's message, and a FRESH card comes for them
    await waitFor(() => expect([...document.querySelectorAll('.ap-bubble--user')].some(b => b.textContent?.includes(EDITED))).toBe(true), { timeout: 5000 })
    await waitFor(() => {
      const ids = [...document.querySelectorAll('.au-plan[data-card-id]')].map(e => (e as HTMLElement).dataset.cardId).filter(id => id !== firstCardId)
      expect(ids).toHaveLength(1)
    }, { timeout: 8000 })
    const live = document.querySelector('.au-plan[data-draft]') as HTMLElement
    expect(live.dataset.cardId).not.toBe(firstCardId)
    // exactly ONE Run is on screen, and it is the fresh card's
    const runs = screen.getAllByRole('button', { name: 'Run' })
    expect(runs).toHaveLength(1)
    expect(live.contains(runs[0]!)).toBe(true)
    await act(async () => { fireEvent.click(runs[0]!) })
    expect(called('card.apply')).toHaveLength(1)
    expect(called('card.apply')[0]!.payload).toMatchObject({ cardId: live.dataset.cardId })
    expect(called('card.apply')[0]!.payload).not.toMatchObject({ cardId: firstCardId })
  }, 40000)

  it('Run again after the edit sends the edited words (they are the chat\'s last message), not the ones they replaced', async () => {
    await freshApp()
    await send(ORIGINAL)
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    const field = screen.getByRole('textbox', { name: 'What Acira will do' })
    fireEvent.change(field, { target: { value: EDITED } })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    await waitFor(() => expect(called('send')).toHaveLength(2), { timeout: 5000 })
    await waitFor(() => expect(document.querySelector('.au-plan[data-draft]')).not.toBeNull(), { timeout: 8000 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Change it' })) }) // 22 Dec 2026: Not now is in the plan that can be changed
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Not now' })) })
    const again = await screen.findByRole('button', { name: /Run again/ }, { timeout: 8000 })
    await act(async () => { fireEvent.click(again) })
    await waitFor(() => expect(called('send')).toHaveLength(3), { timeout: 5000 })
    expect((called('send')[2]!.payload as { text: string }).text).toBe(EDITED)
  }, 40000)

  it('an unchanged save sends nothing and leaves the card as it was', async () => {
    await freshApp()
    await send(ORIGINAL)
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    const field = screen.getByRole('textbox', { name: 'What Acira will do' })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    await act(async () => { await new Promise(r => setTimeout(r, 150)) })
    expect(called('send')).toHaveLength(1)
    expect(called('stop')).toHaveLength(0)
    expect(called("chats.rename").map(c => c.payload)).toEqual([])
    expect(within(screen.getByRole('region', { name: 'What it may do' })).getByRole('button', { name: 'Run' })).not.toBeDisabled()
  }, 20000)

  it('words the engine would not ask a card for still ask for one: the person was shown a card for the words they replace (the request only ever adds caution)', async () => {
    await freshApp()
    await send(ORIGINAL)
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    const field = screen.getByRole('textbox', { name: 'What Acira will do' })
    // PLAN-FIRST (19 Dec 2026): was 'Say ZEBRA7 and tell me the heading of example.org'; a typed task that reads a page now gets the engine's plan card by itself, so the words the engine would
    // not ask a card for are plain chat now
    fireEvent.change(field, { target: { value: 'Say ZEBRA7 and tell me a joke' } })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    await waitFor(() => expect(called('send')).toHaveLength(2), { timeout: 5000 })
    expect(called('send')[1]!.payload).toMatchObject({ text: 'Say ZEBRA7 and tell me a joke', posture: 'ask_first', forceCard: true })
  }, 30000)

  it('a message of 1,000 characters edited on the card goes out whole', async () => {
    await freshApp()
    await send(ORIGINAL)
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    const long = `Order my usual coffee from bluebottle. ${'Then also check the price of the beans. '.repeat(26)}`.trim()
    expect(long.length).toBeGreaterThan(1000)
    fireEvent.change(screen.getByRole('textbox', { name: 'What Acira will do' }), { target: { value: long } })
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'What Acira will do' }), { key: 'Enter' }) })
    await waitFor(() => expect(called('send')).toHaveLength(2), { timeout: 5000 })
    expect((called('send')[1]!.payload as { text: string }).text).toBe(long)
  }, 30000)
})

describe('PENCIL1: what belonged to the original message goes with the edited words; the old turn is one quiet line', () => {
  const csv = () => new File(['name,price\nA,1\n'], 'prices.csv', { type: 'text/csv' })
  const ctx = (selection: string) => ({ type: 'context', value: { url: 'https://news.example/story', title: 'Story', tabId: 't1', selection } })

  it('its file, the text it selected on the page and its chosen skill come along; the composer\'s own file, words and skill stay in the composer', async () => {
    const { chatId } = await freshApp()
    patchPrefs(chatId, { skill: { kind: 'skill', id: 'sk-orig', name: 'Orig skill' } })
    fireEvent.change(screen.getByTestId('file-input'), { target: { files: [csv()] } })
    await screen.findByRole('list', { name: 'Attached files' })
    act(() => bridge.emitShell(ctx('The quick brown fox')))
    fireEvent.click(await screen.findByRole('button', { name: 'Use selected text' }))
    await send(ORIGINAL)
    expect(called('send')[0]!.payload).toMatchObject({ text: ORIGINAL, skillId: 'sk-orig', files: [{ name: 'prices.csv' }], selection: { text: 'The quick brown fox' } })
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    // the composer gets its OWN things while the card is open: another file, another skill, half typed words
    fireEvent.change(screen.getByTestId('file-input'), { target: { files: [new File(['x'], 'other.txt', { type: 'text/plain' })] } })
    await screen.findByRole('list', { name: 'Attached files' })
    patchPrefs(chatId, { skill: { kind: 'skill', id: 'sk-composer', name: 'Composer skill' } })
    fireEvent.change(screen.getByLabelText('Message to Acira'), { target: { value: 'half typed words' } })

    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    expect(screen.queryByTestId('card-edit-lost')).toBeNull() // everything of the original can come along: nothing to warn about
    const field = screen.getByRole('textbox', { name: 'What Acira will do' })
    fireEvent.change(field, { target: { value: EDITED } })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    await waitFor(() => expect(called('send')).toHaveLength(2), { timeout: 5000 })
    const second = called('send')[1]!.payload as { text: string; skillId?: string; files?: Array<{ name: string }>; selection?: { text: string; tabId: string | null } }
    expect(second.text).toBe(EDITED)
    expect(second.skillId).toBe('sk-orig') // the original's skill, not the composer's
    expect(second.files!.map(f => f.name)).toEqual(['prices.csv']) // the original's file only
    expect(second.selection).toMatchObject({ text: 'The quick brown fox', tabId: 't1' })
    // the composer is as it was: its own file, skill and words
    const prefs = prefsOf(appStore.get(), chatId)
    expect(prefs.files.map(f => f.name)).toEqual(['other.txt'])
    expect(prefs.skill?.id).toBe('sk-composer')
    expect((screen.getByLabelText('Message to Acira') as HTMLTextAreaElement).value).toBe('half typed words')
  }, 40000)

  it('the old turn becomes ONE quiet line (no old message, no stopped block, no Run again with the old words); the edited words stand as the person\'s message', async () => {
    await freshApp()
    await send(ORIGINAL)
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'Edit what Acira will do' }))
    const field = screen.getByRole('textbox', { name: 'What Acira will do' })
    fireEvent.change(field, { target: { value: EDITED } })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    await waitFor(() => expect(screen.getByTestId('edited-divider')).toHaveTextContent('You changed this task before it started.'), { timeout: 8000 })
    // (PENCIL3, REAL53: the quiet line is there from the save on, so the edited message stands a moment after it: wait for it)
    await waitFor(() => expect([...document.querySelectorAll('.ap-bubble--user')].filter(b => (b.textContent ?? '').includes(EDITED))).toHaveLength(1), { timeout: 8000 })
    const bubbles = [...document.querySelectorAll('.ap-bubble--user')].map(b => b.textContent ?? '')
    expect(bubbles.some(b => b.includes(ORIGINAL))).toBe(false)
    expect(bubbles.filter(b => b.includes(EDITED))).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /Run again/ })).toBeNull()
    expect(screen.queryByText(/Stopped before/)).toBeNull()
    // the fresh card is the only card, and Run is its
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Run' })).toHaveLength(1), { timeout: 8000 })
  }, 40000)

  it('a turn that is still the LAST one is never drawn as replaced (nothing stands after it): it keeps its card, whatever was recorded', async () => {
    const { chatId } = await freshApp()
    await send(ORIGINAL)
    await screen.findByRole('region', { name: 'What it may do' }, { timeout: 5000 })
    const runId = runsOfChat(runsStore.get(), chatId)[0]!.runId
    act(() => patchPrefs(chatId, { editedRuns: [runId] }))
    expect(screen.queryByTestId('edited-divider')).toBeNull()
    expect(screen.getByRole('region', { name: 'What it may do' })).toBeInTheDocument()
    expect([...document.querySelectorAll('.ap-bubble--user')].some(b => b.textContent?.includes(ORIGINAL))).toBe(true)
  }, 20000)
})
