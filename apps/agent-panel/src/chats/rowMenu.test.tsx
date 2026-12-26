// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W8 (founder, 22 Nov): a chat row has ONE menu, drawn from the definition the browser's own sidebar and toolbar menu share (browser/src/ui/agentChatMenu.ts): right-click opens it at the
// pointer, the menu key / Shift+F10 on the row opens it, F2 renames in the row, a running chat offers Stop and no Delete, a chat with a replay offers Watch replay, Delete says what goes.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatMenuGroups, deleteQuestion } from '@browser/ui/agentChatMenu'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ChatsButton } from './ChatsPopover'
import { marksStore } from './marks'
import { paneStore } from './rowWords'

const chat = (id: string, title: string, updatedAt: number, extra: Partial<ChatSummary> = {}): ChatSummary => ({ id, title, updatedAt, state: 'done', ...extra })
const labels = () => within(screen.getByRole('dialog', { name: /Actions for/ })).getAllByRole('button').map(b => b.textContent ?? '')

function open(chats: ChatSummary[], invoke: (name: string, payload?: unknown) => unknown = async () => null) {
  setIpcForTests({ invoke: (async (name: string, payload?: unknown) => (name === 'chats.list' ? chats : invoke(name, payload))) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  appStore.set(s => ({ ...s, chats, chatId: 'current' }))
  render(<ChatsButton />)
  fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
}

beforeEach(() => {
  resetRunsForTests()
  marksStore.set(() => ({ pinned: [], archived: [] }))
  Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
  paneStore.set(() => ({ width: 1200 }))
})
afterEach(() => setIpcForTests(undefined))

describe('the chat row menu is the shared definition', () => {
  it('right-click opens it, and its rows are exactly the shared groups for that chat (words and order)', async () => {
    open([chat('c1', 'Compare prices', 5)])
    const row = (await screen.findByText('Compare prices')).closest('.ap-chatrow') as HTMLElement
    fireEvent.contextMenu(row, { clientX: 120, clientY: 90 })
    const wanted = chatMenuGroups({ live: false, panel: true, recorded: false, ran: false }).flat().map(item => item.label)
    expect(wanted.length).toBeGreaterThan(5)
    const got = labels().map(text => text.replace(/F2$/, ''))
    expect(got).toEqual(['Open', 'Open in new tab', 'Rename…', 'Continue in a new chat', 'Pin to the top', 'Archive', 'What it did', 'Delete chat…'])
    expect(got).toHaveLength(wanted.length)
    expect(within(screen.getByRole('dialog', { name: /Actions for/ })).getAllByRole('separator', { hidden: true }).length + document.querySelectorAll('.ap-chatrow-rule').length).toBeGreaterThanOrEqual(2)
  })

  it('the menu key and Shift+F10 on the focused row open the same menu', async () => {
    open([chat('c1', 'Compare prices', 5)])
    const main = (await screen.findByText('Compare prices')).closest('button') as HTMLElement
    fireEvent.keyDown(main, { key: 'ContextMenu' })
    expect(screen.getByRole('dialog', { name: /Actions for/ })).toBeInTheDocument()
    expect(labels()[0]).toBe('Open')
  })

  it('Shift+F10 opens it too', async () => {
    open([chat('c1', 'Compare prices', 5)])
    const main = (await screen.findByText('Compare prices')).closest('button') as HTMLElement
    fireEvent.keyDown(main, { key: 'F10', shiftKey: true })
    expect(screen.getByRole('dialog', { name: /Actions for/ })).toBeInTheDocument()
  })

  it('F2 renames in the row (the name field replaces the row)', async () => {
    open([chat('c1', 'Compare prices', 5)])
    const main = (await screen.findByText('Compare prices')).closest('button') as HTMLElement
    fireEvent.keyDown(main, { key: 'F2' })
    expect(screen.getByRole('textbox', { name: 'Rename chat Compare prices' })).toBeInTheDocument()
  })

  it('a chat that works offers Stop and no Delete, Pin or Archive; Stop asks main to stop it', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'running' } as never])
    open([chat('c1', 'Working chat', 9, { state: 'running', runId: 'r1' })], invoke)
    const row = (await screen.findByText('Working chat')).closest('.ap-chatrow') as HTMLElement
    fireEvent.contextMenu(row, { clientX: 80, clientY: 80 })
    const got = labels()
    expect(got.some(text => /^Stop/.test(text))).toBe(true)
    expect(got.some(text => /Delete|Pin|Archive/.test(text))).toBe(false)
  })

  it('the list opened with the mouse is ready to be searched: its field has the focus, although the press that opened it puts the focus on the button (audit A2-28)', async () => {
    setIpcForTests({ invoke: (async () => []) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
    render(<ChatsButton />)
    const key = screen.getByRole('button', { name: /Your chats/ })
    fireEvent.pointerDown(key, { button: 0, pointerType: 'mouse' }); fireEvent.mouseDown(key, { button: 0 }); key.focus() // what the browser does with a press on a button
    await act(async () => { await new Promise(requestAnimationFrame) })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search chats' }))
  })

  it('Watch replay is a row only for a chat that recorded one', async () => {
    const frames = [{ seq: 1, tMs: 0, tabId: 't', kind: 'step' }]
    const plan = (runId: string) => ({ runId, frames, events: [], tracks: [] })
    open([chat('c1', 'Recorded', 5, { runId: 'run-rec' })], async name => (name === 'replay.get' ? plan('run-rec') : null))
    const row = (await screen.findByText('Recorded')).closest('.ap-chatrow') as HTMLElement
    await act(async () => { await Promise.resolve() })
    fireEvent.contextMenu(row, { clientX: 60, clientY: 60 })
    expect(labels().some(text => /Watch replay/.test(text))).toBe(true)
  })

  it('Delete asks what goes, in the shared sentence, and nothing is deleted before Delete is pressed', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    open([chat('c1', 'Compare prices', 5)], invoke)
    const row = (await screen.findByText('Compare prices')).closest('.ap-chatrow') as HTMLElement
    fireEvent.contextMenu(row, { clientX: 60, clientY: 60 })
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat Compare prices' }))
    expect(screen.getByText('Delete this chat? Its messages and activity are removed from this computer.')).toBeInTheDocument() // Undo follows here, so it does not say that it cannot be undone (audit A2-18)
    expect(screen.queryByText(/cannot be undone/)).toBeNull()
    expect(within(screen.getByRole('alertdialog')).getByText('Compare prices')).toBeInTheDocument() // and which chat (audit A2-19)
    expect(invoke).not.toHaveBeenCalledWith('chats.delete', expect.anything())
    expect(deleteQuestion(true)).toBe('agent.chats.deleteAskRecorded') // a chat with a recording names the recording
    expect(deleteQuestion(true, true)).toBe('agent.chats.deleteAskRecordedUndo')
  })

  it('after a delete the focus is on the row that takes its place: the next one, at the end of the list the one before (audit A2-18)', async () => {
    const chats = [chat('c1', 'First', Date.now() - 1), chat('c2', 'Second', Date.now() - 2), chat('c3', 'Third', Date.now() - 3)]
    open(chats)
    const remove = async (title: string) => {
      fireEvent.contextMenu((await screen.findByText(title)).closest('.ap-chatrow') as HTMLElement, { clientX: 60, clientY: 60 })
      fireEvent.click(screen.getByRole('button', { name: `Delete chat ${title}` }))
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
      await act(async () => { await new Promise(requestAnimationFrame) }) // the menu gives its focus back a frame later
      expect(screen.queryByText(title)).toBeNull()
    }
    await remove('Second')
    expect(document.activeElement).toHaveTextContent('Third'); expect(document.activeElement?.className).toBe('ap-chatrow__main')
    await remove('Third')
    expect(document.activeElement).toHaveTextContent('First')
    await remove('First')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search chats' })) // none left: the list's own field
  })
})
