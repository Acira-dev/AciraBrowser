// SPDX-License-Identifier: AGPL-3.0-only
// 14.10 (an earlier pass): a retry turn after a provider failure showed the words before it twice ("Opening." / "Opening.").
import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { withoutCarriedParts } from './carriedParts'
import { withDeliveries } from './deliveries'

const user = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] } as UIMessage)
const said = (text: string) => ({ type: 'text', text, state: 'done' }) as UIMessage['parts'][number]
const step = { type: 'step-start' } as UIMessage['parts'][number]
const tool = (id: string) => ({ type: 'tool-tabs', toolCallId: id, state: 'output-available', input: {}, output: {} }) as unknown as UIMessage['parts'][number]
const agent = (id: string, parts: UIMessage['parts']): UIMessage => ({ id, role: 'assistant', parts } as UIMessage)

describe('a retry turn that carries the parts before it', () => {
  it('shows them once: the earlier message keeps them, the new one shows only what is new', () => {
    const first = agent('a1', [step, said('Opening.'), tool('c1')])
    const retry = agent('a2', [step, said('Opening.'), tool('c1'), step, said('Lyon has 522,250 people.')])
    const out = withoutCarriedParts([user('u1', 'Tell me about Lyon'), first, retry])
    expect(out.map(m => m.id)).toEqual(['u1', 'a1', 'a2'])
    expect(out[2]!.parts.map(p => (p as { text?: string }).text ?? p.type)).toEqual(['step-start', 'Lyon has 522,250 people.'])
  })
  it('a new message with nothing of its own yet (the retry is waiting) is left out, and the words are there once', () => {
    const out = withoutCarriedParts([user('u1', 'x'), agent('a1', [step, said('Opening.')]), agent('a2', [step, said('Opening.')])])
    expect(out.map(m => m.id)).toEqual(['u1', 'a1'])
  })
  it('a second retry carries both: each message shows only its own parts', () => {
    const a1 = agent('a1', [said('One.')]), a2 = agent('a2', [said('One.'), said('Two.')]), a3 = agent('a3', [said('One.'), said('Two.'), said('Three.')])
    expect(withoutCarriedParts([a1, a2, a3]).map(m => m.parts.map(p => (p as { text: string }).text))).toEqual([['One.'], ['Two.'], ['Three.']])
  })
  it('leaves an ordinary thread as it is (the same array)', () => {
    const list = [user('u1', 'x'), agent('a1', [said('Hello.')]), user('u2', 'y'), agent('a2', [said('Hello.'), said('Again.')]), agent('a3', [said('Something else.')])]
    expect(withoutCarriedParts(list)).toBe(list)
  })
  it('a message of bare step marks is not "carried"', () => {
    const list = [agent('a1', [step]), agent('a2', [step, said('Hi.')])]
    expect(withoutCarriedParts(list)).toBe(list)
  })
  it('a bubble delivered during the retry turn is placed by the new turn\'s own part count', () => {
    const msgs = withoutCarriedParts([user('u1', 'x'), agent('a1', [said('Opening.')]), agent('a2', [said('Opening.'), said('Reading.'), said('Done.')])])
    const out = withDeliveries(msgs, [{ id: 'q1', text: 'also Paris', anchorId: 'a2', afterParts: 1 }])
    expect(out.map(m => `${m.role}:${m.parts.map(p => (p as { text: string }).text).join('+')}`)).toEqual(['user:x', 'assistant:Opening.', 'assistant:Reading.', 'user:also Paris', 'assistant:Done.'])
  })
})

describe('the chat hook', () => {
  it('shows the thread through it, before the delivered bubbles are placed', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./useAgentChat.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/withDeliveries\(withoutCarriedParts\(chat\.messages\), delivered\)/)
  })
})
