// SPDX-License-Identifier: AGPL-3.0-only
// LIM1 D (RULED 14 Dec 2026, founder: when the credits run out while a task is running it must be able to finish, counted and owed): the device side. The size and the counting of the buffer are the SERVER's; the device reads what it
// reports, strictly, and shows it. Nothing here allows or refuses a step.
import { describe, expect, it } from 'vitest'
import { parseTaskCredits } from '../../src/cloud/account'
import { parseEndCredits } from '../../src/guard/credits'

const base = { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: 1, periodEnd: 2 }

describe('the buffer the server reports in the account answer', () => {
  it('a whole-number buffer is kept; absent (an older server) means none; a malformed one is not half-read', () => {
    expect(parseTaskCredits({ ...base, buffer: { size: 60, owed: 12 } })).toMatchObject({ buffer: { size: 60, owed: 12 }, left: 0 })
    expect(parseTaskCredits(base)).not.toHaveProperty('buffer')
    for (const bad of [{ size: -1, owed: 0 }, { size: 60 }, { size: '60', owed: 1 }, { size: 60.5, owed: 1 }, null, [], 'x']) {
      expect(parseTaskCredits({ ...base, buffer: bad }), JSON.stringify(bad)).not.toHaveProperty('buffer')
    }
  })
  it('the buffer never lifts what is left: at zero the month has no credits for a new task, whatever the buffer says', () => {
    expect(parseTaskCredits({ ...base, left: 50, buffer: { size: 60, owed: 0 } })!.left).toBe(0) // left is still capped by limit - used - held
  })
})

describe('the end of a task that used the buffer', () => {
  const end = (credits: unknown) => parseEndCredits({ credits })
  it('`buf` is the part of the task\'s cost that came from the buffer; never more than the task cost, never negative or fractional', () => {
    expect(end({ task: 30, left: 0, out: true, buf: 12 })).toMatchObject({ task: 30, buf: 12, out: true })
    expect(end({ task: 30, left: 0 })).not.toHaveProperty('buf')
    for (const bad of [31, 0, -2, 1.5, '12', null]) expect(end({ task: 30, left: 0, buf: bad }), String(bad)).not.toHaveProperty('buf')
  })
})
