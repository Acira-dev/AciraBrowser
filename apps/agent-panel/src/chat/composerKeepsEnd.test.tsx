// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 sweep: the field's auto-grow set height 'auto' and then its full height on every change; with the sheet's cap (five lines under a decision, 200 px beside a page) the field had
// jumped back to its top and the end of the words, where the caret is, stayed out of sight (German at 320 px, a typed reply under a decision). jsdom has no layout: the field's
// height is given here, and the scroll position is what is checked.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { Composer } from './Composer'

const own = ['scrollHeight'] as const
afterEach(() => { for (const k of own) delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>)[k] })
function Harness() {
  const [value, setValue] = useState('')
  return <Composer value={value} onChange={setValue} busy={false} onSubmit={() => undefined} onStop={() => undefined} tabs={[]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined} />
}

describe('the field grows to its cap and keeps the caret in view', () => {
  it('typing at the end shows the end', async () => {
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get() { return 300 } })
    render(<Harness />)
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    await act(async () => { box.focus() })
    const words = 'Yes, but only if the cable is the braided one and the price stays under fifteen euros, otherwise ask me again before you pay'
    await act(async () => { fireEvent.change(box, { target: { value: words } }) })
    box.setSelectionRange(words.length, words.length)
    await act(async () => { fireEvent.change(box, { target: { value: words + '.' } }) })
    expect(box.scrollTop).toBe(300) // was 0: the end out of sight
  })
})
