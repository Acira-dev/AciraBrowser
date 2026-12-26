// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Evidence file from History (Chats list), Activity and Replay: the core builds one HTML page, the shell's Save dialog writes it, the toast tells what really happened.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton } from '../chats/ChatsPopover'
import { saveEvidence } from './audit'

let invoke: ReturnType<typeof vi.fn>
const make = (impl: (name: string, payload?: any) => unknown) => {
  invoke = vi.fn(async (name: string, payload?: any) => impl(name, payload))
  setIpcForTests({ invoke: invoke as never })
}
beforeEach(() => { resetRunsForTests(); appStore.set(s => ({ ...s, toast: undefined })) })
afterEach(() => setIpcForTests(undefined))

const file = { ok: true, html: '<!doctype html><title>x</title>', fileName: 'acira-evidence-coffee-2026-11-17.html', frames: 3, mediaType: 'text/html' }

describe('saveEvidence', () => {
  it('asks the core for the html of that run, saves it through the Save dialog under the suggested name, and says how many screenshots', async () => {
    make((name) => (name === 'audit.export' ? file : { ok: true, path: 'C:\\x\\e.html' }))
    expect(await saveEvidence('r1')).toBe(true)
    expect(invoke).toHaveBeenCalledWith('audit.export', { runId: 'r1', format: 'html' })
    expect(invoke).toHaveBeenCalledWith('files.saveAs', { suggestedName: 'acira-evidence-coffee-2026-11-17.html', mediaType: 'text/html', content: file.html })
    expect(appStore.get().toast?.text).toBe('Saved the evidence file (3 screenshots).')
  })

  it('says so when the file cannot be built or saved, and stays silent when the dialog is cancelled', async () => {
    make((name) => { if (name === 'audit.export') throw new Error('not_found: That run does not exist.'); return { ok: true } })
    expect(await saveEvidence('r1')).toBe(false)
    expect(appStore.get().toast?.text).toBe("Couldn’t build the evidence file.")
    appStore.set(s => ({ ...s, toast: undefined }))
    make((name) => (name === 'audit.export' ? { ok: true } : { ok: true }))
    expect(await saveEvidence('r1')).toBe(false) // no html in the answer
    expect(appStore.get().toast?.text).toBe("Couldn’t build the evidence file.")
    appStore.set(s => ({ ...s, toast: undefined }))
    make((name) => (name === 'audit.export' ? file : { canceled: true }))
    expect(await saveEvidence('r1')).toBe(false)
    expect(appStore.get().toast).toBeUndefined()
    make((name) => { if (name === 'audit.export') return file; throw new Error('Channel not allowed') })
    expect(await saveEvidence('r1')).toBe(false)
    expect(appStore.get().toast?.text).toMatch(/^Couldn’t save acira-evidence-coffee/)
  })
})

describe('History offers it', () => {
  it('a finished chat in the Chats list has Export this chat (in its More menu) for its latest run', async () => {
    make((name) => (name === 'chats.list' ? [{ id: 'old', title: 'Order coffee', updatedAt: 5, runId: 'r9' }] : name === 'audit.export' ? file : { ok: true }))
    appStore.set(s => ({ ...s, chats: [{ id: 'old', title: 'Order coffee', updatedAt: 5, state: 'idle', runId: 'r9' } as never], chatId: 'current' }))
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'More for Order coffee' }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Export this chat Order coffee' })) })
    expect(invoke).toHaveBeenCalledWith('audit.export', { runId: 'r9', format: 'html' })
  })
})
