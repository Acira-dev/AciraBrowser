// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Vault "Fill sign-in codes from my mail": OFF until the saved value says otherwise, saves through settings.set, rolls back when the save fails.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { MAIL_CODES_KEY, MailCodesSwitch } from './MailCodesSwitch'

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

describe('Settings > Vault: fill sign-in codes from my mail', () => {
  it('is OFF by default and says what it does and what stays with the person', async () => {
    install({})
    render(<MailCodesSwitch />)
    const box = (await screen.findByLabelText('Fill sign-in codes from my mail')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    expect(box.checked).toBe(false)
    expect(screen.getByText(/The AI never sees the code or your mail/)).toBeTruthy()
    expect(screen.getByText(/money, health, government or account security always stay with you/)).toBeTruthy()
  })
  it('turning it on saves mailCodes:true; a saved true is shown as on', async () => {
    const calls = install({})
    render(<MailCodesSwitch />)
    const box = (await screen.findByLabelText('Fill sign-in codes from my mail')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    fireEvent.click(box)
    await waitFor(() => expect(calls.some((c) => c.name === 'settings.set' && c.payload.key === MAIL_CODES_KEY && c.payload.value === true)).toBe(true))
    expect(box.checked).toBe(true)
    install({ mailCodes: true })
    render(<MailCodesSwitch />)
    const again = (await screen.findAllByLabelText('Fill sign-in codes from my mail')).at(-1) as HTMLInputElement
    await waitFor(() => expect(again.checked).toBe(true))
  })
  it('rolls back when the save fails and says so', async () => {
    install({}, true)
    render(<MailCodesSwitch />)
    const box = (await screen.findByLabelText('Fill sign-in codes from my mail')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    fireEvent.click(box)
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(box.checked).toBe(false)
  })
})
