// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The export pop-ups' dates (24 Dec, "any type of input"): the house's fields in a menu, never the system's date boxes. Their keys are their own (the arrows move the date, not the menu;
// Escape first takes back what is typed), an audit export's end may be empty, and the menu is gone while the Save dialog is open.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { ExportMenu } from '../features/activity/ExportMenu'
import { AuditExport } from '../features/audit/AuditExport'
import { DateRange } from './DateRange'
import { Popover } from './Popover'
import { readDate } from './dateTimeWords'

const seen = vi.fn()
function InMenu({ open: may = false, start = ['2026-12-01', '2026-12-24'] }: { open?: boolean; start?: [string, string] }) {
  const [shown, setShown] = useState(true)
  const [[from, to], set] = useState(start)
  const ref = useRef<HTMLButtonElement>(null)
  return <><button ref={ref}>Open</button><Popover open={shown} onClose={() => setShown(false)} triggerRef={ref} label="Menu">
    <button role="menuitem">First row</button>
    <DateRange open={may} from={from} to={to} onChange={(f, t) => { seen(f, t); set([f, t]) }} />
  </Popover></>
}
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
const type = (name: string, value: string) => { act(() => field(name).focus()); fireEvent.change(field(name), { target: { value } }) }
afterEach(() => { seen.mockReset(); setIpcForTests(undefined) })

describe('two dates in a menu', () => {
  it('no system box; the arrows move the date and stay in the field, Enter reads what was typed', () => {
    render(<InMenu />)
    expect(document.querySelector('input[type="date"]')).toBeNull()
    act(() => field('From').focus())
    fireEvent.keyDown(field('From'), { key: 'ArrowDown' })
    expect(seen).toHaveBeenLastCalledWith('2026-11-30', '2026-12-24')
    expect(field('From')).toHaveFocus() // not the menu's first row
    type('To', '2026-12-20')
    fireEvent.keyDown(field('To'), { key: 'Enter' })
    expect(seen).toHaveBeenLastCalledWith('2026-11-30', '2026-12-20')
  })
  it('Escape takes back what is being typed, and only the next one closes the menu', () => {
    render(<InMenu />)
    const before = field('From').value
    type('From', 'nov')
    fireEvent.keyDown(field('From'), { key: 'Escape' })
    expect(field('From').value).toBe(before)
    expect(document.querySelector('[data-popover-open]')).not.toBeNull()
    fireEvent.keyDown(field('From'), { key: 'Escape' })
    expect(document.querySelector('[data-popover-open]')).toBeNull()
    expect(seen).not.toHaveBeenCalled()
  })
  it('an end moved past the other takes it along', () => {
    render(<InMenu />)
    type('To', '2026-11-05')
    fireEvent.blur(field('To'))
    expect(seen).toHaveBeenLastCalledWith('2026-11-05', '2026-11-05')
    type('From', '2026-12-09')
    fireEvent.blur(field('From'))
    expect(seen).toHaveBeenLastCalledWith('2026-12-09', '2026-12-09')
  })
  it('an end that may be empty says what that means, can be emptied again, and starts at today with an arrow; one that may not keeps its date', () => {
    const { unmount } = render(<InMenu open start={['', '']} />)
    expect([field('From').placeholder, field('To').placeholder]).toEqual(['All time', 'Today'])
    act(() => field('From').focus())
    fireEvent.keyDown(field('From'), { key: 'ArrowUp' })
    const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    expect(seen).toHaveBeenLastCalledWith(today, '')
    type('From', '')
    fireEvent.blur(field('From'))
    expect(seen).toHaveBeenLastCalledWith('', '')
    unmount()
    seen.mockReset()
    render(<InMenu />)
    type('From', '')
    fireEvent.blur(field('From'))
    expect(seen).not.toHaveBeenCalled()
  })
  it('a date typed without a year is the last one there was', () => {
    const today = new Date(2026, 11, 24, 12)
    expect(readDate('1/2', 'en-US', today, true)).toBe('2026-01-02')
    expect(readDate('12/31', 'en-US', today, true)).toBe('2025-12-31')
    expect(readDate('24.12.', 'de', today, true) ?? readDate('24.12', 'de', today, true)).toBe('2026-12-24')
  })
})

describe('the export menus and the Save dialog', () => {
  const shell = () => {
    let dialog!: (r: unknown) => void, built!: (r: unknown) => void
    const invoke = vi.fn((name: string) => name === 'files.saveAs' ? new Promise((r) => { dialog = r }) : new Promise((r) => { built = r }))
    setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
    return { invoke, build: () => act(async () => built({ ok: true, text: 'x', count: 1 })), answer: (r: unknown) => act(async () => dialog(r)) }
  }
  const isOpen = () => document.querySelector('[data-popover-open]') !== null
  it('activity: open while the file is made, gone when the dialog comes; cancelled, it opens again on the same dates', async () => {
    const s = shell()
    render(<ExportMenu />)
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'A date range…' }))
    type('From', '2026-11-01')
    fireEvent.blur(field('From'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Export' }).at(-1)!)
    expect(isOpen()).toBe(true)
    expect(screen.getByRole('button', { name: /Exporting/ })).toBeDisabled()
    await s.build()
    await waitFor(() => expect(s.invoke).toHaveBeenCalledWith('files.saveAs', expect.anything()))
    expect(isOpen()).toBe(false)
    await s.answer({ canceled: true })
    fireEvent.click(screen.getAllByRole('button', { name: 'Export' })[0]!)
    expect(field('From').value).toMatch(/Nov 1, 2026/)
  })
  it('audit: the same, and an empty range sends no limits; a file that cannot be made leaves the menu open', async () => {
    const s = shell()
    render(<AuditExport choices={[{ id: 'all', label: 'Everything', scope: { all: true } as never }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(await screen.findByTestId('ent-export-ndjson'))
    expect(s.invoke).toHaveBeenLastCalledWith('audit.export', { format: 'ndjson', range: {} })
    await s.build()
    await waitFor(() => expect(isOpen()).toBe(false))
    await s.answer({ canceled: true })
    setIpcForTests({ available: true, invoke: (() => Promise.reject(new Error('no'))) as unknown as IpcClient['invoke'] })
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Everything' })) })
    expect(isOpen()).toBe(true)
  })
})
