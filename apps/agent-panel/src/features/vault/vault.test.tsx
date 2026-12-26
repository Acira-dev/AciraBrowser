// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards on a fake IPC: locked until Windows Hello, masked rows, the per-site Block switch, error text.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { feature } from './index'
import { blockRuleInput, cardLabel, countsText, groupLogins, hostOfOrigin, normalizeBlockRules, normalizeMeta } from './model'
import { VaultSection } from './VaultSection'

const items = [
  { itemId: 'a'.repeat(32), revision: 1, kind: 'login' as const, origin: 'https://login.localhost:3000', usernameMasked: 'car...@example.test' },
  { itemId: 'b'.repeat(32), revision: 2, kind: 'login' as const, origin: 'https://login.localhost:3000', usernameMasked: 'bo...' },
  { itemId: 'c'.repeat(32), revision: 1, kind: 'login' as const, origin: 'https://www.shop.test', usernameMasked: 'me...@shop.test' },
  { itemId: 'd'.repeat(32), revision: 1, kind: 'card' as const, last4: '4242', brand: 'Visa', expired: false },
  { itemId: 'e'.repeat(32), revision: 1, kind: 'card' as const, last4: '1111', brand: 'Card', expired: true },
]
const unlocked = { enabled: true, locked: false, available: true, helloEveryTime: true, counts: { logins: 3, cards: 2 }, items }
const locked = { enabled: true, locked: true, available: true, helloEveryTime: true, counts: null, items: [] }

