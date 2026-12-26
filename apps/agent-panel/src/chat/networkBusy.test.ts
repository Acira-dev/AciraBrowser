// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026 (the team, before the public Beta 15): a NEW computer whose registration the network's budget slowed down (core guard/task-lifecycle.ts `network_busy`) gets the honest card: Acira's safety server
// is busy on this network right now, try again in a few minutes. Never the "can't be reached" card: the server is up.
import { describe, expect, it } from 'vitest'
import { describeError, guardReasonOf, startRefusalView } from './ChatError'

const SENTENCE = 'Acira\'s safety server is busy on your network right now. Try again in a few minutes.'

describe('the "busy on your network" start refusal', () => {
  it('by its typed reason: its own card, with Try again', () => {
    const v = startRefusalView('network_busy')!
    expect(v.kind).toBe('busy')
    expect(v.title).toMatch(/busy on your network/i)
    expect(v.text).toMatch(/few minutes/i)
    expect(v.canRetry).toBe(true)
    expect(v.actions.map((a) => a.id)).toEqual(['retry'])
  })
  it('the reason travels in front of the sentence, as every start refusal does', () => {
    expect(guardReasonOf(`guard_network_busy: ${SENTENCE}`)).toBe('network_busy')
    expect(describeError(`guard_network_busy: ${SENTENCE}`).title).toMatch(/busy on your network/i)
  })
  it('a core that names no reason: the sentence alone still gives the busy card, never "can\'t be reached"', () => {
    const v = describeError(SENTENCE)
    expect(v.title).toMatch(/busy on your network/i)
    expect(v.title).not.toMatch(/can.?t be reached|not reachable/i)
  })
})
