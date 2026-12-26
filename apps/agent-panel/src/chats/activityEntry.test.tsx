// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Activity opens from the Chats list too (it loads the chat's ledger first when it is not in memory).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton } from './ChatsPopover'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const events: RunEvent[] = [
  { runId: 'r7', chatId: 'old', seq: 1, at: 1, type: 'run.state', state: 'done' },
  { runId: 'r7', chatId: 'old', seq: 2, at: 2, type: 'step', step: { workerId: 'w', tool: 't', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done' } },
]

beforeEach(() => resetRunsForTests())
afterEach(() => setIpcForTests(undefined))

describe('Chats popover -> Activity', () => {
  it('each recent chat has a "Show what it did" row in its menu that loads its ledger and opens the latest run', async () => {
    const invoke = vi.fn(async (name: string) => (name === 'chats.list' ? [{ id: 'old', title: 'Compare prices', updatedAt: 5 }] : name === 'chats.get' ? { chat: { id: 'old', title: 'Compare prices' }, messages: [], events } : { ok: true }))
    setIpcForTests({ invoke: invoke as never })
    appStore.set(s => ({ ...s, chats: [{ id: 'old', title: 'Compare prices', updatedAt: 5, state: 'idle' }], chatId: 'current', activityRunId: undefined }))
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'More for Compare prices' })) })
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Show what it did for Compare prices' })) })
    expect(invoke).toHaveBeenCalledWith('chats.get', { chatId: 'old' })
    expect(appStore.get().activityRunId).toBe('r7')
    expect(screen.queryByRole('dialog', { name: 'Chats' })).toBeNull() // the popover closed
  })
})
