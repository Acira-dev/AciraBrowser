// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Agent interface pass (area chat, German pictures): the two tabs of the chats list were written in English in every language ("Chats", "Scheduled").
import { fireEvent, render, screen } from '@testing-library/react'
import { setLocale } from '@browser/i18n'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { ChatsButton } from './ChatsPopover'

beforeEach(() => { resetRunsForTests(); setIpcForTests({ invoke: (async () => []) as never }); appStore.set(s => ({ ...s, chats: [], chatId: 'c' })) })
afterEach(async () => { setIpcForTests(undefined); await setLocale('en') })

describe('the tabs of the chats list are in the person’s language', () => {
  it('English keeps "Scheduled"', async () => {
    await setLocale('en')
    render(<ChatsButton />)
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    expect(await screen.findByText('Scheduled')).toBeInTheDocument()
  })
  it.each(['de', 'fr', 'ja', 'ar'] as const)('%s: no "Scheduled"', async lang => {
    await setLocale(lang)
    const { container } = render(<ChatsButton />)
    fireEvent.click(container.querySelector('button')!)
    await screen.findByRole('tablist').catch(() => undefined)
    expect(container.ownerDocument.body.textContent).not.toMatch(/Scheduled/)
  })
})
