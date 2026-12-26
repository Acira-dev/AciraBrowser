// SPDX-License-Identifier: AGPL-3.0-only
// SMOOTH-LIST row 20 (13 Dec 2026): the connection's KIND label never speaks as the AI ("What should Any OpenAI-compatible address do?"); the address it talks to, or "your AI", does.
import { describe, expect, it } from 'vitest'
import { fallbackAiName, isKindLabel, shortAiName } from './aiIdentity'

describe('the AI is never named by its connection kind', () => {
  it('recognises the kind labels, not a person\'s own names', () => {
    for (const k of ['Any OpenAI-compatible address', 'Any OpenAI-compatible address (with headers) (API key)', 'Custom (OpenAI-compatible)', 'OpenAI-compatible']) expect(isKindLabel(k), k).toBe(true)
    for (const n of ['Claude', 'ChatGPT', 'Ollama on my PC', 'My OpenAI key', 'Qwen3 8B']) expect(isKindLabel(n), n).toBe(false)
    expect(isKindLabel(shortAiName('Any OpenAI-compatible address (with headers) (API key)'))).toBe(true)
  })
  it('falls back to the host of the address, else "your AI"; no "(API key)"', () => {
    expect(fallbackAiName('http://127.0.0.1:1234/v1', 'your AI')).toBe('127.0.0.1')
    expect(fallbackAiName(undefined, 'your AI')).toBe('your AI')
    expect(fallbackAiName('not a url', 'your AI')).toBe('your AI')
  })
})
