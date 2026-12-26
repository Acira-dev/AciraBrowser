// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// PENCIL2 (the real-AI tester, live62 / REAL52): pencil, new words, Enter about 1.2 s after the card came: the words were lost and the OLD task ran. A revision of the open plan card (the model's own check of the sites arrives
// a moment after the engine's first card) is a NEW card with a new id: the old one is 'superseded' and draws nothing, and an edit that lived in its component went with it, field, words and focus. Here the thread draws the cards
// the way RunBlock does (one component per card id, the old one stays mounted and draws nothing). Each of these fails on the code before PENCIL2 (29c3256fe).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionCard as Card } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { registerEditedSender } from '../chat/useAgentChat'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { PermissionCard } from './PermissionCard'
import { FIELD_KEYS_QUIET_MS } from './titleEdit'

const mk = (over: Partial<Card> = {}): Card => ({ cardId: 'k1_1', runId: 'r1', revision: 1, sites: ['https://example.com'], profiles: [], hiddenDefaults: 4, state: 'draft', raisedBy: 'engine', rows: [], ...over } as unknown as Card)
const OLD = 'Order my usual coffee from the shop'
const A = (): Card => mk()
const Asuperseded = (): Card => mk({ state: 'superseded' })
const B = (): Card => mk({ cardId: 'k1_2', revision: 2, sites: ['https://example.com', 'https://shop.example'], proposedSites: ['https://shop.example'] } as never)
/** The thread as RunBlock draws it: one component per card id; an older revision stays mounted and draws nothing. */
const Thread = ({ cards }: { cards: Card[] }) => <>{cards.map(c => <div key={c.cardId}><PermissionCard card={c} chatId="c1" task={OLD} interactive /></div>)}</>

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
const fields = () => screen.queryAllByRole('textbox') as HTMLTextAreaElement[]
const field = () => { const f = fields(); expect(f).toHaveLength(1); return f[0]! }
const runBtn = () => document.querySelector('.au-plan [data-pc-run]') as HTMLButtonElement
const WORDS = 'Order my usual coffee from the shop and say ZEBRA7'

describe('PENCIL2: the words, the cursor and the focus survive a successor card of the same run', () => {
  it('a successor card while typing: the field is on the new card with the same words, the same cursor and the focus', () => {
    const { rerender } = render(<Thread cards={[A()]} />)
    fireEvent.click(pencil())
    const f = field()
    fireEvent.change(f, { target: { value: WORDS } })
    f.setSelectionRange(6, 11)
    fireEvent.select(f)
    rerender(<Thread cards={[Asuperseded(), B()]} />) // the model's own offer: a new card id, the old card is superseded
    const g = field()
    expect(g).not.toBe(f) // a new card, a new field...
    expect(g.value).toBe(WORDS) // ...with the person's words
    expect(document.activeElement).toBe(g) // ...and the focus
    expect([g.selectionStart, g.selectionEnd]).toEqual([6, 11]) // ...and the cursor where it was
    expect(document.querySelector('.au-plan[data-card-id="k1_2"]')).not.toBeNull()
    expect(calls('card.apply')).toHaveLength(0)
  })

  it('typing goes on in the new card and Enter there sends the words for the RUN (not the card id): the old run is stopped, the new task is sent, nothing is applied', async () => {
    const { rerender } = render(<Thread cards={[A()]} />)
    fireEvent.click(pencil())
    fireEvent.change(field(), { target: { value: 'Order my usual coffee' } })
    rerender(<Thread cards={[Asuperseded(), B()]} />)
    fireEvent.change(field(), { target: { value: WORDS } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(sent).toHaveBeenCalledWith(WORDS, 'r1', expect.any(Function)))
    expect(calls('stop')).toHaveLength(1)
    expect(calls('card.apply')).toHaveLength(0)
  })

  it('a field that lost focus because its card was REPLACED was not clicked away from: that blur is not a save', async () => {
    const a = A()
    ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1000, type: 'card', card: a } as never, { runId: 'r1', chatId: 'c1', seq: 2, at: 1001, type: 'card', card: B() } as never]) // the run now knows card A is superseded
    const { rerender } = render(<Thread cards={[a]} />)
    fireEvent.click(pencil())
    fireEvent.change(field(), { target: { value: WORDS } })
    fireEvent.blur(field()) // Chrome blurs a focused field the moment its card is removed
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(calls('stop')).toHaveLength(0)
    expect(sent).not.toHaveBeenCalled()
    rerender(<Thread cards={[Asuperseded(), B()]} />)
    expect(field().value).toBe(WORDS) // the words are still there, on the new card
  })
})

