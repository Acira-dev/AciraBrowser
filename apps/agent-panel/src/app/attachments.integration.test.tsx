// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Files, drag and drop and "use selected text" against the scripted backend.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { setIpcForTests } from '../ipc/client'
import { appStore, defaultPrefs, newChatId, prefsOf } from '../state/app'
import { resetRunsForTests } from '../state/runs'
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
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', prefs: { [id]: defaultPrefs() }, pageContext: undefined }))
  const utils = render(<App />)
  await screen.findByText(/What should I take care of\?/)
  return { ...utils, id }
}

async function send(text: string) {
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}

const called = (name: string) => bridge.calls.filter(c => c.channel === `acira-agent:${name}`)
const csv = (body = 'name,price\nA,1\n') => new File([body], 'prices.csv', { type: 'text/csv' })

describe('file attachments in the panel', () => {
  it('the paperclip attaches a file; it travels with the message, shows in the bubble and clears from the composer', async () => {
    await freshApp()
    const file = csv()
    fireEvent.change(screen.getByTestId('file-input'), { target: { files: [file] } })
    const list = await screen.findByRole('list', { name: 'Attached files' })
    expect(within(list).getByText('prices.csv')).toBeInTheDocument()
    await send('Summarize this file')
    expect(called('send')[0]!.payload).toMatchObject({
      text: 'Summarize this file',
      files: [{ name: 'prices.csv', mediaType: 'text/csv', size: file.size, data: btoa('name,price\nA,1\n') }],
    })
    await waitFor(() => expect(document.querySelector('.ap-bubble--user .ap-filechip')).toHaveTextContent('prices.csv'))
    expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull()
    await bridge.invoke('acira-agent:stopAll')
  })

  it('a Markdown, a JSON and a TSV file attach by the paperclip and travel as text with their own types', async () => {
    await freshApp()
    const md = new File(['# Notes\n\nBuy milk\n'], 'notes.md', { type: '' }), json = new File(['{"a":1}'], 'data.json', { type: 'application/json' }), tsv = new File(['a\tb\n1\t2\n'], 'grid.tsv', { type: '' })
    fireEvent.change(screen.getByTestId('file-input'), { target: { files: [md, json, tsv] } })
    const list = await screen.findByRole('list', { name: 'Attached files' })
    for (const n of ['notes.md', 'data.json', 'grid.tsv']) expect(within(list).getByText(n)).toBeInTheDocument()
    await send('Read these')
    expect(called('send')[0]!.payload).toMatchObject({
      files: [
        { name: 'notes.md', mediaType: 'text/markdown', data: btoa('# Notes\n\nBuy milk\n') },
        { name: 'data.json', mediaType: 'application/json', data: btoa('{"a":1}') },
        { name: 'grid.tsv', mediaType: 'text/tab-separated-values', data: btoa('a\tb\n1\t2\n') },
      ],
    })
    await bridge.invoke('acira-agent:stopAll')
  })

  it('dropping a .md file on the panel attaches it', async () => {
    await freshApp()
    const dataTransfer = { types: ['Files'], files: [new File(['# Hi'], 'readme.md', { type: '' })] }
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer })
    await act(async () => { document.body.dispatchEvent(drop) })
    const list = await screen.findByRole('list', { name: 'Attached files' })
    expect(within(list).getByText('readme.md')).toBeInTheDocument()
    await bridge.invoke('acira-agent:stopAll')
  })

  it('a message without files has no files key; removing a chip drops the file', async () => {
    await freshApp()
    fireEvent.change(screen.getByTestId('file-input'), { target: { files: [csv()] } })
    const list = await screen.findByRole('list', { name: 'Attached files' })
    fireEvent.click(within(list).getByRole('button', { name: 'Remove prices.csv' }))
    expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull()
    await send('Compare prices for running shoes')
    expect(called('send')[0]!.payload).not.toHaveProperty('files')
    await bridge.invoke('acira-agent:stopAll')
  })

  it('a refused file says why in one line under the composer (ATT-3) and attaches nothing', async () => {
    await freshApp()
    fireEvent.change(screen.getByTestId('file-input'), { target: { files: [new File(['MZ'], 'setup.exe')] } })
    await waitFor(() => expect(document.querySelector('.ap-composer__note')?.textContent).toBe('“setup.exe” is not a type Acira can read. Attach PDFs, Word, Excel, PowerPoint, images, CSV, JSON, text or Markdown files.'))
    expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull()
  })

  it('dropping a file anywhere on the panel attaches it and the drop is claimed (the panel never navigates to the file)', async () => {
    await freshApp()
    const dataTransfer = { types: ['Files'], files: [csv()] }
    const over = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(over, 'dataTransfer', { value: dataTransfer })
    act(() => { document.body.dispatchEvent(over) })
    expect(over.defaultPrevented).toBe(true)
    fireEvent.dragEnter(document.body, { dataTransfer })
    expect(await screen.findByText(/Drop to attach/)).toBeInTheDocument()
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer })
    await act(async () => { document.body.dispatchEvent(drop) })
    expect(drop.defaultPrevented).toBe(true)
    expect(await screen.findByRole('list', { name: 'Attached files' })).toBeInTheDocument()
    expect(screen.queryByText(/Drop to attach/)).toBeNull()
  })

  it('a drag that is not files is left alone', async () => {
    await freshApp()
    const e = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['text/plain'], files: [] } })
    act(() => { document.body.dispatchEvent(e) })
    expect(e.defaultPrevented).toBe(false)
  })

  it('without a model a drop is claimed but nothing is attached', async () => {
    const { id } = await freshApp()
    appStore.set(s => ({ ...s, providers: [] }))
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [csv()] } })
    await act(async () => { document.body.dispatchEvent(drop) })
    expect(drop.defaultPrevented).toBe(true)
    expect(prefsOf(appStore.get(), id).files).toHaveLength(0)
  })
})

