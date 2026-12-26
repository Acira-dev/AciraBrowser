// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 2FA keys in Settings > Passwords & cards on a fake IPC: which logins have one, add by paste or QR scan, remove. The panel never receives the key.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { loginRowLabel, normalizeScan, normalizeTotpResult, withTotpState } from './model'
import { VaultSection } from './VaultSection'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const items = [
  { itemId: A, revision: 1, kind: 'login' as const, origin: 'https://login.localhost:3000', usernameMasked: 'joh...@example.test', hasTotp: true, number: 1, addedOn: '2026-03-03' },
  { itemId: B, revision: 2, kind: 'login' as const, origin: 'https://login.localhost:3000', usernameMasked: 'joh...@example.test', number: 2, addedOn: '2026-05-09' },
]
const unlocked = { enabled: true, locked: false, available: true, helloEveryTime: true, counts: { logins: 2, cards: 0 }, items }
const locked = { enabled: true, locked: true, available: true, helloEveryTime: true, counts: null, items: [] }

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'vault.meta') return payload?.unlock ? unlocked : locked
    if (name === 'rules.list') return []
    if (name === 'vault.totp' && payload.action === 'set') return { ok: true, digits: 6, period: 30, algorithm: 'SHA1' }
    if (name === 'vault.totp' && payload.action === 'remove') return { ok: true, hasTotp: false }
    if (name === 'vault.totp' && payload.action === 'scan') return { token: 't'.repeat(32), digits: 6, period: 30, algorithm: 'SHA1', issuer: 'Acme' }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => setIpcForTests(undefined))

async function open() {
  render(<VaultSection />)
  fireEvent.click(await screen.findByRole('button', { name: 'Show my saved items' }))
  await screen.findByTestId('vault-counts')
}

describe('2FA model', () => {
  it('labels look-alike logins by number and day, tolerates odd replies, updates one item', () => {
    expect(loginRowLabel(items[0]!)).toBe('joh...@example.test (account 1, added 2026-03-03)')
    expect(loginRowLabel({ itemId: 'x', revision: 1, kind: 'login', usernameMasked: 'a...' })).toBe('a...')
    expect(normalizeScan({ cancelled: true })).toBeUndefined()
    expect(normalizeScan({ token: 'tok', issuer: 'Acme', digits: 8 })).toEqual({ token: 'tok', digits: 8, period: 30, algorithm: 'SHA1', issuer: 'Acme' })
    expect(normalizeTotpResult({ digits: 'x' })).toEqual({ digits: 6, period: 30 })
    expect(withTotpState(items, B, true).map((i) => i.hasTotp)).toEqual([true, true])
  })
})

describe('2FA keys in the vault section', () => {
  it('shows which logins have a 2FA key, with the plain promise that the AI never sees it', async () => {
    await open()
    const list = screen.getByRole('list', { name: '2FA keys for login.localhost:3000' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('2FA key saved')
    expect(rows[1]).toHaveTextContent('No 2FA key')
    expect(rows[1]).toHaveTextContent('account 2')
    expect(screen.getByTestId('vault-totp-disclosure')).toHaveTextContent(/never sees the key or a code/)
  })

  it('adds a pasted key (sent to the browser only), updates the row without re-reading the vault, and clears the field', async () => {
    await open()
    const row = screen.getByTestId(`totp-${B}`)
    fireEvent.click(within(row).getByRole('button', { name: 'Add 2FA key' }))
    const box = within(row).getByLabelText('Setup key or otpauth:// link') as HTMLInputElement
    expect(box.type).toBe('password') // not shown on screen
    fireEvent.change(box, { target: { value: 'JBSW Y3DP EHPK 3PXP' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Save 2FA key' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('vault.totp', { action: 'set', itemId: B, input: 'JBSW Y3DP EHPK 3PXP' }))
    expect(await within(row).findByText('2FA key saved')).toBeInTheDocument()
    expect(within(row).getByRole('status')).toHaveTextContent('2FA key saved (6 digits, every 30 seconds).')
    expect(screen.queryByDisplayValue('JBSW Y3DP EHPK 3PXP')).toBeNull()
    expect(screen.queryByText(/JBSW Y3DP/)).toBeNull()
    expect(invoke.mock.calls.filter(([name, p]) => name === 'vault.meta' && p?.unlock).length).toBe(1) // no second Windows Hello to refresh the list
  })

  it('scans a QR image or the clipboard, shows only issuer / digits / period, and saves with the one-shot token', async () => {
    await open()
    const row = screen.getByTestId(`totp-${B}`)
    fireEvent.click(within(row).getByRole('button', { name: 'Add 2FA key' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Scan QR from clipboard' }))
    expect(await within(row).findByText(/Found a 2FA QR code for Acme \(6 digits, every 30 seconds\)/)).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('vault.totp', { action: 'scan', source: 'clipboard' })
    fireEvent.click(within(row).getByRole('button', { name: 'Use this QR code' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('vault.totp', { action: 'set', itemId: B, token: 't'.repeat(32) }))
    expect(await within(row).findByText('2FA key saved')).toBeInTheDocument()
  })

  it('shows the reason when a scan fails or Windows Hello is cancelled, and keeps the row as it was', async () => {
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'vault.meta') return payload?.unlock ? unlocked : locked
      if (name === 'rules.list') return []
      if (name === 'vault.totp' && payload.action === 'scan') throw new Error('No QR code was found in that image.')
      if (name === 'vault.totp' && payload.action === 'set') throw new Error('Canceled.')
      return { ok: true }
    })
    await open()
    const row = screen.getByTestId(`totp-${B}`)
    fireEvent.click(within(row).getByRole('button', { name: 'Add 2FA key' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Scan QR image...' }))
    expect(await within(row).findByRole('alert')).toHaveTextContent('No QR code was found in that image.')
    fireEvent.change(within(row).getByLabelText('Setup key or otpauth:// link'), { target: { value: 'KEY' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Save 2FA key' }))
    await waitFor(() => expect(within(row).getByRole('alert')).toHaveTextContent('Canceled.'))
    expect(within(row).getByText('No 2FA key')).toBeInTheDocument()
  })

  it('removes a key', async () => {
    await open()
    const row = screen.getByTestId(`totp-${A}`)
    fireEvent.click(within(row).getByRole('button', { name: 'Remove 2FA key' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('vault.totp', { action: 'remove', itemId: A }))
    expect(await within(row).findByText('No 2FA key')).toBeInTheDocument()
    expect(within(row).getByRole('status')).toHaveTextContent('2FA key removed.')
  })
})