describe('PENCIL2: a revision at the moment of the save counts for the run', () => {
  it('the save is on its way (the stop is not answered yet) when the revision arrives: the new card is not a card to run', async () => {
    let release!: () => void
    stopGate = new Promise<void>(r => { release = r })
    const { rerender } = render(<Thread cards={[A()]} />)
    fireEvent.click(pencil())
    fireEvent.change(field(), { target: { value: WORDS } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    rerender(<Thread cards={[Asuperseded(), B()]} />) // the model's offer lands while the stop is in flight
    const real = document.querySelector('.au-plan[data-card-id="k1_2"]') as HTMLElement
    expect(real.hasAttribute('data-leaving')).toBe(true) // it is the replaced proposal: gone, as the one it replaced
    expect(real.querySelector('.ap-pc__foot')).toBeNull() // no Run (and no Not now) to press on it
    expect(calls('card.apply')).toHaveLength(0)
    release()
    await waitFor(() => expect(sent).toHaveBeenCalledWith(WORDS, 'r1', expect.any(Function)))
    expect(calls('card.apply')).toHaveLength(0)
  })

  it('the old run did not end: the field comes back on the card that is shown, with the words, and says nothing was sent; Run starts nothing', async () => {
    vi.useFakeTimers()
    try {
      ingestEvents([{ runId: 'r1', chatId: 'c1', seq: 1, at: 1000, type: 'run.state', state: 'awaiting_rules' } as never]) // the run stays waiting whatever is asked of it
      const { rerender } = render(<Thread cards={[A()]} />)
      fireEvent.click(pencil())
      fireEvent.change(field(), { target: { value: WORDS } })
      fireEvent.keyDown(field(), { key: 'Enter' })
      rerender(<Thread cards={[Asuperseded(), B()]} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(6500) })
      expect(sent).not.toHaveBeenCalled()
      expect(field().value).toBe(WORDS) // the card stays and shows the words
      expect(document.querySelector('.au-plan[data-card-id="k1_2"]')).not.toBeNull()
      expect(screen.getByRole('alert').textContent).toMatch(/could not start/i)
      expect(calls('card.apply')).toHaveLength(0)
    } finally { vi.useRealTimers() }
  })
})

describe('PENCIL2: a key press that started in the field never activates a button elsewhere, and Enter never reaches Run near the field', () => {
  it('a Space pressed in the field, the field replaced by a successor card, the key released over its Run button: nothing runs', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Thread cards={[A()]} />)
    fireEvent.click(pencil())
    await user.keyboard('[Space>]') // key down in the field (the words get a space)
    rerender(<Thread cards={[Asuperseded(), B()]} />)
    runBtn().focus() // whatever took the focus when the field went away
    await user.keyboard('[/Space]') // the key comes up over Run: the press belongs to the field
    expect(calls('card.apply')).toHaveLength(0)
    expect(calls('stop')).toHaveLength(0)
  })

  it('a key held in the field: its repeats and its key-up are swallowed over any other element', () => {
    render(<Thread cards={[A()]} />)
    fireEvent.click(pencil())
    fireEvent.keyDown(field(), { key: ' ', code: 'Space' }) // pressed in the field
    fireEvent.keyDown(field(), { key: 'Escape', code: 'Escape' }) // the field goes (the key is still down)
    const run = runBtn()
    expect(fireEvent.keyDown(run, { key: ' ', code: 'Space', repeat: true })).toBe(false) // a repeat of the press that began in the field
    expect(fireEvent.keyUp(run, { key: ' ', code: 'Space' })).toBe(false) // its key-up
  })

  it('Enter on Run within a moment of the field closing does nothing; a moment later it runs the card', async () => {
    const user = userEvent.setup()
    render(<Thread cards={[A()]} />)
    fireEvent.click(pencil())
    fireEvent.keyDown(field(), { key: 'Escape', code: 'Escape' }) // the field closes without a save
    fireEvent.keyUp(document.body, { key: 'Escape', code: 'Escape' })
    runBtn().focus()
    await user.keyboard('{Enter}')
    expect(calls('card.apply')).toHaveLength(0)
    await act(async () => { await new Promise(r => setTimeout(r, FIELD_KEYS_QUIET_MS + 100)) })
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls('card.apply')).toHaveLength(1))
  })

  it('a mouse click on Run is never held back by the key guard', async () => {
    render(<Thread cards={[A()]} />)
    fireEvent.click(pencil())
    fireEvent.keyDown(field(), { key: 'Escape', code: 'Escape' })
    await act(async () => { fireEvent.click(runBtn()) })
    expect(calls('card.apply')).toHaveLength(1)
  })
})
