// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL2, the review round (SEC-R108): Stop wins over the edited words, and leaving the field never sends them. Only Enter in the field, or Run with changed words, sends the words. Each of these fails on the code
// before this round (6ad5b5d4a), where every blur was a save (a click on Stop, the composer or the page started the NEW task after the person pressed Stop) and the key guard swallowed Enter on every button of the card.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { registerEditedSender, stopAllChats, stopChat } from '../chat/useAgentChat'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { PermissionCard } from './PermissionCard'
import { openChange } from './testMay'

const mk = (over: Partial<Card> = {}): Card => ({ cardId: 'k1_1', runId: 'r1', revision: 1, sites: ['https://example.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: [], ...over } as unknown as Card)
const OLD = 'Order my usual coffee from the shop'
const WORDS = 'Order my usual tea from the shop and say ZEBRA7'

let invoke: ReturnType<typeof vi.fn>
let sent: ReturnType<typeof vi.fn>
let off: () => void
let stopGate: Promise<void> | undefined
beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  resetRunsForTests()
  stopGate = undefined
  invoke = vi.fn(async (name: string) => { if (name === 'stop' && stopGate) await stopGate; return undefined })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as IpcClient)
  sent = vi.fn(async () => undefined)
  off = registerEditedSender('c1', sent)
  appStore.set(s => ({ ...s, chatId: 'c1', chats: [{ id: 'c1', title: OLD, updatedAt: 1, state: 'idle' } as never] }))
})
afterEach(() => { off(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const calls = (name: string) => invoke.mock.calls.filter(c => c[0] === name)
const pencil = () => document.querySelector('.au-plan__step') as HTMLElement
const field = () => screen.getByRole('textbox', { name: 'What Acira will do' }) as HTMLTextAreaElement
const notNow = () => screen.getByRole('button', { name: 'Not now' })
const typed = () => { fireEvent.click(pencil()); const f = field(); fireEvent.change(f, { target: { value: WORDS } }); return f }
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 40)) })

describe('PENCIL2 (SEC-R108): leaving the field sends nothing', () => {
  it.each([
    ['the composer (or any other field)', () => { const el = document.createElement('input'); document.body.appendChild(el); return el }],
    ['the Options row of the card', () => document.querySelector('.au-plan button:not(.au-plan__step):not([data-pc-run])') as HTMLElement],
    ['the page (no element)', () => null],
  ])('a click away onto %s: nothing is sent, nothing is stopped, the field stays open with the words', async (_name, target) => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = typed()
    fireEvent.blur(f, { relatedTarget: target() })
    await settle()
    expect(sent).not.toHaveBeenCalled()
    expect(calls('stop')).toHaveLength(0)
    expect(calls('chats.rename')).toHaveLength(0)
    expect(field().value).toBe(WORDS) // the words are not lost: the field is still there
    // …and they still go with Enter in the field
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(sent).toHaveBeenCalledWith(WORDS, 'r1', expect.any(Function)))
  })

  it('a click on Stop right after typing (the button takes the focus, the field blurs): the run stops and NO new task starts', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = typed()
    const stop = document.createElement('button'); document.body.appendChild(stop)
    stop.focus()
    fireEvent.blur(f, { relatedTarget: stop })
    await act(async () => { await stopChat('c1') }) // what the composer's and the pill's Stop do
    await settle()
    expect(sent).not.toHaveBeenCalled()
  })
})

describe('PENCIL2 (SEC-R108): a Stop that comes after the save wins', () => {
  it.each([
    ['the Stop of the composer / pill / toolbar / shortcut (stopChat)', () => stopChat('c1')],
    ['Stop all', () => stopAllChats()],
  ])('Stop during the wait: %s: the edited words are not sent, the field does not come back', async (_name, press) => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = typed()
    let release!: () => void
    stopGate = new Promise<void>(r => { release = r }) // the save's own Stop is still on its way
    fireEvent.keyDown(f, { key: 'Enter' }) // the save: stop first, then the words
    expect(calls('stop')).toHaveLength(1)
    const pressed = press() // the person presses Stop in the meantime
    release()
    await act(async () => { await pressed; await new Promise(r => setTimeout(r, 60)) })
    expect(sent).not.toHaveBeenCalled() // nothing started after the person said Stop
    expect(calls('chats.rename')).toHaveLength(0)
    expect(screen.queryByRole('textbox', { name: 'What Acira will do' })).toBeNull() // the field is not brought back
    expect(calls('card.apply')).toHaveLength(0)
  })

  it('without a Stop of the person the same save goes out as before (control)', async () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    const f = typed()
    fireEvent.keyDown(f, { key: 'Enter' })
    await waitFor(() => expect(sent).toHaveBeenCalledWith(WORDS, 'r1', expect.any(Function)))
  })
})

describe('PENCIL2 (SEC-R108): the key guard holds back Run only', () => {
  it('Not now answers the keyboard right after the field closed (it was dropped for 0.9 s)', async () => {
    const user = userEvent.setup()
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    fireEvent.click(pencil())
    fireEvent.keyDown(field(), { key: 'Escape' }) // the field closes: the quiet moment starts
    expect(screen.queryByRole('textbox', { name: 'What Acira will do' })).toBeNull()
    notNow().focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls('stop')).toHaveLength(1)) // Not now ran
  })

  it('Enter and Space on the pencil and Options are not swallowed in that moment; on Run they are', () => {
    render(<PermissionCard card={mk()} chatId="c1" task={OLD} interactive />)
    openChange()
    fireEvent.click(pencil())
    fireEvent.keyDown(field(), { key: 'Escape' })
    const run = document.querySelector('[data-pc-run]') as HTMLElement
    expect(run).not.toBeNull()
    expect(fireEvent.keyDown(pencil(), { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(notNow(), { key: ' ' })).toBe(true)
    expect(fireEvent.keyDown(run, { key: 'Enter' })).toBe(false) // Run is held back
  })
})
