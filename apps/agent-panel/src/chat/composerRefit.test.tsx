// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 sweep: a reply typed under a decision and kept when the decision ended moved from the decision's row (beside the plus) to the composer's full row; the field kept the height
// of its narrower self, two lines taller than its words (German at 320 px). A change of the field's width fits it again. jsdom has no layout: width and height are given here.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer'

let observed: (() => void) | undefined
const layout = { width: 200, height: 160 }
afterEach(() => { vi.unstubAllGlobals(); for (const k of ['clientWidth', 'scrollHeight']) delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>)[k] })
function Harness() {
  const [value, setValue] = useState('')
  return <Composer value={value} onChange={setValue} busy={false} onSubmit={() => undefined} onStop={() => undefined} tabs={[]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined} />
}

describe('the field fits its words again when its width changes', () => {
  it('a wider field takes the height of its words, with no typing', async () => {
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observed = cb } observe() {} disconnect() {} })
    Object.defineProperty(HTMLTextAreaElement.prototype, 'clientWidth', { configurable: true, get() { return layout.width } })
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get() { return layout.height } })
    render(<Harness />)
    const box = screen.getByLabelText('Message to Acira') as HTMLTextAreaElement
    await act(async () => { fireEvent.change(box, { target: { value: 'Yes, but only if the cable is the braided one and the price stays under fifteen euros' } }) })
    expect(box.style.height).toBe('160px')
    layout.width = 300; layout.height = 100 // the composer's full row: fewer lines
    await act(async () => { observed?.() })
    expect(box.style.height).toBe('100px') // was: 160px, two lines of empty field
  })
})
