// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Build 36 (d): a second worker is refused in a chat where a task is still working (the core's `acp_busy`). The person reads a calm card in plain words, never "Something went wrong ... pick
// another model"; the message that was not sent leaves the thread and its words go back into the box; a row sent from the tray stays in the tray and says why.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appStore, patchPrefs } from '../state/app'
import { describeError, ErrorCard, isChatBusy } from './ChatError'
import { QueueTray } from './QueueTray'

// both sentences the core sends with the code (compose.ts: Acira's own task works here / a coding agent works here), and the hosted agent's own (acp/host.ts, passed on with its code)
const SENTENCES = [
  'acp_busy: A task is still working in this chat. Wait for it to finish, or press Stop.',
  'acp_busy: The coding agent is still working in this chat. Wait for it to finish, or press Stop.',
  'acp_busy: Claude Code is still working in this chat. Wait for it, or press Stop.',
]
const electron = (m: string): string => `Error invoking remote method 'acira-agent:invoke': Error: ${m}`
afterEach(() => { appStore.set(s => ({ ...s, toast: undefined })) })

describe('build 36 (d): "this chat is still working"', () => {
  for (const sentence of SENTENCES) for (const message of [sentence, electron(sentence)]) {
    it(`a calm card for: ${message.slice(0, 64)}…`, () => {
      expect(isChatBusy(message)).toBe(true)
      const v = describeError(message, 'Claude')
      expect(v).toMatchObject({ kind: 'chat_busy', title: 'This chat is still working', text: 'Wait until it’s done, or press Stop.', canRetry: false, modelProblem: false, actions: [] })
      expect(v.generic).toBeUndefined()
      const { unmount } = render(<ErrorCard view={v} onRetry={() => undefined} />)
      expect(screen.getByText('This chat is still working')).toBeInTheDocument()
      expect(screen.queryByText(/Something went wrong/i)).toBeNull()
      expect(screen.queryByRole('button', { name: /try again/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /model/i })).toBeNull()
      unmount()
    })
  }
  it('other coded failures are not read as busy', () => {
    expect(isChatBusy('acp_unsupported: Files cannot be sent to a coding agent yet.')).toBe(false)
    expect(isChatBusy('too_many_runs: 3 tasks are running')).toBe(false)
    expect(describeError('send_failed: The task could not start.').kind).not.toBe('chat_busy')
  })
  it('Send now on a waiting row that is refused: the row stays in the tray and a line says why', async () => {
    patchPrefs('c-busy', { queued: [{ id: 'q1', text: 'and this too' } as never] })
    const submit = vi.fn(async () => { throw new Error(electron(SENTENCES[0]!)) })
    render(<QueueTray chatId="c-busy" submit={submit} />)
    fireEvent.click(screen.getByRole('button', { name: /send now/i }))
    await waitFor(() => expect(appStore.get().toast?.text).toBe('This chat is still working'))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(screen.getByText('and this too')).toBeInTheDocument()
  })
  it('a refusal for another reason says nothing new (as before)', async () => {
    patchPrefs('c-other', { queued: [{ id: 'q2', text: 'later' } as never] })
    const submit = vi.fn(async () => { throw new Error('send_failed: The task could not start.') })
    render(<QueueTray chatId="c-other" submit={submit} />)
    fireEvent.click(screen.getByRole('button', { name: /send now/i }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    expect(appStore.get().toast).toBeUndefined()
  })
  it('the message that was not sent leaves the thread, its words go back into the box, and the card stays (the hook)', () => {
    const src = readFileSync(path.resolve(__dirname, 'useAgentChat.ts'), 'utf8').replace(/\r/g, '')
    const at = src.indexOf('const refused = !!e && isChatBusy(e.message)')
    expect(at).toBeGreaterThan(0)
    const body = src.slice(at, src.indexOf('}, [chat.error, chatId])', at))
    expect(body).toContain('if (!mine) { if (stopped) chat.clearError(); return }') // build 37: only a send of its own takes its bubble back (Try again resends a stored message: it stays, refused or stopped)
    expect(body).toContain("const i = prev.map(m => m.role).lastIndexOf('user')")
    expect(body).toContain('return prev.filter((_, k) => k !== i)') // no bubble nobody will answer
    expect(src).toContain('ownSend.current = !edited') // set by the send itself, never by an edit
    expect(src).toContain('retry: () => { ownSend.current = false; return chat.regenerate() }')
    expect(body).toContain('if (stopped) chat.clearError()') // only a Stop clears the error: the refusal keeps its card
    expect(body).toContain("if (words && !prefsOf(appStore.get(), chatId).draft.trim()) patchPrefs(chatId, { draft: words })") // the words are back in the box, unless something else was typed
  })
  it('the two sentences exist in every language of the catalog, each in its own words', () => {
    const dir = path.resolve(__dirname, '../../../../src/i18n')
    const seen = new Set<string>()
    for (const lang of ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'tr', 'ja', 'ko', 'zh-CN', 'hi', 'ar']) {
      const cat = JSON.parse(readFileSync(path.join(dir, `${lang}.json`), 'utf8')) as Record<string, string>
      const title = cat['pn.chat.ChatError.chatBusyTitle'], text = cat['pn.chat.ChatError.chatBusyText']
      expect(title, lang).toBeTruthy(); expect(text, lang).toBeTruthy()
      expect(seen.has(title!), `${lang} is not a copy of another language`).toBe(false)
      seen.add(title!)
      expect(`${title}${text}`).not.toMatch(/\{|\}/)
    }
  })
})
