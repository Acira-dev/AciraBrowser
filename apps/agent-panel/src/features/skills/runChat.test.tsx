// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Skills > Run: the person is taken to the chat of THAT run (Settings is another surface than the chat, so main opens the
// chat's tab); and the ready-made rows are reachable by keyboard (the row itself opens Run; Tab reaches Run / Schedule).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { appStore } from '../../state/app'
import { SkillRunForm } from './SkillRunForm'
import { SkillsGallery } from './SkillsGallery'
import { SkillsSection } from './SkillsSection'
import type { GalleryCard } from './gallery-model'

const card: GalleryCard = {
  library: true, id: 'summarize-article', group: 'research', title: 'Summarize a long article or PDF', tagline: 'The short version.',
  prompt: 'Read {{url|the page I am on}}.', params: [{ key: 'url', label: 'Address', kind: 'url' }], posture: 'read_only', writes: false, rules: [],
}
let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  handlers = {
    'skills.list': (p) => (p?.library ? { ok: true, groups: [{ id: 'research', title: 'Research', blurb: '' }], cards: [card] } : [{ id: 'k1', name: 'Order status', description: '', prompt: 'Check', taskRules: [], posture: 'ask_first', createdAt: 1 }]),
    'skills.run': () => ({ ok: true, runId: 'run-9', chatId: 'chat-9' }),
    'shell.expand': () => ({ ok: true }),
  }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  appStore.set((s) => ({ ...s, surface: 'settings', chatId: 'chat-start', view: 'chat', prefs: {} }))
})
afterEach(() => {
  setIpcForTests(undefined)
  appStore.set((s) => ({ ...s, surface: 'side' }))
})
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])

describe('Run takes the person to the chat of that run', () => {
  it('"Run now" in a ready-made skill form (Settings) asks main to show that chat', async () => {
    render(<SkillRunForm card={card} mode="run" onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(calls('shell.expand')).toContainEqual({ showChat: 'chat-9' }))
    expect(appStore.get().chatId).toBe('chat-start') // the Settings page is not the chat: nothing is swapped under it
  })

  it('Run on one of My skills does the same', async () => {
    render(<SkillsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))
    await waitFor(() => expect(calls('shell.expand')).toContainEqual({ showChat: 'chat-9' }))
  })

  it('inside a chat (side panel) it simply shows the chat', async () => {
    appStore.set((s) => ({ ...s, surface: 'side' }))
    render(<SkillRunForm card={card} mode="run" onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(appStore.get().chatId).toBe('chat-9'))
    expect(calls('shell.expand')).toEqual([])
  })

  it('a chat main could not open says so', async () => {
    handlers['shell.expand'] = () => ({ ok: false })
    render(<SkillRunForm card={card} mode="run" onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(appStore.get().toast?.text).toBeTruthy())
  })
})

describe('the ready-made rows by keyboard', () => {
  it('the row is a button that opens Run on Enter and Space; Run and Schedule are real buttons Tab reaches', async () => {
    render(<SkillsGallery />)
    const row = await screen.findByTestId('skillcard-summarize-article')
    const main = within(row).getByRole('button', { name: /Summarize a long article or PDF/ })
    expect(main).toHaveAttribute('tabindex', '0')
    expect(main).toHaveAttribute('aria-expanded', 'false')
    fireEvent.keyDown(main, { key: 'Enter' })
    expect(await within(row).findByTestId('skill-form')).toBeInTheDocument()
    expect(main).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(main, { key: ' ' })
    expect(within(row).queryByTestId('skill-form')).toBeNull()
    expect(within(row).getByRole('button', { name: 'Run' })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: /Schedule/ })).toBeInTheDocument()
  })

  it('the row actions are revealed by hover AND focus-within, sit in their own column (nothing drawn over the words) and use no gradient', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/skills/skills.css'), 'utf8')
    const tools = css.split(/\r?\n/).find((l) => l.startsWith('.ap-skillcard__tools {')) ?? ''
    expect(tools).not.toMatch(/gradient|position: absolute/)
    expect(css).toMatch(/\.ap-skillcard:is\(:hover, :focus-within, \[data-open\]\) \.ap-skillcard__tools \{ opacity: 1; \}/)
    expect(css).toMatch(/grid-template-columns: 16px minmax\(0, 1fr\) auto/)
  })
})

// K37-1 (24 Dec 2026): a skill started from the message box of a chat where something still works is refused by main (acp_busy). The form says so in the chat's own calm words (the person's
// language, never main's English sentence), keeps what was filled in, stays open, and takes the person nowhere.
describe('a skill started in a chat that is still working (K37-1)', () => {
  it("the refusal is the chat's own sentence; the form stays open with what was filled in; once the chat is free the same press starts it", async () => {
    appStore.set((s) => ({ ...s, surface: 'side' }))
    handlers['skills.run'] = () => ({ ok: false, code: 'acp_busy', message: 'The coding agent is still working in this chat. Wait for it to finish, or press Stop.' })
    const onClose = vi.fn(), onDone = vi.fn()
    render(<SkillRunForm card={card} chatId="chat-start" mode="run" onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'https://example.com/a-long-read' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    const said = await screen.findByTestId('skill-chat-busy')
    expect(said).toHaveTextContent('This chat is still working')
    expect(said).toHaveTextContent('Wait until it’s done, or press Stop.')
    expect(said).not.toHaveTextContent(/coding agent/i)
    expect(calls('skills.run')).toEqual([{ libraryId: 'summarize-article', params: { url: 'https://example.com/a-long-read' }, edited: ['url'], chatId: 'chat-start' }])
    expect(screen.getByLabelText('Address')).toHaveValue('https://example.com/a-long-read')
    expect(onClose).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    expect(appStore.get().chatId).toBe('chat-start')
    expect(calls('shell.expand')).toEqual([])
    handlers['skills.run'] = () => ({ ok: true, runId: 'run-9', chatId: 'chat-9' })
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(calls('skills.run')).toHaveLength(2)
    expect(calls('skills.run')[1]).toMatchObject({ params: { url: 'https://example.com/a-long-read' }, chatId: 'chat-start' })
  })

  it('any other refusal is shown as before, in main’s words', async () => {
    handlers['skills.run'] = () => ({ ok: false, code: 'not_found', message: 'No such skill.' })
    render(<SkillRunForm card={card} chatId="chat-start" mode="run" onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No such skill.')
    expect(screen.queryByTestId('skill-chat-busy')).toBeNull()
  })
})
