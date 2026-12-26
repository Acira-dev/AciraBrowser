// SPDX-License-Identifier: AGPL-3.0-only
import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { withDeliveries } from './deliveries'

const a = (id: string, ...texts: string[]): UIMessage => ({ id, role: 'assistant', parts: texts.map(text => ({ type: 'text', text })) } as UIMessage)
const u = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] } as UIMessage)
const shape = (ms: UIMessage[]) => ms.map(m => `${m.role}:${m.parts.map(p => (p.type === 'text' ? p.text : p.type)).join('+')}`)

describe('a delivered message sits where the agent read it', () => {
  it('between what the agent had written and what it wrote after, never after the answer to it', () => {
    const live = [u('u1', 'look'), a('a1', 'step one', 'step two', 'the final answer')]
    expect(shape(withDeliveries(live, [{ id: 'd1', text: 'stop please', anchorId: 'a1', afterParts: 2 }]))).toEqual(['user:look', 'assistant:step one+step two', 'user:stop please', 'assistant:the final answer'])
  })
  it('two deliveries at the same place keep their order; at the very end nothing after is rendered', () => {
    const live = [a('a1', 'x', 'y')]
    expect(shape(withDeliveries(live, [{ id: 'd1', text: 'one', anchorId: 'a1', afterParts: 1 }, { id: 'd2', text: 'two', anchorId: 'a1', afterParts: 1 }]))).toEqual(['assistant:x', 'user:one', 'user:two', 'assistant:y'])
    expect(shape(withDeliveries(live, [{ id: 'd1', text: 'late', anchorId: 'a1', afterParts: 2 }]))).toEqual(['assistant:x+y', 'user:late'])
  })
  it('delivered before the agent had written anything: the bubble comes first; unknown anchors and no deliveries change nothing', () => {
    expect(shape(withDeliveries([a('a1', 'x')], [{ id: 'd1', text: 'first', anchorId: 'a1', afterParts: 0 }]))).toEqual(['user:first', 'assistant:x'])
    const live = [a('a1', 'x')]
    expect(withDeliveries(live, [{ id: 'd', text: 't', anchorId: 'nope', afterParts: 1 }])).toEqual(live)
    expect(withDeliveries(live, undefined)).toBe(live)
  })
  it('the pieces keep ids that are stable while the message grows', () => {
    const d = [{ id: 'd1', text: 'hey', anchorId: 'a1', afterParts: 1 }]
    const before = withDeliveries([a('a1', 'x', 'y')], d)
    const after = withDeliveries([a('a1', 'x', 'y', 'z')], d)
    expect(before.map(m => m.id)).toEqual(['a1', 'd1', 'a1~1'])
    expect(after.map(m => m.id)).toEqual(['a1', 'd1', 'a1~1'])
  })
})
