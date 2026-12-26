// SPDX-License-Identifier: AGPL-3.0-only
// Build 36 (b): the person's message is in the thread the moment they send it, also while the last answer's stream is still closing.
import type { UIMessage } from 'ai'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { aheadId, aheadMessage, withAhead } from './aheadMessage'

const answer = { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Done.' }] } as UIMessage

describe('build 36 (b): the message shown ahead', () => {
  it('is at the end of the thread at once, as the very message that will be sent (files first, then the words)', () => {
    const file = { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA==' } as const
    const own = aheadMessage('u-1', [file], 'And the cheapest one?', { selection: { preview: 'x', chars: 1, url: 'https://a.test/' } })
    const shown = withAhead([answer], [answer], { chatId: 'c1', message: own }, 'c1')
    expect(shown.map(m => m.id)).toEqual(['a1', 'u-1'])
    expect(shown[1]).toBe(own)
    expect(own.role).toBe('user')
    expect(own.parts).toEqual([file, { type: 'text', text: 'And the cheapest one?' }])
  })
  it('is one bubble, never two: once the live list holds the same id, the live message is the bubble', () => {
    const own = aheadMessage('u-1', [], 'Hello')
    const live = [answer, { ...own }]
    const shown = withAhead(live, live, { chatId: 'c1', message: own }, 'c1')
    expect(shown).toBe(live)
    expect(shown.filter(m => m.id === 'u-1')).toHaveLength(1)
  })
  it('is never shown in another chat, and nothing changes without one', () => {
    const own = aheadMessage('u-1', [], 'Hello')
    const list = [answer]
    expect(withAhead(list, list, { chatId: 'c1', message: own }, 'c2')).toBe(list)
    expect(withAhead(list, list, null, 'c1')).toBe(list)
  })
  it('ids are the panel\'s own and never repeat', () => {
    const ids = new Set(Array.from({ length: 500 }, () => aheadId()))
    expect(ids.size).toBe(500)
  })
  it('the send shows it BEFORE it waits for the last stream to close, sends that same message, and lets go of it when the live list holds it', () => {
    const src = readFileSync(path.resolve(__dirname, 'useAgentChat.ts'), 'utf8').replace(/\r/g, '')
    const put = src.indexOf('if (own) setAhead({ chatId, message: own })'), wait = src.indexOf('for (let i = 0; i < 40 && closing(); i++)'), sent = src.indexOf('if (own) await chatRef.current.sendMessage(own as')
    expect(put).toBeGreaterThan(0)
    expect(wait).toBeGreaterThan(put)
    expect(sent).toBeGreaterThan(wait)
    expect(src).toContain("const own = !edited && closing() ? aheadMessage(aheadId(), parts, body, metadata) : undefined") // not for an edit: its message replaces an older one
    expect(src).toContain('if (ahead && chat.messages.some(m => m.id === ahead.message.id)) setAhead(null)')
    expect(src).toContain('withAhead(withDeliveries(withoutCarriedParts(chat.messages), delivered), chat.messages, ahead, chatId)')
  })
})
