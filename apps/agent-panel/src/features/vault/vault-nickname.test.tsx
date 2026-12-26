// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// VAU-2: an optional nickname on a saved login ("Work"), set from Settings > Passwords & cards (one Windows Hello), shown in the row and the site line.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { loginRowLabel } from './model'
import { VaultSection } from './VaultSection'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const items = [
  { itemId: A, revision: 1, kind: 'login' as const, origin: 'https://login.localhost:3000', usernameMasked: 'car...@example.test', nickname: 'Work' },
  { itemId: B, revision: 2, kind: 'login' as const, origin: 'https://login.localhost:3000', usernameMasked: 'sec...@example.test' },
]
const unlocked = { enabled: true, locked: false, available: true, helloEveryTime: true, counts: { logins: 2, cards: 0 }, items }
const locked = { enabled: true, locked: true, available: true, helloEveryTime: true, counts: null, items: [] }

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'vault.meta') return payload?.unlock ? unlocked : locked
    if (name === 'rules.list') return []
    if (name === 'vault.item' && payload.action === 'nickname') return { ok: true, nickname: String(payload.nickname).trim() }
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

describe('login nicknames', () => {
  it('the row label puts the nickname first; no nickname keeps the old label', () => {
    expect(loginRowLabel(items[0]!)).toBe('Work: car...@example.test')
    expect(loginRowLabel(items[1]!)).toBe('sec...@example.test')
  })

  it('shows the nickname in the site line and the 2FA row; "Add nickname" asks for text, sends exactly {action, itemId, nickname} to vault.item and shows the result', async () => {
    await open()
    expect(screen.getByText('Work: car...@example.test, sec...@example.test')).toBeInTheDocument()
    const rows = within(screen.getByRole('list', { name: '2FA keys for login.localhost:3000' })).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Work: car...@example.test')
    expect(within(rows[0]!).getByRole('button', { name: 'Change nickname' })).toBeInTheDocument()
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Add nickname' }))
    const box = within(rows[1]!).getByLabelText('Nickname (optional)')
    expect(box).toHaveAttribute('maxlength', '40')
    fireEvent.change(box, { target: { value: '  Personal ' } })
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Save nickname' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('vault.item', { action: 'nickname', itemId: B, nickname: 'Personal' }))
    await waitFor(() => expect(rows[1]).toHaveTextContent('Personal: sec...@example.test'))
    expect(rows[1]).toHaveTextContent('Nickname saved: Personal.')
    expect(within(rows[1]!).getByRole('button', { name: 'Change nickname' })).toBeInTheDocument()
  })

  it('an empty value removes it; a refusal (Windows Hello cancelled) is shown and the label stays', async () => {
    await open()
    const rows = within(screen.getByRole('list', { name: '2FA keys for login.localhost:3000' })).getAllByRole('listitem')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Change nickname' }))
    const box = within(rows[0]!).getByLabelText('Nickname (optional)') as HTMLInputElement
    expect(box.value).toBe('Work')
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Save nickname' }))
    await waitFor(() => expect(rows[0]).toHaveTextContent('Nickname removed.'))
    expect(rows[0]).toHaveTextContent('car...@example.test')
    expect(rows[0]).not.toHaveTextContent('Work:')

    invoke.mockImplementation(async (name: string) => {
      if (name === 'vault.item') throw new Error('Windows Hello did not confirm it is you.')
      return { ok: true }
    })
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Add nickname' }))
    fireEvent.change(within(rows[1]!).getByLabelText('Nickname (optional)'), { target: { value: 'Nope' } })
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Save nickname' }))
    expect(await within(rows[1]!).findByRole('alert')).toHaveTextContent('Windows Hello did not confirm it is you.')
    expect(rows[1]).not.toHaveTextContent('Nope:')
  })
})
