// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { SAY_EN } from '../../../../packages/agent-core/src/say'
import { CLASS_LABEL, REASON_TEXT, reasonText } from './reasons'

// The English of the core's reasons and action-class names is src/say.ts (ids say.why.* and say.class.*: the catalogs word each one in every language); this mirror keeps the same English for a panel
// without the catalog entry, and the test fails when the core adds a reason that is missing below.
describe('reason copy mirrors the core', () => {
  it('has every reason id the core defines, with identical text', () => {
    const theirs = Object.entries(SAY_EN).filter(([id]) => id.startsWith('say.why.') && id !== 'say.why.default_ask' && id !== 'say.why.generic')
    expect(theirs.length).toBeGreaterThan(10)
    for (const [id, text] of theirs) {
      const key = id.slice('say.'.length)
      expect(REASON_TEXT[key], `missing ${key}`).toBeDefined()
      expect(REASON_TEXT[key]).toBe(text)
    }
  })

  it('has every action class label', () => {
    const theirs = Object.keys(SAY_EN).filter((id) => id.startsWith('say.class.')).map((id) => id.slice('say.class.'.length))
    expect(theirs.length).toBeGreaterThan(10)
    for (const id of theirs) expect(CLASS_LABEL[id as keyof typeof CLASS_LABEL], `missing ${id}`).toBeDefined()
  })

  it('falls back to a default for unknown ids and per-class defaults', () => {
    expect(reasonText('why.default.submit_form', 'submit_form')).toBe('Acira asks before submitting.')
    expect(reasonText('something.new')).toBe('Acira is not sure about this step, so it asks you.')
    expect(reasonText('something.new', 'click')).toBe('Acira asks before clicking.')
  })
})
