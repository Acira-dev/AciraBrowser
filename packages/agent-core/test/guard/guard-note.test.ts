// FLOW1: a guard log line without an error object ("guard.reregistered") reaches the log sink with its own words, not "undefined".
import { describe, expect, it } from 'vitest'
import { guardNote } from '../../src/compose'

describe('guardNote', () => {
  it('gives a plain event a readable reason', () => {
    expect(guardNote('guard.reregistered').message).toBe('note: reregistered')
    expect(guardNote('guard.reregister_failed:network').message).toBe('note: reregister failed network')
  })
})
