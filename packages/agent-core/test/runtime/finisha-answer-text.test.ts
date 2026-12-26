// SPDX-License-Identifier: AGPL-3.0-only
// R101 finisha (item 2): the text the final-answer verifier reads keeps the message's text parts on separate lines, so the first numbered line of a list is not glued to the narration before the tool call.
import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import { itemsListed, verifyAnswer } from '../../src/runtime/answer-verifier'
import { textBlocksOf } from '../../src/runtime/run-manager'

const FIVE = '1. alpha/engine (9.1k stars)\n2. beta/router (7.4k stars)\n3. gamma/parser (6.2k stars)\n4. delta/shell (5.8k stars)\n5. epsilon/cache (5.1k stars)'
const msg = { id: 'm', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: 'Opening the page.' }, { type: 'tool-tabs' }, { type: 'step-start' }, { type: 'tool-snapshot' }, { type: 'step-start' }, { type: 'text', text: FIVE }] } as unknown as UIMessage

describe('FINISHA item 2: narration + list in one message', () => {
  it('the five lines are counted as five (it was four: "Opening the page.1. alpha")', () => {
    const glued = (msg.parts as Array<{ type: string; text?: string }>).map((p) => (p.type === 'text' ? p.text : '')).join('')
    expect(itemsListed(glued)).toBe(4) // what the verifier used to read
    expect(itemsListed(textBlocksOf(msg))).toBe(5)
  })
  it('"list the top 5 repositories" with five lines: no count_short', () => {
    const kinds = verifyAnswer({ answer: textBlocksOf(msg), request: 'go to http://x.test/trending and list the top 5 repositories today', items: [], filesWritten: 0, attempts: 4, actions: 3 }).map((p) => p.kind)
    expect(kinds).not.toContain('count_short')
  })
  it('a list that really has four lines is still short', () => {
    const four = { ...msg, parts: [{ type: 'text', text: 'Opening the page.' }, { type: 'text', text: FIVE.split('\n').slice(0, 4).join('\n') }] } as unknown as UIMessage
    const kinds = verifyAnswer({ answer: textBlocksOf(four), request: 'list the top 5 repositories', items: [], filesWritten: 0, attempts: 4, actions: 3 }).map((p) => p.kind)
    expect(kinds).toContain('count_short')
  })
})
