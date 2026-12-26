// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL3 (SEC-R108b follow-up): a Stop of the person that does not come through this panel's own buttons (the browser toolbar, the phone, another window) also wins over the edited words. The panel does not count
// buttons for that: it reads what the core reports. The save's own Stop ends the old run with the reason `edit`; a Stop of the person's that comes while it ends is recorded by the core as theirs (the run's state is
// told again with `user` / `phone`), and the edited words then start nothing. Each fails without the core's report being read.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { registerEditedSender } from '../chat/useAgentChat'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { PermissionCard } from './PermissionCard'

const mk = (): Card => ({ cardId: 'k1_1', runId: 'r1', revision: 1, sites: ['https://example.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: [] } as unknown as Card)
const OLD = 'Order my usual coffee from the shop'
const WORDS = 'Order my usual tea from the shop and say ZEBRA7'

let invoke: ReturnType<typeof vi.fn>
let sent: ReturnType<typeof vi.fn>
let off: () => void
let stopGate: Promise<void> | undefined
let seq = 10
const state = (s: string, reason?: string) => ingestEvents([{ runId: 'r1', chatId: 'c1', seq: seq++, at: 1000 + seq, type: 'run.state', state: s, ...(reason ? { reason } : {}) } as never])
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  resetRunsForTests()
  stopGate = undefined
  seq = 10
  invoke = vi.fn(async (name: string) => { if (name === 'stop' && stopGate) await stopGate; return undefined })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
  sent = vi.fn(async () => undefined)
  off = registerEditedSender('c1', sent)
  appStore.set(s => ({ ...s, chatId: 'c1', chats: [{ id: 'c1', title: OLD, updatedAt: 1, state: 'idle' } as never] }))
  state('awaiting_rules') // the proposal's run waits at its card
})
afterEach(() => { off(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const calls = (name: string) => invoke.mock.calls.filter(c => c[0] === name)
const pencil = () => document.querySelector('.au-plan__step') as HTMLElement
const settle = (ms = 60) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
async function saveWhileStopIsOnItsWay(): Promise<() => void> {
  render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
  fireEvent.click(pencil())
  const f = screen.getByRole('textbox', { name: 'What Acira will do' })
  fireEvent.change(f, { target: { value: WORDS } })
  let release!: () => void
  stopGate = new Promise<void>(r => { release = r })
  fireEvent.keyDown(f, { key: 'Enter' })
  expect(calls('stop')).toHaveLength(1)
  expect(calls('stop')[0]![1]).toMatchObject({ chatId: 'c1', reason: 'edit' }) // the save's own Stop says it is an edit's
  return release
}

describe('PENCIL3: the person\'s Stop is what the core reports, from any button', () => {
  it.each(['user', 'phone'])('a Stop (%s) comes while the old run ends: the core tells the state again with it, and the edited words are not sent', async reason => {
    const release = await saveWhileStopIsOnItsWay()
    act(() => { state('stopping', 'edit') }) // the edit's own stop
    act(() => { state('stopping', reason) }) // the person's Stop, from the toolbar / the phone / another window: the core adopts it
    act(() => { state('stopped') })
    release()
    await settle()
    expect(sent).not.toHaveBeenCalled()
    expect(calls('chats.rename')).toHaveLength(0)
    expect(screen.queryByRole('textbox', { name: 'What Acira will do' })).toBeNull() // no field comes back
  })

  it('control: the run ends with the edit\'s own reason: the words go out', async () => {
    const release = await saveWhileStopIsOnItsWay()
    act(() => { state('stopping', 'edit') })
    act(() => { state('stopped') })
    release()
    await waitFor(() => expect(sent).toHaveBeenCalledWith(WORDS, 'r1', expect.any(Function)))
  })
})

describe('PENCIL3 (REAL53): Esc closes the open field wherever the focus is', () => {
  it('after a click elsewhere the field stays open with the words; Esc pressed there closes it (and is not also the first press of Esc-to-stop); nothing is sent', () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    fireEvent.click(pencil())
    const f = screen.getByRole('textbox', { name: 'What Acira will do' })
    fireEvent.change(f, { target: { value: WORDS } })
    const elsewhere = document.createElement('input')
    document.body.appendChild(elsewhere)
    elsewhere.focus()
    fireEvent.blur(f, { relatedTarget: elsewhere })
    expect((screen.getByRole('textbox', { name: 'What Acira will do' }) as HTMLTextAreaElement).value).toBe(WORDS) // still open: the words are not lost
    const reachedOthers = fireEvent.keyDown(elsewhere, { key: 'Escape' })
    expect(reachedOthers).toBe(false) // taken by the field's close
    expect(screen.queryByRole('textbox', { name: 'What Acira will do' })).toBeNull()
    expect(sent).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(elsewhere, { key: 'Escape' })).toBe(true) // nothing open any more: Esc is everybody else's again
    elsewhere.remove()
  })
})