let invoke: ReturnType<typeof vi.fn>
let rules: unknown[]
beforeEach(() => {
  rules = []
  invoke = vi.fn(async (name: string, payload?: any) => {
    if (name === 'vault.meta') return payload?.unlock ? unlocked : locked
    if (name === 'rules.list') return rules
    if (name === 'rules.upsert') { rules = [{ id: 'r1', layer: 'user', scope: 'website', origin: payload.origin, actionClass: payload.actionClass, decision: payload.decision }]; return { rule: rules[0] } }
    if (name === 'rules.delete') { rules = []; return { ok: true } }
    return { ok: true }
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
})
afterEach(() => setIpcForTests(undefined))

describe('model', () => {
  it('normalizeMeta tolerates odd replies and keeps only login/card rows', () => {
    expect(normalizeMeta(undefined)).toMatchObject({ enabled: true, locked: true, counts: null, items: [] })
    expect(normalizeMeta({ ok: true, mock: true })).toMatchObject({ locked: true, items: [] })
    const meta = normalizeMeta({ ...unlocked, items: [...items, { itemId: 5 }, null, { itemId: 'x', kind: 'never' }] })
    expect(meta.items).toHaveLength(5)
    expect(meta.locked).toBe(false)
    expect(meta.counts).toEqual({ logins: 3, cards: 2 })
  })
  it('groups logins by site without the www prefix', () => {
    const groups = groupLogins(items as any)
    expect(groups.map((g) => g.host)).toEqual(['login.localhost:3000', 'shop.test'])
    expect(groups[0]!.logins).toHaveLength(2)
    expect(hostOfOrigin('https://www.a.test')).toBe('a.test')
    expect(hostOfOrigin('a.test/x')).toBe('a.test')
  })
  it('card and count text', () => {
    expect(cardLabel(items[3] as any)).toBe('Visa ending 4242')
    expect(cardLabel(items[4] as any)).toBe('Card ending 1111 (expired)')
    expect(countsText({ logins: 1, cards: 0 })).toBe('1 saved login and 0 saved cards')
  })
  it('only user Block rules for credential_fill on a website count', () => {
    const list = [
      { id: '1', layer: 'user', scope: 'website', origin: 'https://a.test', actionClass: 'credential_fill', decision: 'block' },
      { id: '2', layer: 'user', scope: 'website', origin: 'https://a.test', actionClass: 'credential_fill', decision: 'ask' },
      { id: '3', layer: 'default', scope: 'website', origin: 'https://b.test', actionClass: 'credential_fill', decision: 'block' },
      { id: '4', layer: 'user', scope: 'general', actionClass: 'credential_fill', decision: 'block' },
    ]
    expect(normalizeBlockRules(list)).toEqual([{ id: '1', host: 'a.test' }])
    expect(normalizeBlockRules({ rules: list })).toEqual([{ id: '1', host: 'a.test' }])
    expect(normalizeBlockRules('nope')).toEqual([])
    expect(blockRuleInput('https://a.test')).toEqual({ scope: 'website', origin: 'https://a.test', actionClass: 'credential_fill', decision: 'block', source: 'user' })
  })
})

describe('VaultSection', () => {
  it('registers as the vault settings section', () => {
    expect(feature.settings).toMatchObject({ id: 'vault', title: 'Passwords & cards' })
  })

  it('shows the promise and a locked state first: no counts, no list, no Windows Hello until asked', async () => {
    render(<VaultSection />)
    expect(await screen.findByText('Passwords & cards is locked')).toBeInTheDocument()
    expect(screen.getByText(/Windows Hello confirms every single fill/)).toBeInTheDocument()
    expect(screen.getByText(/never sees a password, a card number or a code/)).toBeInTheDocument()
    expect(screen.getByTestId('vault-list-disclosure')).toHaveTextContent(/without a Windows Hello prompt/)
    expect(screen.getByTestId('vault-list-disclosure')).toHaveTextContent(/shortened username/)
    expect(screen.getByTestId('vault-list-disclosure')).toHaveTextContent(/never gets a password, a card or any other secret/)
    expect(screen.queryByTestId('vault-counts')).toBeNull()
    expect(invoke).toHaveBeenCalledWith('vault.meta', {})
    expect(invoke).not.toHaveBeenCalledWith('vault.meta', { unlock: true })
  })

  it('unlocking lists counts, sites with masked usernames and cards', async () => {
    render(<VaultSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show my saved items' }))
    expect(await screen.findByTestId('vault-counts')).toHaveTextContent('3 saved logins and 2 saved cards')
    expect(invoke).toHaveBeenCalledWith('vault.meta', { unlock: true })
    expect(screen.getByText('login.localhost:3000')).toBeInTheDocument()
    expect(screen.getByText('car...@example.test, bo...')).toBeInTheDocument()
    expect(screen.getByText('Visa ending 4242')).toBeInTheDocument()
    expect(screen.getByText('Card ending 1111 (expired)')).toBeInTheDocument()
  })

  it('the per-site switch saves and removes a Block rule for filling there', async () => {
    render(<VaultSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show my saved items' }))
    await screen.findByTestId('vault-counts')
    const boxes = await screen.findAllByRole('checkbox', { name: 'Do not let Acira fill here' })
    expect(boxes).toHaveLength(2)
    fireEvent.click(boxes[0]!)
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('rules.upsert', blockRuleInput('https://login.localhost:3000')))
    await waitFor(() => expect((screen.getAllByRole('checkbox', { name: 'Do not let Acira fill here' })[0] as HTMLInputElement).checked).toBe(true))
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Do not let Acira fill here' })[0]!)
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('rules.delete', { id: 'r1' }))
    await waitFor(() => expect((screen.getAllByRole('checkbox', { name: 'Do not let Acira fill here' })[0] as HTMLInputElement).checked).toBe(false))
  })

  it('a cancelled Windows Hello keeps the vault locked and says why', async () => {
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'vault.meta' && payload?.unlock) throw new Error('Windows Hello did not unlock the vault.')
      if (name === 'vault.meta') return locked
      return { ok: true }
    })
    render(<VaultSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show my saved items' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Windows Hello did not unlock the vault.')
    expect(screen.getByText('Passwords & cards is locked')).toBeInTheDocument()
    expect(screen.queryByTestId('vault-counts')).toBeNull()
  })

  it('hides the switches when rules are unavailable, and opens the browser Passwords settings', async () => {
    invoke.mockImplementation(async (name: string, payload?: any) => {
      if (name === 'vault.meta') return payload?.unlock ? unlocked : locked
      if (name === 'rules.list') throw new Error('no rules')
      return { ok: true }
    })
    render(<VaultSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show my saved items' }))
    await screen.findByTestId('vault-counts')
    // the mail-codes switch is the agent's own setting (not a rule), so it stays; the per-login rule switches are gone
    expect(screen.queryAllByRole('checkbox').filter((box) => !box.closest('[data-testid="mail-codes-switch"], [data-testid="mail-links-switch"], [data-testid="card-guard-settings"]'))).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Open Passwords settings' }))
    expect(invoke).toHaveBeenCalledWith('open-link', { url: 'acira://passwords' })
  })

  it('says so when saved passwords are switched off', async () => {
    invoke.mockImplementation(async () => ({ enabled: false, locked: true, counts: null, items: [] }))
    render(<VaultSection />)
    expect(await screen.findByText(/switched off/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show my saved items' })).toBeNull()
  })
})
