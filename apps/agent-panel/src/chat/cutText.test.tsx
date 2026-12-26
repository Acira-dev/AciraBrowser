// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13g (REAL57, the team): after Stop or an error the words stand as the person last read them, but a half-written mark at their very end showed as raw marks ("5. [Roast House item 5](ht"). The words stand cut off: the end reads
// as the streaming view showed it (a half link is its label, a half row is not shown), live and opened again. Display only: the saved text and what the model gets are the cut text exactly.
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'
import { forgetPlacesForTests, Messages } from './Messages'
import { Markdown, unfinished } from './markdown'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const noop = () => undefined

const ITEMS = Array.from({ length: 4 }, (_, i) => `${i + 1}. [Fernhill Coffee item ${i + 1}](https://coffee-shop.test/p/${i + 1}) is the one to look at for a daily cup`).join('\n')
const CUT = `Here is what each shop sells it for:\n\n${ITEMS}\n5. [Roast House item 5](ht`
const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Compare the shops' }] } as UIMessage
const answer = (text: string, done = false): UIMessage => ({ id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text, state: done ? 'done' : 'streaming' }], metadata: { runId: 'r1' } }) as unknown as UIMessage

beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', tabs: [] }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('unfinished: what a half-written end reads as', () => {
  it('a half link is its label, a half bold and a half code lose their lone mark, an empty list number is not shown', () => {
    expect(unfinished('1. a\n5. [Roast House item 5](ht')).toBe('1. a\n5. Roast House item 5')
    expect(unfinished('a line\n**Total')).toBe('a line\nTotal')
    expect(unfinished('a line\nrun `npm')).toBe('a line\nrun npm')
    expect(unfinished('1. a\n2.')).toBe('1. a\n')
    expect(unfinished('1. a\n2. ')).toBe('1. a\n')
  })
  it('a table row whose closing pipe or cells have not arrived is not shown; a whole row stays', () => {
    const head = '| Shop | Price | Delivery |\n|---|---|---|\n| Fernhill | $12.99 | Free |\n'
    expect(unfinished(`${head}| Roast House | $13`)).toBe(head)
    expect(unfinished(`${head}| Roast House | $13.75 |`)).toBe(head) // two of three cells
    expect(unfinished(`${head}| Roast House | $13.75 | $2.00 |`)).toBe(`${head}| Roast House | $13.75 | $2.00 |`)
    expect(unfinished('Prices:\n\n| Shop | Price')).toBe('Prices:\n\n') // a header whose separator has not come
    expect(unfinished('| Shop | Price |\n|---|--')).toBe('| Shop | Price |\n')
  })
  it('words that are complete stay exactly as they are', () => {
    const whole = 'A list:\n1. [A](https://a.test/x) fine\n2. **bold** and `code`\n\n| A | B |\n|---|---|\n| 1 | 2 |'
    expect(unfinished(whole)).toBe(whole)
  })
})

describe('Markdown with cut words (display only)', () => {
  it('shows the half link as its words, not as raw marks, and nothing fades', () => {
    const { container } = render(<Markdown text={CUT} cut onOpenLink={noop} />)
    expect(container.textContent).toContain('Roast House item 5')
    expect(container.textContent).not.toContain('](ht')
    expect(container.textContent).not.toContain('[Roast')
    expect(container.querySelectorAll('.ap-link')).toHaveLength(4) // the four whole links are links, the half one is not
  })
  it('without cut the text is shown as it always was (a finished answer never goes through the rule)', () => {
    const { container } = render(<Markdown text={CUT} onOpenLink={noop} />)
    expect(container.textContent).toContain('[Roast House item 5](ht')
  })
})

describe('a turn that stopped in the middle of a link', () => {
  const cutBubble = (c: HTMLElement) => c.querySelector('.ap-bubble--agent[data-interim]')
  it('opened again: the words stand muted without the raw end; the saved message is the cut text exactly', () => {
    ingestEvents([state(1, 'running'), state(2, 'stopped')])
    const msg = answer(CUT)
    const { container } = render(<Messages chatId="c1" messages={[user, msg]} streaming={false} pending={false} onRunAgain={noop} />)
    const el = cutBubble(container)
    expect(el).not.toBeNull()
    expect(el!.textContent).toContain('Roast House item 5')
    expect(el!.textContent).not.toContain('](ht')
    expect((msg.parts[1] as { text: string }).text).toBe(CUT) // display only
  })
  it('live: the same, from the moment it stops', () => {
    ingestEvents([state(1, 'running')])
    const live = render(<Messages chatId="c1" messages={[user, answer(CUT)]} streaming pending={false} onRunAgain={noop} />)
    ingestEvents([state(2, 'stopped')])
    live.rerender(<Messages chatId="c1" messages={[user, answer(CUT)]} streaming={false} pending={false} onRunAgain={noop} />)
    const el = cutBubble(live.container)
    expect(el).not.toBeNull()
    expect(el!.textContent).toContain('Roast House item 5')
    expect(el!.textContent).not.toContain('](ht')
  })
  it('an error ends the same way', () => {
    ingestEvents([state(1, 'running'), state(2, 'error')])
    const { container } = render(<Messages chatId="c1" messages={[user, answer(CUT)]} streaming={false} pending={false} onRunAgain={noop} />)
    expect(cutBubble(container)?.textContent).not.toContain('](ht')
  })
  it('a held answer that ended whole keeps its links (nothing is cut that was not cut)', () => {
    ingestEvents([state(1, 'running'), state(2, 'stopped')])
    const whole = `Here is what each shop sells it for:\n\n${ITEMS}\n5. [Roast House item 5](https://roast-house.test/p/5) is the other one to look at`
    const { container } = render(<Messages chatId="c1" messages={[user, answer(whole, true), { id: 'a2', role: 'assistant', parts: [{ type: 'text', text: 'Opening the next shop now.', state: 'streaming' }], metadata: { runId: 'r1' } } as unknown as UIMessage]} streaming={false} pending={false} onRunAgain={noop} />)
    expect(cutBubble(container)?.querySelectorAll('.ap-link')).toHaveLength(5)
  })
})
