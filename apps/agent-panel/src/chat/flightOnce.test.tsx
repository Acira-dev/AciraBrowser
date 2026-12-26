// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// A message sent while the last answer's stream is still closing is shown ahead (aheadMessage.ts), then the live one of the same id takes over, then its run. The flight from the box (sendFly.ts) is taken by that bubble once: it stays the same
// element all the way, so nothing flies a second time.
import { act, cleanup, render } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { aheadMessage } from './aheadMessage'
import { forgetPlacesForTests, Messages } from './Messages'

const mock = vi.hoisted(() => ({ took: [] as (HTMLElement | null)[] }))
vi.mock('./sendFly', async original => ({ ...(await original<typeof import('./sendFly')>()), takeFlight: (b: HTMLElement | null) => { mock.took.push(b); return true } }))

const CHAT = 'c1', state = (seq: number, s: string, runId: string): RunEvent => ({ runId, chatId: CHAT, seq, at: 1000 + seq * 1000, type: 'run.state', state: s }) as RunEvent
const msg = (id: string, role: 'user' | 'assistant', text: string, runId?: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }], ...(runId ? { metadata: { runId } } : {}) }) as UIMessage
beforeEach(() => {
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never, onEvent: (() => () => undefined) as never })
  resetRunsForTests(); finishOnboarding(); forgetPlacesForTests(); mock.took = []
  appStore.set(s => ({ ...s, chatId: CHAT, view: 'chat', surface: 'side', providersLoaded: true, settingsLoaded: true, tabs: [] }))
})
afterEach(() => { cleanup(); setIpcForTests(undefined) })

it('the message shown ahead takes the flight, and neither the live message nor its run takes it again', async () => {
  const el = (messages: UIMessage[], streaming: boolean) => <Messages chatId={CHAT} messages={messages} streaming={streaming} onRunAgain={() => undefined} />, old = [msg('u1', 'user', 'Which ones?', 'r1'), msg('a1', 'assistant', 'Three.', 'r1')], own = aheadMessage('u-2', [], 'And the cheapest one?')
  ingestEvents([state(1, 'running', 'r1'), state(2, 'done', 'r1')])
  const { rerender } = render(el(old, true)); await act(async () => { await Promise.resolve() }); const bubble = () => [...document.querySelectorAll<HTMLElement>('.ap-bubble--user')].at(-1)!
  mock.took = []
  const next = async (messages: UIMessage[], streaming: boolean) => { rerender(el(messages, streaming)); await act(async () => { await Promise.resolve() }) }
  await next([...old, own], true); const first = bubble(); expect(first.textContent).toContain('And the cheapest one?'); expect(mock.took).toEqual([first])
  await next([...old, { ...own }], true)
  await act(async () => { ingestEvents([state(3, 'running', 'r2')]) }); await next([...old, { ...own }, msg('a2', 'assistant', 'Blue bay.', 'r2')], true)
  await act(async () => { ingestEvents([state(4, 'done', 'r2')]) }); await next([...old, { ...own }, msg('a2', 'assistant', 'Blue bay.', 'r2')], false)
  expect(bubble()).toBe(first); expect(document.querySelectorAll('.ap-bubble--user')).toHaveLength(2); expect(mock.took).toEqual([first])
})
