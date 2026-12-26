// SPDX-License-Identifier: AGPL-3.0-only
// D13: a step's words for the person: the control's role is a plain noun, never the accessibility role.
import { describe, expect, it } from 'vitest'
import { plainStep } from './format'

describe('plainStep', () => {
  it('names the control by what it is', () => {
    expect(plainStep('Typed into textbox “Full name”')).toBe('Typed into the “Full name” field')
    expect(plainStep('Clicked button “Place order”')).toBe('Clicked the “Place order” button')
    expect(plainStep('Filled textbox “Ship to”')).toBe('Filled the “Ship to” field')
    expect(plainStep('Chose an option in combobox “Country”')).toBe('Chose an option in the “Country” list')
    expect(plainStep('Clicked link “Pricing”')).toBe('Clicked the “Pricing” link')
  })
  it('drops a role it has no plain noun for, and handles a missing name', () => {
    expect(plainStep('Clicked element “Go”')).toBe('Clicked “Go”')
    expect(plainStep('Typed into textbox')).toBe('Typed into the field')
    expect(plainStep('Clicked an element')).toBe('Clicked an element')
  })
  it('leaves other sentences alone', () => {
    expect(plainStep('Looked at the page')).toBe('Looked at the page')
    expect(plainStep('Opened a new tab (s2-fx.test)')).toBe('Opened a new tab (s2-fx.test)')
  })
})
