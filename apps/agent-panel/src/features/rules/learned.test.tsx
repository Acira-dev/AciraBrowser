// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 LEARN: the Rules "Learned" group (one row per record, Forget one / all, the switch, the organisation's off) and the chat's one quiet line with Undo.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { LearnedNotice, LearnedRows } from './Learned'

let records: Array<Record<string, unknown>>
let enabled: boolean
let managedOff: boolean
let invoke: ReturnType<typeof vi.fn>
const rec = (id: string, site: string, kind: string, lastUsed?: number) => ({ id, site, scheme: 'https', actionClass: 'submit_form', shape: { kind }, learnedAt: Date.UTC(2026, 10, 20), ...(lastUsed ? { lastUsed } : {}) })

beforeEach(() => {
  records = [rec('lrn_a', 'shop.test', 'form', Date.UTC(2026, 10, 28)), rec('lrn_b', 'news.test', 'control')]
  enabled = true
  managedOff = false
  invoke = vi.fn(async (name: string, payload?: unknown) => {
    if (name === 'learned.list') return { records, enabled, managedOff }
    if (name === 'learned.forget') records = records.filter((r) => r.id !== (payload as { id: string }).id)
    if (name === 'learned.forgetAll') records = []
    if (name === 'learned.setEnabled') enabled = (payload as { enabled: boolean }).enabled
    return { ok: true }
  })
  setIpcForTests({ invoke: invoke as never })
})
afterEach(() => setIpcForTests(undefined))

describe('LearnedRows', () => {
  it('one row per record in plain words, with when it was learned and last used; the help says what is never learned', async () => {
    render(<LearnedRows />)
    const items = within(await screen.findByTestId('learned-rows')).getAllByTestId('learned-row')
    expect(items).toHaveLength(2)
    expect(items[0]!.textContent).toContain('Send this form on shop.test')
    expect(items[0]!.textContent).toMatch(/learned .+, last used /)
    expect(items[1]!.textContent).toContain('Use this button on news.test')
    expect(items[1]!.textContent).toContain('not used yet')
    expect(screen.getByText('Learned from your answers')).toBeInTheDocument()
    expect(screen.getByText(/Payments, cards, passwords, sending, deleting and sharing are always asked/)).toBeInTheDocument()
  })

  it('Forget sends the forget for that record; Forget all clears every row', async () => {
    render(<LearnedRows />)
    fireEvent.click(await screen.findByRole('button', { name: 'Forget: Send this form on shop.test' }))
    await waitFor(() => expect(screen.getAllByTestId('learned-row')).toHaveLength(1))
    expect(invoke).toHaveBeenCalledWith('learned.forget', { id: 'lrn_a' })
    expect(screen.getByTestId('learned-note').textContent).toBe('Forgotten. Acira will ask again.')
    records = [rec('lrn_c', 'a.test', 'nav'), rec('lrn_d', 'b.test', 'field')]
    render(<LearnedRows />)
    fireEvent.click((await screen.findAllByTestId('learned-forget-all'))[0]!)
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('learned.forgetAll', {}))
  })

  it('the switch turns learning off; the organisation\'s off disables it and says so', async () => {
    render(<LearnedRows />)
    const sw = (await screen.findByTestId('learned-switch')) as HTMLInputElement
    await waitFor(() => expect(sw.disabled).toBe(false))
    expect(sw.checked).toBe(true)
    fireEvent.click(sw)
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('learned.setEnabled', { enabled: false }))
    managedOff = true
    records = []
    render(<LearnedRows />)
    await waitFor(() => expect(screen.getByText('Your organization turned this off.')).toBeInTheDocument())
    expect(screen.getByText('Nothing learned yet.')).toBeInTheDocument()
  })
})

describe('LearnedNotice (the chat line)', () => {
  it('shows the line and Undo; Undo forgets the record and says Acira will ask again', async () => {
    render(<LearnedNotice id="lrn_a" site="shop.test" text="Acira will not ask this again on shop.test." />)
    expect(screen.getByText('Acira will not ask this again on shop.test.')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('learned-undo'))
    await waitFor(() => expect(screen.getByTestId('learned-undone').textContent).toBe('Undone. Acira will ask again on shop.test.'))
    expect(invoke).toHaveBeenCalledWith('learned.forget', { id: 'lrn_a' })
  })
})
