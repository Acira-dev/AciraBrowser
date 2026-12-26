// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Vault card limits: all off until set, amounts saved as whole minor units, bad amounts refused, one shop per task, a failed save rolls back.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { amountText, CardGuardSettings, minorOf } from './CardGuardSettings'

function install(state: Record<string, unknown>, fail = false) {
  const calls: Array<{ name: string; payload: any }> = []
  const invoke = vi.fn(async (name: string, payload?: any) => {
    calls.push({ name, payload })
    if (name === 'settings.get') return state[payload.key] ?? null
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

describe('amounts', () => {
  it('whole minor units, empty = no limit, junk = refused', () => {
    expect([minorOf('120', 'USD'), minorOf('120.5', 'USD'), minorOf('1,200.25', 'EUR'), minorOf('', 'USD'), minorOf('5000', 'JPY')]).toEqual([12000, 12050, 120025, 0, 5000])
    expect([minorOf('abc', 'USD'), minorOf('-5', 'USD'), minorOf('1.234', 'USD'), minorOf('99999999999', 'USD')]).toEqual([undefined, undefined, undefined, undefined])
    expect([amountText(12000, 'USD'), amountText(12050, 'USD'), amountText(0, 'USD'), amountText(5000, 'JPY')]).toEqual(['120', '120.50', '', '5000'])
  })
})

describe('Settings > Vault: card limits', () => {
  it('everything is off by default and says that paying always asks', async () => {
    install({})
    render(<CardGuardSettings />)
    const purchase = (await screen.findByLabelText('Most for one purchase')) as HTMLInputElement
    await waitFor(() => expect(purchase).toBeEnabled())
    expect(purchase.value).toBe('')
    expect((screen.getByLabelText('Most for one day') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Fill my card for only one shop in a task') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText(/Paying always asks you/)).toBeTruthy()
  })
  it('saves a limit as minor units when the box is left; a bad amount is refused and put back', async () => {
    const calls = install({ cardLimitPurchase: 5000, cardLimitCurrency: 'EUR' })
    render(<CardGuardSettings />)
    const purchase = (await screen.findByLabelText('Most for one purchase')) as HTMLInputElement
    await waitFor(() => expect(purchase.value).toBe('50'))
    fireEvent.change(purchase, { target: { value: '75.5' } })
    fireEvent.blur(purchase)
    await waitFor(() => expect(calls.some((c) => c.name === 'settings.set' && c.payload.key === 'cardLimitPurchase' && c.payload.value === 7550)).toBe(true))
    fireEvent.change(purchase, { target: { value: 'lots' } })
    fireEvent.blur(purchase)
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(purchase.value).toBe('75.50')
  })
  it('one shop per task saves', async () => {
    const calls = install({})
    render(<CardGuardSettings />)
    const box = (await screen.findByLabelText('Fill my card for only one shop in a task')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    fireEvent.click(box)
    await waitFor(() => expect(calls.some((c) => c.name === 'settings.set' && c.payload.key === 'cardOneMerchant' && c.payload.value === true)).toBe(true))
  })
  it('a failed save rolls back and says so', async () => {
    install({}, true)
    render(<CardGuardSettings />)
    const box = (await screen.findByLabelText('Fill my card for only one shop in a task')) as HTMLInputElement
    await waitFor(() => expect(box).toBeEnabled())
    fireEvent.click(box)
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(box.checked).toBe(false)
  })
})
