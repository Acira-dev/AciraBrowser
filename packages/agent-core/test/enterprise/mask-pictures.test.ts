// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE (ENT2) gap 3: a picture is not text, so it cannot be masked. When the prompt held a value that was hidden (a card, an account), every picture of that prompt is replaced by one plain
// sentence; a prompt with nothing to hide keeps its pictures.
import { describe, expect, it } from 'vitest'
import { createMasker } from '../../src/enterprise/masker'
import { DEFAULT_MASKING } from '../../src/enterprise'
import { maskPrompt, PICTURE_WITHHELD } from '../../src/providers/mask-model'

const masker = () => createMasker({ config: () => ({ categories: { ...DEFAULT_MASKING }, patterns: [] }) })
const shot = { type: 'file', mediaType: 'image/png', data: 'AAAA' }
const prompt = (pageText: string) => [
  { role: 'user', content: [{ type: 'text', text: 'Look at the page and tell me what it says.' }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: '1', toolName: 'read', output: { type: 'text', value: `[UNTRUSTED origin=https://ent-fx.test tag=abc123]
${pageText}
[/UNTRUSTED tag=abc123]` } }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: '2', toolName: 'screenshot', output: { type: 'content', value: [{ type: 'text', text: 'screenshot taken' }, { type: 'image-data', data: 'AAAA', mediaType: 'image/png' }] } }, ] },
  { role: 'user', content: [shot, { type: 'text', text: 'and this picture' }] },
] as never

describe('pictures with hidden values', () => {
  it('withholds every picture of a prompt in which a card number was hidden, and says so plainly', () => {
    const out = JSON.stringify(maskPrompt(prompt('Card on file: 4242 4242 4242 4242 and a long enough sentence.'), masker()))
    expect(out).not.toContain('4242 4242 4242 4242')
    expect(out).not.toContain('"image-data"')
    expect(out).not.toContain('AAAA')
    expect(out).toContain(PICTURE_WITHHELD)
    expect(out).toContain('[card 1]')
  })
  it('keeps the pictures of a prompt with nothing to hide', () => {
    const out = JSON.stringify(maskPrompt(prompt('The ferry timetable changes from Monday, see the harbour page.'), masker()))
    expect(out).toContain('image-data')
    expect(out).toContain('"mediaType":"image/png"')
    expect(out).not.toContain(PICTURE_WITHHELD)
  })
})
