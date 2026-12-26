// SPDX-License-Identifier: AGPL-3.0-only
// EXEC2 port C: one fixed word for what an act step did; the read-back of a typed field never shows a secret or a masked value.
import { describe, expect, it } from 'vitest'
import { ACT_EFFECTS, effectOf, effectSentence, fieldNowShows, NO_EFFECT_KINDS } from '../../src/tools/act-evidence'
import { typedSummary } from '../../src/tools/act'

const page = { observer: { lastRefs: new Map([['e3', { role: 'textbox', name: 'Search' }]]) } } as never

describe('effectOf: the one word', () => {
  it('names what happened, in a fixed priority: dialog, new tab, navigated, page changed, no change', () => {
    expect(effectOf({ dialog: true, openedTab: true, navigated: true, diffChanged: true })).toBe('dialog')
    expect(effectOf({ openedTab: true, navigated: true })).toBe('new_tab')
    expect(effectOf({ navigated: true, diffChanged: true })).toBe('navigated')
    expect(effectOf({ diffChanged: true })).toBe('page_changed')
    expect(effectOf({ diffChanged: false })).toBe('no_change')
    expect(effectOf({ fieldHolds: true, diffChanged: false })).toBe('page_changed') // a field that holds the typed value is an effect even when the snapshot does not show it
    expect(effectOf({})).toBeUndefined() // a step that asked for no diff and saw no event: nothing is claimed
  })
  it('the sentence is plain words, one of five, and empty when nothing was observed', () => {
    expect(ACT_EFFECTS.map((e) => effectSentence(e))).toEqual(['Effect: no change.', 'Effect: page changed.', 'Effect: navigated.', 'Effect: new tab.', 'Effect: dialog.', expect.stringMatching(/^Effect: unclear \(/)])
    expect(effectSentence(undefined)).toBe('')
    expect([...NO_EFFECT_KINDS]).not.toContain('scroll')
    expect([...NO_EFFECT_KINDS]).not.toContain('hover')
  })
})

describe('typed field read-back', () => {
  const miss = { verified: false, expectedLength: 11, actualLength: 4, actual: 'Pari' }
  it('says what the field now shows when it is not what was typed', () => {
    const r = typedSummary(page, 'e3', 'Typed into', miss, { hidden: false })
    expect(r.text).toContain('the field holds 4 characters instead of the 11 expected')
    expect(r.text).toContain('The field now shows "Pari".')
  })
  it('an empty field is said to be empty', () => {
    expect(typedSummary(page, 'e3', 'Filled', { ...miss, actual: '', actualLength: 0 }, { hidden: false }).text).toContain('The field is empty now.')
  })
  it('a password / card / one-time-code field (hidden) or a run holding vault-filled values: lengths only, the value is never shown', () => {
    const r = typedSummary(page, 'e3', 'Typed into', { ...miss, actual: 'hunter2-secret' }, { hidden: true })
    expect(r.text).toContain('the field holds 4 characters')
    expect(r.text).not.toContain('hunter2')
    expect(r.text).not.toContain('now shows')
    expect(typedSummary(page, 'e3', 'Typed into', { ...miss, actual: 'x' }).text).not.toContain('now shows') // no option = no echo
  })
  it('a value the secret scrubber would change, or that looks like a card number, is not shown even in a plain field', () => {
    const scrub = (t: string): string => t.replace('s3cr3t-token', '[hidden]')
    expect(fieldNowShows('my s3cr3t-token', { hidden: false, scrub })).toBe('')
    expect(fieldNowShows('4111 1111 1111 1111', { hidden: false })).toBe('')
    expect(fieldNowShows('4111111111111111', { hidden: false })).toBe('')
    expect(fieldNowShows('Paris', { hidden: false, scrub })).toBe(' The field now shows "Paris".')
  })
  it('a long value is cut, and a verified entry still reads "verified"', () => {
    expect(fieldNowShows('a'.repeat(200), { hidden: false })).toContain('…"')
    expect(typedSummary(page, 'e3', 'Typed into', { verified: true, expectedLength: 5, actualLength: 5, actual: 'Paris' }, { hidden: false }).text).toContain('(5 characters, verified)')
  })
})

describe('EXEC4 A4/B: the word comes from the target\'s own evidence when there is some', () => {
  it('evidence replaces the page-wide diff: a noisy page (diff changed) with an unattributable target says unclear (JOB0 W1: not "no change"); a quiet-target change says page changed even when the diff is off', () => {
    expect(effectOf({ diffChanged: true, evidence: 'unattributable' })).toBe('unclear')
    expect(effectOf({ diffChanged: true, evidence: 'none' })).toBe('no_change')
    expect(effectOf({ diffChanged: false, evidence: 'changed' })).toBe('page_changed')
    expect(effectOf({ evidence: 'changed' })).toBe('page_changed') // diff: none was asked
  })
  it('events still win in the fixed order, and without evidence the diff decides as before', () => {
    expect(effectOf({ navigated: true, evidence: 'none' })).toBe('navigated')
    expect(effectOf({ dialog: true, evidence: 'changed' })).toBe('dialog')
    expect(effectOf({ openedTab: true, evidence: 'none' })).toBe('new_tab')
    expect(effectOf({ fieldHolds: true, evidence: 'none' })).toBe('page_changed')
    expect(effectOf({ diffChanged: true })).toBe('page_changed')
  })
})

describe('BU2: a slider / colour step says what the control now holds', () => {
  it('arrow keys, read back', () => {
    const r = typedSummary(page, 'e3', 'Filled', { verified: true, expectedLength: 2, actualLength: 2, actual: '70', held: '70', asked: '70', method: 'arrows' })
    expect(r.text).toContain('to "70" with the arrow keys; read back: it holds "70".')
    expect(r.extra).toMatchObject({ verified: true, held: '70' })
  })
  it('the setter path names the events; a clamped or snapped value is not reported as done as asked', () => {
    const set = typedSummary(page, 'e3', 'Filled', { verified: true, expectedLength: 7, actualLength: 7, actual: '#ff8800', held: '#ff8800', asked: '#ff8800', method: 'setter' })
    expect(set.text).toContain('by setting its value (input and change events sent)')
    const clamped = typedSummary(page, 'e3', 'Filled', { verified: false, expectedLength: 3, actualLength: 2, actual: '90', held: '90', asked: '500', method: 'setter' })
    expect(clamped.text).toContain('it now holds "90", not the "500" asked for')
    expect(clamped.extra).toMatchObject({ verified: false })
  })
})