describe('use selected text', () => {
  const ctx = (selection?: string) => ({ type: 'context', value: { url: 'https://news.example/story', title: 'Story', tabId: 't1', ...(selection ? { selection } : {}) } })

  it('offers a chip while text is selected; using it sends the text with the next message only', async () => {
    await freshApp()
    expect(screen.queryByTestId('selection-offer')).toBeNull()
    act(() => bridge.emitShell(ctx('The quick brown fox')))
    expect((await screen.findByTestId('selection-offer')).querySelector('button')).toHaveAttribute('title', 'The quick brown fox')
    fireEvent.click(screen.getByRole('button', { name: 'Use selected text' }))
    expect(screen.getByTestId('selection-chip')).toHaveTextContent('Selected text: “The quick brown fox”')
    // It is a snapshot: a new selection on the page does not change what is attached.
    act(() => bridge.emitShell(ctx('Something else')))
    expect(screen.getByTestId('selection-chip')).toHaveTextContent('The quick brown fox')
    await send('Explain this')
    expect(called('send')[0]!.payload).toMatchObject({ text: 'Explain this', selection: { text: 'The quick brown fox', tabId: 't1', url: 'https://news.example/story' } })
    await waitFor(() => expect(document.querySelector('.ap-bubble--user')).toHaveTextContent('The quick brown fox'))
    expect(screen.queryByTestId('selection-chip')).toBeNull()
    await bridge.invoke('acira-agent:stopAll')
  })

  it('a selection that was sent is not offered again until it changes', async () => {
    await freshApp()
    act(() => bridge.emitShell(ctx('Same text')))
    fireEvent.click(await screen.findByRole('button', { name: 'Use selected text' }))
    await send('Explain this')
    await bridge.invoke('acira-agent:stopAll')
    expect(screen.queryByTestId('selection-offer')).toBeNull()
    act(() => bridge.emitShell(ctx('Different text')))
    expect(await screen.findByTestId('selection-offer')).toBeInTheDocument()
  })

  it('Not now hides the offer; clearing the selection on the page removes it', async () => {
    await freshApp()
    act(() => bridge.emitShell(ctx('Maybe later')))
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(screen.queryByTestId('selection-offer')).toBeNull()
    act(() => bridge.emitShell(ctx('Another one')))
    expect(await screen.findByTestId('selection-offer')).toBeInTheDocument()
    act(() => bridge.emitShell(ctx()))
    await waitFor(() => expect(screen.queryByTestId('selection-offer')).toBeNull())
  })

  it('removing the included chip sends nothing; no selection key without one', async () => {
    await freshApp()
    act(() => bridge.emitShell(ctx('Skip me')))
    fireEvent.click(await screen.findByRole('button', { name: 'Use selected text' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove selected text' }))
    await send('Compare prices for running shoes')
    expect((called('send')[0]!.payload as { selection?: unknown }).selection).toBeUndefined()
    await bridge.invoke('acira-agent:stopAll')
  })

  it('selected text is shown as plain text and without bidi or invisible characters', async () => {
    await freshApp()
    act(() => bridge.emitShell(ctx('<b>bold</b> ‮evil​')))
    const offer = await screen.findByTestId('selection-offer')
    fireEvent.click(within(offer).getByRole('button', { name: 'Use selected text' }))
    const chip = screen.getByTestId('selection-chip')
    expect(chip.querySelector('b')).toBeNull()
    expect(chip.textContent).toContain('<b>bold</b> evil')
    expect(chip.textContent).not.toMatch(/[‮​]/)
  })
})
