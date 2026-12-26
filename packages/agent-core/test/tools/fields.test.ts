import { describe, expect, test } from 'vitest'
import type { TargetFacts } from '../../src/contracts'
import { fieldKindOf, wantedChecked } from '../../src/tools/act'

const t = (over: Partial<TargetFacts>): TargetFacts => ({
  ref: 'e1',
  role: 'textbox',
  name: 'x',
  backendNodeId: 1,
  isCredentialField: false,
  isPaymentField: false,
  ...over,
})

describe('act fill fields[]: what each entry is', () => {
  test('field kinds from the approved target facts', () => {
    expect(fieldKindOf(undefined)).toBe('text')
    expect(fieldKindOf(t({ tagName: 'input', inputType: 'text' }))).toBe('text')
    expect(fieldKindOf(t({ tagName: 'textarea' }))).toBe('text')
    expect(fieldKindOf(t({ tagName: 'div', role: 'textbox' }))).toBe('text')
    expect(fieldKindOf(t({ tagName: 'input', inputType: 'checkbox', role: 'checkbox' }))).toBe('checkbox')
    expect(fieldKindOf(t({ tagName: 'div', role: 'switch' }))).toBe('checkbox')
    expect(fieldKindOf(t({ tagName: 'input', inputType: 'radio', role: 'radio' }))).toBe('radio')
    expect(fieldKindOf(t({ tagName: 'select', role: 'combobox' }))).toBe('select')
    expect(fieldKindOf(t({ tagName: 'div', role: 'combobox' }))).toBe('custom-select')
    expect(fieldKindOf(t({ tagName: 'ul', role: 'listbox' }))).toBe('custom-select')
    // an autocomplete <input role=combobox> is still typed into
    expect(fieldKindOf(t({ tagName: 'input', inputType: 'text', role: 'combobox' }))).toBe('text')
  })

  test('checkbox / radio words: "no" words and empty untick, everything else ticks', () => {
    for (const yes of ['true', 'yes', 'on', 'checked', 'Check', '1', 'Subscribe to the newsletter', 'x']) expect(wantedChecked(yes), yes).toBe(true)
    for (const no of ['false', 'No', 'off', 'unchecked', 'uncheck', '0', '', '  ', 'FALSE', 'deselect']) expect(wantedChecked(no), JSON.stringify(no)).toBe(false)
  })
})
