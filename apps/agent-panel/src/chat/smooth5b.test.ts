// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D5 (SMOOTH 8, 10): one shared clock; the header names the chat from the first message.
import { describe, expect, it } from 'vitest'
import { draftTitles, noteFirstMessage } from '../state/draftTitle'
describe('SMOOTH-LIST (D rows, logic)', () => {
  it('10: the first message names the chat at once; a later one does not rename it', () => {
    noteFirstMessage('c-x', '  Find   me a lamp\nunder 40  ')
    noteFirstMessage('c-x', 'second')
    expect(draftTitles.get()['c-x']).toBe('Find me a lamp under 40')
  })
})
