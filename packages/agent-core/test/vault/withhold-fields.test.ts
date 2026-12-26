// SPDX-License-Identifier: AGPL-3.0-only
// AP-4: the withhold registry also remembers WHICH fields the vault filled in the withheld document, so the approval screenshot can be painted over exactly them.
import { beforeEach, describe, expect, it } from 'vitest'
import { addWithheldFields, isCaptureWithheld, markCaptureWithheld, resetWithholdRegistry, withheldFields } from '../../src/vault/withhold'

beforeEach(() => resetWithholdRegistry())

describe('withheld fields', () => {
  it('are remembered for a withheld tab, without any value', () => {
    markCaptureWithheld('t1', { documentId: 'F:1', url: 'https://shop.test/pay' })
    addWithheldFields('t1', [{ ref: 'e3', backendNodeId: 33, frameId: 'F2' }, { ref: 'e4', backendNodeId: 44 }])
    expect(withheldFields('t1')).toEqual([{ ref: 'e3', backendNodeId: 33, frameId: 'F2' }, { ref: 'e4', backendNodeId: 44 }])
  })

  it('a tab that is not withheld records nothing', () => {
    addWithheldFields('t9', [{ ref: 'e1', backendNodeId: 1 }])
    expect(withheldFields('t9')).toEqual([])
  })

  it('a second fill in the same document keeps the first one\'s fields; the same field is not listed twice', () => {
    markCaptureWithheld('t1', { documentId: 'F:1' })
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 1 }])
    markCaptureWithheld('t1', { documentId: 'F:1' })
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 1 }, { ref: 'e2', backendNodeId: 2 }])
    expect(withheldFields('t1').map((f) => f.ref)).toEqual(['e1', 'e2'])
  })

  it('a fill in a NEW document starts over', () => {
    markCaptureWithheld('t1', { documentId: 'F:1' })
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 1 }])
    markCaptureWithheld('t1', { documentId: 'F:2' })
    expect(withheldFields('t1')).toEqual([])
  })

  it('navigation ends the withhold and with it the list', () => {
    markCaptureWithheld('t1', { documentId: 'F:1' })
    addWithheldFields('t1', [{ ref: 'e1', backendNodeId: 1 }])
    expect(isCaptureWithheld('t1', { documentId: 'F:2' })).toBe(false)
    expect(withheldFields('t1')).toEqual([])
  })

  it('is capped', () => {
    markCaptureWithheld('t1', { documentId: 'F:1' })
    addWithheldFields('t1', Array.from({ length: 100 }, (_, i) => ({ ref: `e${i}`, backendNodeId: i })))
    expect(withheldFields('t1')).toHaveLength(40)
  })
})
