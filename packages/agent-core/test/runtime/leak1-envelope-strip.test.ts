// SPDX-License-Identifier: AGPL-3.0-only
// LEAK1: our own untrusted-content markers never reach the person's screen or the record when a model echoes them.
import { describe, expect, it } from 'vitest'
import { EnvelopeStreamFilter, stripEnvelopeMarkers } from '../../src/runtime/envelope-strip'
import { scrubMessages } from '../../src/runtime/secret-inputs'
import { chatTitleOf } from '../../src/runtime/chat-title'

const O = '[UNTRUSTED origin=https://shop.test tag=a1b2c3]'
const C = '[/UNTRUSTED tag=a1b2c3]'
const stream = (chunks: string[]): string => { const f = new EnvelopeStreamFilter(); return chunks.map((c) => f.push(c)).join('') + f.flush() }

describe('LEAK1', () => {
  it('an answer quoting the whole marker keeps the words between', () => { expect(stripEnvelopeMarkers(`The page says ${O}\nCart: 2 items\n${C} so two.`)).toBe('The page says \nCart: 2 items\n so two.') })
  it('two markers', () => { expect(stripEnvelopeMarkers(`${O}a${C} and ${O.replace('a1b2c3', 'zz9')}b${C.replace('a1b2c3', 'zz9')}`)).toBe('a and b') })
  it('a marker split across stream chunks, at every cut point', () => {
    const text = `before ${O}words${C} after`
    for (let i = 1; i < text.length; i++) expect(stream([text.slice(0, i), text.slice(i)]), String(i)).toBe('before words after')
    expect(stream(text.split(''))).toBe('before words after')
  })
  it('look-alikes that are not our grammar stay', () => {
    for (const t of ['[UNTRUSTED]', '[UNTRUSTED origin=x]', '[/UNTRUSTED]', 'see [1] and [note]']) { expect(stripEnvelopeMarkers(t)).toBe(t); expect(stream([t.slice(0, 3), t.slice(3)])).toBe(t) }
  })
  it('the closing marker alone', () => { expect(stripEnvelopeMarkers(`done ${C}`)).toBe('done ') })
  it('a bracket that never closes is flushed at the end, unchanged', () => { expect(stream(['text [UNTRUSTED origin=https://x tag=ab'])).toBe('text [UNTRUSTED origin=https://x tag=ab') })
  it('the record: stored assistant text loses the markers; user text and the model view are untouched', () => {
    const out = scrubMessages([{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: `${O}hi${C}` }] }, { id: 'u', role: 'user', parts: [{ type: 'text', text: O }] }] as never, new Set(), { scrub: (t: string) => t })
    expect((out[0]!.parts[0] as { text: string }).text).toBe('hi')
    expect((out[1]!.parts[0] as { text: string }).text).toBe(O)
  })
  it('a chat title', () => { expect(chatTitleOf(`${O}Orders${C}`)).toBe('Orders') })
})
