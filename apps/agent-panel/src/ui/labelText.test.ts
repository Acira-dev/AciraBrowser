// SPDX-License-Identifier: AGPL-3.0-only
// DSNB11 3: the shown name of a control: no icon-font glyph, an immediately doubled name once, everything else byte for byte.
import { describe, expect, it } from 'vitest'
import { controlLabelText } from './labelText'
import { plainStep } from '../run/format'
import { sayText } from '../ui/tr'

const GLYPH = String.fromCodePoint(0xe0a1) // an icon-font glyph in the private use area
const GLYPH2 = String.fromCodePoint(0xf0001) // supplementary private use plane

describe('controlLabelText (display only)', () => {
  it('takes out private-use glyphs and control characters, and collapses the space they leave', () => {
    expect(controlLabelText('Electronics ' + GLYPH)).toBe('Electronics')
    expect(controlLabelText(GLYPH + 'Best Selling' + GLYPH2)).toBe('Best Selling')
    expect(controlLabelText('Sort\u0007 by\ufffd price')).toBe('Sort by price')
    expect(controlLabelText(GLYPH)).toBe('')
  })
  it('says a name that is exactly one word group twice once', () => {
    expect(controlLabelText('Electronics Electronics')).toBe('Electronics')
    expect(controlLabelText('Electronics Electronics ' + GLYPH)).toBe('Electronics')
    expect(controlLabelText('New York New York')).toBe('New York')
    expect(controlLabelText('Add to cart Add to cart')).toBe('Add to cart')
  })
  it('keeps a repeat inside a longer name, a name said three times, and a group with no letter in it', () => {
    expect(controlLabelText('New York New York hotel')).toBe('New York New York hotel')
    expect(controlLabelText('Hotel New York New York')).toBe('Hotel New York New York')
    expect(controlLabelText('Go Go Go')).toBe('Go Go Go')
    expect(controlLabelText('2 2')).toBe('2 2')
    expect(controlLabelText('Cart cart')).toBe('Cart cart')
  })
  it('leaves every other label byte for byte (emoji joiners, right-to-left text, accents, symbols)', () => {
    for (const label of ['Place order', 'Café crème', 'مرحبا بالعالم', '👩\u200d💻 Developers', '★ Top rated', '€12.99 total', 'שלום עולם', '日本語のメニュー', 'a']) expect(controlLabelText(label)).toBe(label)
  })
  it('is stable: a second pass changes nothing', () => {
    for (const label of ['Electronics Electronics ' + GLYPH, 'New York New York hotel', 'x']) expect(controlLabelText(controlLabelText(label))).toBe(controlLabelText(label))
  })
})

describe('where a step line quotes the name', () => {
  it('the English summary line shows the clean name', () => {
    expect(plainStep('Hovered link “Electronics Electronics ' + GLYPH + '”')).toBe('Hovered the “Electronics” link')
    expect(plainStep('Clicked button “' + GLYPH + '”')).toBe('Clicked the button')
    expect(plainStep('Clicked element “' + GLYPH + '”')).toBe('Clicked the element')
    expect(plainStep('Clicked button “Place order”')).toBe('Clicked the “Place order” button')
  })
  it('the sentence of the core (any language) shows the clean name; the core\'s own parameter is not touched', () => {
    const p = { role: 'link', name: 'Electronics Electronics ' + GLYPH }
    const said = { id: 'say.step.hover', p: { el: { id: 'say.el.named', p } } }
    expect(sayText(said, 'x')).toBe('Hovered link “Electronics”')
    expect(p.name).toBe('Electronics Electronics ' + GLYPH) // the data the engine sent stays as it was
    expect(sayText({ id: 'say.step.hover', p: { el: { id: 'say.el.named', p: { role: 'button', name: GLYPH } } } }, 'x')).toBe('Hovered button')
    expect(sayText({ id: 'say.el.name_only', p: { name: GLYPH + 'Full name' } }, 'x')).toBe('“Full name”')
  })
})
