// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (R3): a chat whose last run stopped at a step that needs the person, or at a limit, is never "done" in the lists of chats and in the notice at the top of the page.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { normalizeChat } from '../ipc/normalize'
import { setIpcForTests } from '../ipc/client'
import type { ChatSummary } from '../ipc/types'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { ChatsList, groupChats } from './ChatsPopover'
import { NeedsYouBanner } from './NeedsYouBanner'
import { checkRuns, noticesStore, resetNoticesForTests } from './notices'

const at = Date.now()
const state = (chatId: string, seq: number, s: string, reason?: string) => ({ runId: `r-${chatId}`, chatId, seq, at: at + seq, type: 'run.state', state: s, ...(reason ? { reason } : {}) }) as RunEvent
const budget = (chatId: string, seq: number) => ({ runId: `r-${chatId}`, chatId, seq, at: at + seq, type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_steps' } }) as RunEvent
const chat = (id: string, more: Partial<ChatSummary> = {}): ChatSummary => ({ id, title: `Chat ${id}`, updatedAt: at - 1000, state: 'running', ...more })
const rows = (chats: ChatSummary[], filter?: 'done' | 'stopped') => groupChats(chats, runsStore.get(), '', undefined, filter ? { filter } : {})
const List = ({ chats }: { chats: ChatSummary[] }) => <ChatsList rows={rows(chats)} hits={new Map()} onPicked={() => undefined} />
const row = (name: string) => screen.getByText(name).closest('.ap-chatrow') as HTMLElement
const NEEDS = [state('n', 1, 'running'), state('n', 2, 'stopping', 'needs_you'), state('n', 3, 'stopped')]
const LIMIT = [state('l', 1, 'running'), budget('l', 2), state('l', 3, 'done')]
const CREDITS = [state('c', 1, 'running'), state('c', 2, 'stopping', 'guard_credits_out'), state('c', 3, 'stopped')]
beforeEach(() => {
  resetRunsForTests(); resetNoticesForTests()
  setIpcForTests({ invoke: (async () => null) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never, onChunk: (() => () => undefined) as never })
  appStore.set((s) => ({ ...s, chatId: 'open', chats: [chat('n'), chat('l'), chat('c'), chat('d')] }))
})
afterEach(() => { cleanup(); setIpcForTests(undefined); vi.restoreAllMocks(); delete (Element.prototype as { animate?: unknown }).animate })

describe('the chat rows', () => {
  it('say it from the stored list, in a word; the filter "Done" leaves them out', () => {
    const chats = [chat('n', { state: 'stopped', ended: 'needs_you' }), chat('l', { state: 'done', ended: 'limit' }), chat('d', { state: 'done' })]
    render(<List chats={chats} />)
    expect(screen.getByText('Chat n').title).toBe('Chat n · Needs you')
    expect(screen.getByText('Chat l').title).toBe('Chat l · Paused at a limit')
    expect(rows(chats, 'done').map((r) => r.id)).toEqual(['d'])
    expect(rows(chats, 'stopped').map((r) => r.id).sort()).toEqual(['l']) // RULED 25 Dec 2026 (review round, finding 10): 'n' is under "Needs you" (run/ruledEndings.test.tsx)
  })
  it('and at once from the run itself, before the list is read again; a finished one after it is done again', () => {
    ingestEvents([...NEEDS, ...LIMIT, ...CREDITS])
    const ended = (list: ChatSummary[]) => Object.fromEntries(rows(list).map((r) => [r.id, r.ended]))
    expect(ended([chat('n'), chat('l'), chat('c'), chat('d')])).toEqual({ n: 'needs_you', l: 'limit', c: 'limit', d: undefined })
    // the list knows a later run than this view does
    expect(ended([chat('n', { runId: 'later', updatedAt: at + 9000, state: 'done' })])).toEqual({ n: undefined })
  })
  it('the row has no tick of a finished task when such a run ends; a finished one has it', () => {
    // the marks move only where the page can (agent-ui/motion.ts moves())
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Chrome')
    Element.prototype.animate = (() => ({ cancel() {}, finished: Promise.resolve() })) as never
    ingestEvents([state('n', 1, 'running'), state('d', 1, 'running')])
    const chats = [chat('n'), chat('d')]
    const view = render(<List chats={chats} />)
    expect([row('Chat n').dataset.mark, row('Chat d').dataset.mark]).toEqual(['run', 'run'])
    ingestEvents([...NEEDS.slice(1), state('d', 2, 'done')])
    view.rerender(<List chats={chats} />)
    expect([row('Chat n').dataset.mark, row('Chat d').dataset.mark]).toEqual([undefined, 'check'])
  })
  it('only the two known words are taken from the list', () => {
    expect(normalizeChat({ id: 'a', ended: 'needs_you' })).toMatchObject({ ended: 'needs_you' })
    expect(normalizeChat({ id: 'a', ended: 'anything' })).not.toHaveProperty('ended')
  })
})

it('the notice of another chat says "needs you" or "paused at a limit", never "is done"', () => {
  ingestEvents([NEEDS[0]!, LIMIT[0]!, CREDITS[0]!]); checkRuns()
  ingestEvents([...NEEDS.slice(1), ...LIMIT.slice(1), ...CREDITS.slice(1)]); checkRuns()
  expect(noticesStore.get().list.map((n) => [n.chatId, n.kind])).toEqual([['n', 'needs'], ['l', 'limit'], ['c', 'limit']])
  render(<NeedsYouBanner />)
  const said = screen.getAllByRole('button').map((x) => x.textContent)
  expect(said[0]).toMatch(/Chat n.*needs you/)
  expect(said[1]).toMatch(/Chat l.*paused at a limit/)
  expect(document.body.textContent).not.toMatch(/is done|didn’t finish/)
})
