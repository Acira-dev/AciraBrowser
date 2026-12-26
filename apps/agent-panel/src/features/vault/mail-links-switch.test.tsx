// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Vault "Open sign-in links from my mail": OFF until the saved value says otherwise, saves through settings.set, rolls back when the save fails.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { MAIL_LINKS_KEY, MailLinksSwitch } from './MailLinksSwitch'

function install(state: Record<string, unknown>, fail = false) {
  const calls: Array<{ name: string; payload: any }> = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'settings.get') return payload?.key ? (state[payload.key] ?? null) : { ...state }
    if (name === 'settings.set') {
      if (fail) throw new Error('nope')
      state[payload.key] = payload.value
      return { ok: true }
    }
    return null
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
  return calls
}
afterEach(() => setIpcForTests(undefined))

describe('Settings > Vault: open sign-in links from my mail', () => {
  it('is OFF by default and says what it does and what stays with the person', async () => {
    install({})
    render(<MailLinksSwitch />)
    const box = (await screen.findByLabelText('Open sign-in links from my mail')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    expect(box.checked).toBe(false)
    expect(screen.getByText(/The AI never sees the link or your mail/)).toBeTruthy()
    expect(screen.getByText(/The link must go to the same site that asked/)).toBeTruthy()
  })
  it('turning it on saves mailLinks:true; a saved true is shown as on', async () => {
    const calls = install({})
    render(<MailLinksSwitch />)
    const box = (await screen.findByLabelText('Open sign-in links from my mail')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    fireEvent.click(box)
    await waitFor(() => expect(calls.some((c) => c.name === 'settings.set' && c.payload.key === MAIL_LINKS_KEY && c.payload.value === true)).toBe(true))
    expect(box.checked).toBe(true)
    install({ mailLinks: true })
    render(<MailLinksSwitch />)
    const again = (await screen.findAllByLabelText('Open sign-in links from my mail')).at(-1) as HTMLInputElement
    await waitFor(() => expect(again.checked).toBe(true))
  })
  it('rolls back when the save fails and says so', async () => {
    install({}, true)
    render(<MailLinksSwitch />)
    const box = (await screen.findByLabelText('Open sign-in links from my mail')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    fireEvent.click(box)
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(box.checked).toBe(false)
  })
})
