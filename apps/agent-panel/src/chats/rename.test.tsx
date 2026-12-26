// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// chats.rename in the history list. (The rule check in the Add rule form is RuleEffect: features/rules/ruleEffect.test.tsx.)
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton } from './ChatsPopover'

beforeEach(() => resetRunsForTests())
afterEach(() => setIpcForTests(undefined))

const openMore = async (title: string) => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name: `More for ${title}` })) }) }

describe('rename a chat', () => {
  const setup = () => {
    const invoke = vi.fn(async (name: string) => (name === 'chats.list' ? [{ id: 'old', title: 'Compare prices', updatedAt: 5 }] : { ok: true }))
    setIpcForTests({ invoke: invoke as never })
    appStore.set(s => ({ ...s, chats: [{ id: 'old', title: 'Compare prices', updatedAt: 5, state: 'idle' }], chatId: 'current' }))
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    return invoke
  }

  it('the pencil makes the title an input; Enter saves the cleaned title and reloads the list', async () => {
    const invoke = setup()
    await openMore('Compare prices')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Rename chat Compare prices' })) })
    const box = screen.getByRole('textbox', { name: 'Rename chat Compare prices' })
    fireEvent.change(box, { target: { value: '  Headphones   for the gym  ' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(invoke).toHaveBeenCalledWith('chats.rename', { chatId: 'old', title: 'Headphones for the gym' })
    expect(invoke).toHaveBeenCalledWith('chats.list')
    expect(screen.queryByRole('textbox', { name: /Rename chat/ })).toBeNull()
  })

  it('Escape cancels and an empty title saves nothing', async () => {
    const invoke = setup()
    await openMore('Compare prices')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Rename chat Compare prices' })) })
    fireEvent.keyDown(screen.getByRole('textbox', { name: /Rename chat/ }), { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: /Rename chat/ })).toBeNull()
    if (!screen.queryByRole('button', { name: 'More for Compare prices' })) fireEvent.click(screen.getByRole('button', { name: /Your chats/ })) // Escape also closes the list
    await openMore('Compare prices')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Rename chat Compare prices' })) })
    fireEvent.change(screen.getByRole('textbox', { name: /Rename chat/ }), { target: { value: '   ' } })
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: /Rename chat/ }), { key: 'Enter' }) })
    expect(invoke.mock.calls.some(c => c[0] === 'chats.rename')).toBe(false)
  })
})
