// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// RULED 25 Dec 2026 (F6): a time or date Acira cannot read stays as typed with a plain sentence, and the form knows (Save off); it is never silently the old value again.
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { DateField, MinuteField, TimeField, useUnread } from './DateTimeField'

function Form({ onChange }: { onChange: (v: string) => void }) {
  const [time, setTime] = useState('17:30'), [bad, onBad] = useUnread(), [there, setThere] = useState(true)
  return <>
    {there && <TimeField label="Time" value={time} unreadable="cannot read" onBad={onBad} onChange={(v) => { setTime(v); onChange(v) }} />}
    <button disabled={bad}>Save</button><button onClick={() => setThere(false)}>Other</button>
  </>
}
const field = () => screen.getByLabelText('Time') as HTMLInputElement
const save = () => screen.getByText('Save') as HTMLButtonElement
const type = (text: string) => { fireEvent.change(field(), { target: { value: text } }); fireEvent.blur(field()) }

// RULED 25 Dec 2026 (review round, N1): a note of the code was printed above every date and time field (a `//` line straight under `return (<>` is text of the page), and "Repeat" and "Time" no longer lined up
describe('the fields print nothing but their value and their sentence', () => {
  const fields = [
    ['a date', <DateField key="d" label="F" value="2026-12-25" unreadable="cannot read" onChange={() => undefined} />],
    ['a time', <TimeField key="t" label="F" value="08:00" unreadable="cannot read" onChange={() => undefined} />],
    ['a minute', <MinuteField key="m" label="F" value="08:05" unreadable="cannot read" onChange={() => undefined} />],
  ] as const
  for (const [name, field] of fields) it(`${name}: no text beside the box, one element in the form's row; what cannot be read adds its sentence only`, () => {
    const { container } = render(<div data-testid="row">{field}</div>)
    const row = screen.getByTestId('row')
    expect(container.textContent).toBe('')
    expect([...row.childNodes].map((n) => n.nodeName)).toEqual(['INPUT'])
    const box = screen.getByLabelText('F')
    fireEvent.change(box, { target: { value: '25:99 or so' } }); fireEvent.blur(box)
    expect(container.textContent).toBe('cannot read')
    expect(container.textContent).not.toMatch(/\/\/|data-own-keys/)
  })
})

describe('what the date and time fields cannot read', () => {
  it('stays as typed, says so and holds the form; typing again reads again', () => {
    const onChange = vi.fn()
    render(<Form onChange={onChange} />)
    type('25:99')
    expect(field().value).toBe('25:99')
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe('cannot read')
    expect(field().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
    expect(save().disabled).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
    type('noon')
    expect(onChange).toHaveBeenLastCalledWith('12:00')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(save().disabled).toBe(false)
  })
  it('an emptied field is not the old value either; Escape and the arrows go back to the value; a field that is gone holds nothing', () => {
    render(<Form onChange={() => undefined} />)
    type('')
    expect(save().disabled).toBe(true)
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(field().value).toMatch(/5:30|17:30/)
    expect(save().disabled).toBe(false)
    type('later')
    fireEvent.keyDown(field(), { key: 'ArrowUp' })
    expect(field().value).toMatch(/5:35|17:35/)
    expect(save().disabled).toBe(false)
    type('later')
    fireEvent.click(screen.getByText('Other'))
    expect(save().disabled).toBe(false)
  })
  it('what must not change: a field without a sentence of its own goes back to its value (the dates of an export)', () => {
    const onChange = vi.fn()
    render(<DateField label="From" value="2026-12-31" onChange={onChange} />)
    const from = screen.getByLabelText('From') as HTMLInputElement
    fireEvent.change(from, { target: { value: 'someday' } })
    fireEvent.blur(from)
    expect(from.value).toMatch(/31/)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })
})
