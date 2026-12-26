// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: a past chat is its title; the mark is for what runs, needs the person, or failed and has not been opened since. One group "Now" for what runs and what needs the person.
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSummary } from '../ipc/types'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests, runsStore } from '../state/runs'
import { ChatsList, groupChats } from './ChatsPopover'
import { failedStore, isFreshFailure, noteFailureSeen, useSeesFailure } from './failed'

const chat = (id: string, more: Partial<ChatSummary> = {}): ChatSummary => ({ id, title: `Chat ${id}`, updatedAt: Date.now(), state: 'done', ...more })
const List = ({ chats }: { chats: ChatSummary[] }) => <ChatsList rows={groupChats(chats, runsStore.get(), '')} hits={new Map()} onPicked={() => undefined} />
const row = (name: string) => screen.getByText(name).closest('.ap-chatrow') as HTMLElement
const invoke = vi.fn(async (..._: unknown[]) => ({}))
beforeEach(() => {
  localStorage.clear(); resetRunsForTests(); failedStore.set({}); invoke.mockClear()
  setIpcForTests({ invoke: invoke as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  appStore.set(s => ({ ...s, chatId: 'open', chats: [] }))
})
afterEach(() => { cleanup(); setIpcForTests(undefined) })

describe('what a row of the chat list shows', () => {
  it('a past chat, also one that was stopped or cut off, is its title: no mark and no icon; when and how it ended are its tooltip and for a screen reader', () => {
    render(<List chats={[chat('a'), chat('b', { state: 'stopped' }), chat('c', { state: 'interrupted' })]} />)
    for (const id of ['a', 'b', 'c']) { expect(row(`Chat ${id}`).dataset.mark).toBeUndefined(); expect(row(`Chat ${id}`).querySelector('.ap-mark, .ap-lights, .ap-chatrow__glyph')).toBeNull() }
    expect(screen.getByText('Chat b').title).toBe('Chat b · Stopped')
    expect(within(row('Chat b')).getByRole('button', { name: /^Chat b\s*Stopped$/ })).toBeInTheDocument()
  })
  it('what needs the person comes first in the one group "Now", and says so in words', () => {
    render(<List chats={[chat('a'), chat('n', { needsYou: true, updatedAt: Date.now() - 9_000 })]} />)
    const now = screen.getByRole('group', { name: 'Now' })
    expect(within(now).getByText('Chat n')).toBeInTheDocument(); expect(within(now).queryByText('Chat a')).toBeNull()
    expect(row('Chat n').dataset.mark).toBe('needs')
    expect(within(row('Chat n')).getByRole('button', { name: /^Chat n\s*Needs you$/ })).toBeInTheDocument()
  })
  it('a failed chat is marked until it has been opened, and again when it fails anew', () => {
    const failed = chat('f', { state: 'error', runId: 'r1', failedUnseen: true })
    const view = render(<List chats={[failed]} />)
    expect(row('Chat f').dataset.mark).toBe('failed')
    act(() => noteFailureSeen(failed))
    expect(row('Chat f').dataset.mark).toBeUndefined()
    view.rerender(<List chats={[{ ...failed, runId: 'r2', updatedAt: Date.now() + 1 }]} />)
    expect(row('Chat f').dataset.mark).toBe('failed')
    expect(invoke.mock.calls.filter(c => c[0] === 'chats.failureSeen')).toEqual([['chats.failureSeen', { chatId: 'f' }]]) // the core keeps it, on the chat's own row
    expect(localStorage.length).toBe(0) // and the panel keeps nothing
  })
  it('a failure the core does not call unseen (it was opened before, or is older than the mark itself) has none', () => {
    render(<List chats={[chat('old', { state: 'error', runId: 'r0' })]} />); expect(row('Chat old').dataset.mark).toBeUndefined()
  })
  it('having the chat on screen is seeing it', () => {
    const failed = chat('open', { state: 'error', runId: 'r1', failedUnseen: true })
    const Open = () => { useSeesFailure('open'); return null }
    act(() => appStore.set(s => ({ ...s, chats: [failed] })))
    render(<Open />)
    expect(isFreshFailure(failed)).toBe(false)
  })
})
