// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The typed filter (24 Dec, "any type of input"): a text field with the house's menu under it instead of the system's <datalist>. The same keys on every system, and the text is never lost.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MenuField, typedMatches } from './MenuSelect'

const HOSTS = ['mail.example', 'shop.example', 'books.shop.example', 'news.example']
const submit = vi.fn((e: { preventDefault(): void }) => e.preventDefault())
function Form({ options = HOSTS }: { options?: string[] }) {
  const [v, set] = useState('')
  return <form onSubmit={submit}><MenuField label="Website" options={options} value={v} onChange={set} /><button type="submit">Add</button></form>
}
const field = () => screen.getByRole<HTMLInputElement>('combobox')
const rows = () => [...document.querySelectorAll('.ap-menusel__pop[data-popover-open] [role="option"]')].map((o) => o.textContent)
const on = () => document.getElementById(field().getAttribute('aria-activedescendant') ?? '')?.textContent ?? null
const key = (k: string) => fireEvent.keyDown(field(), { key: k })
const type = (value: string) => fireEvent.change(field(), { target: { value } })
beforeEach(() => { submit.mockClear() })

describe('MenuField', () => {
  it('what begins with the text comes first, then what holds it; an address counts by its site; at most eight', () => {
    expect(typedMatches(HOSTS, 'shop')).toEqual(['shop.example', 'books.shop.example'])
    expect(typedMatches(HOSTS, 'https://www.Shop.example/cart?x=1')).toEqual(['shop.example', 'books.shop.example'])
    expect(typedMatches(HOSTS, '')).toEqual(HOSTS)
    expect(typedMatches(Array.from({ length: 20 }, (_, i) => `s${i}.example`), 's')).toHaveLength(8)
  })
  it('closed until it is asked for; a press or typing opens it, the focus stays in the field', () => {
    render(<Form />)
    act(() => field().focus())
    expect(rows()).toEqual([])
    fireEvent.click(field())
    expect(rows()).toEqual(HOSTS)
    type('shop')
    expect(rows()).toEqual(['shop.example', 'books.shop.example'])
    expect(field()).toHaveFocus()
    expect(field()).toHaveAttribute('aria-expanded', 'true')
    type('nothing like it')
    expect(rows()).toEqual([])
    expect(field()).toHaveAttribute('aria-expanded', 'false')
  })
  it('the arrows walk the rows round, Enter takes the one that is on and does not send the form', () => {
    render(<Form />)
    act(() => field().focus())
    key('ArrowDown')
    expect(on()).toBe('mail.example')
    key('ArrowUp')
    expect(on()).toBe('news.example')
    key('ArrowDown'); key('ArrowDown')
    expect(on()).toBe('shop.example')
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(false) // taken: the form is not sent
    expect(field().value).toBe('shop.example')
    expect(rows()).toEqual([])
  })
  it('Enter with no row on is the form\'s; Escape and leaving the field close the menu and keep the text', () => {
    render(<Form />)
    act(() => field().focus())
    type('shop')
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true)
    expect(rows()).toEqual([])
    type('sho')
    key('Escape')
    expect([rows(), field().value]).toEqual([[], 'sho'])
    type('shop')
    act(() => field().blur())
    expect([rows(), field().value]).toEqual([[], 'shop'])
  })
  it('a press on a row takes it and leaves the focus in the field', () => {
    render(<Form />)
    act(() => field().focus())
    fireEvent.click(field())
    const row = screen.getByRole('option', { name: 'news.example' })
    expect(fireEvent.mouseDown(row)).toBe(false)
    fireEvent.click(row)
    expect(field().value).toBe('news.example')
    expect(field()).toHaveFocus()
    expect(rows()).toEqual([])
  })
  it('while a word is being written (Japanese, Chinese) the keys are the writing\'s', () => {
    render(<Form />)
    act(() => field().focus())
    fireEvent.click(field())
    fireEvent.keyDown(field(), { key: 'ArrowDown', isComposing: true })
    expect(on()).toBeNull()
  })
})
