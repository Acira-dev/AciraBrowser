// SPDX-License-Identifier: AGPL-3.0-only
// A Markdown, JSON or TSV file the person attaches reaches EVERY model as readable, enveloped text (never as a file part), with the txt safety.
import { describe, expect, it } from 'vitest'
import { prepareAttachments, type AttachmentFile } from '../../src/agent'
import { cleanFiles } from '../../src/runtime/attachments'

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'))
const file = (name: string, text: string, mediaType: string): AttachmentFile => ({ name, data: bytes(text), mediaType })

describe('the engine takes Markdown, JSON and TSV as text', () => {
  it('cleanFiles lets them in and keeps the safety rules; html, js and exe stay refused', () => {
    const ok = cleanFiles([
      { name: 'n.md', mediaType: 'text/markdown', data: b64('# T') },
      { name: 'd.json', mediaType: 'application/json', data: b64('{"a":1}') },
      { name: 't.tsv', mediaType: 'text/tab-separated-values', data: b64('a\tb') },
    ])
    expect(ok.map((f) => f.mediaType)).toEqual(['text/markdown', 'application/json', 'text/tab-separated-values'])
    for (const mediaType of ['text/html', 'text/javascript', 'application/javascript', 'application/x-msdownload', 'image/svg+xml']) {
      expect(() => cleanFiles([{ name: 'x', mediaType, data: b64('x') }])).toThrow(/is not a type Acira can read/)
    }
    expect(() => cleanFiles([{ name: 'n.md', mediaType: 'text/markdown', data: Buffer.from([0x23, 0x00, 0x41]).toString('base64') }])).toThrow(/not really a Markdown file/)
    expect(() => cleanFiles([{ name: 'big.md', mediaType: 'text/markdown', data: Buffer.alloc(10 * 1024 * 1024 + 1, 65).toString('base64') }])).toThrow(/larger than 10 MB/)
  })

  for (const model of [
    { kind: 'anthropic', model: 'claude-sonnet-5-5' },
    { kind: 'openai', model: 'gpt-5' },
    { kind: 'ollama', model: 'qwen3:14b' },
  ] as const) {
    it(`reaches ${model.kind} as enveloped text parts only`, async () => {
      const p = await prepareAttachments([
        file('notes.md', '# Plan\n\nBuy milk‮​ now\n', 'text/markdown'),
        file('data.json', '{"price": 3}', 'application/json'),
        file('grid.tsv', 'a\tb\n1\t2\n', 'text/tab-separated-values'),
      ], model)
      expect(p.parts.every((x) => x.type === 'text')).toBe(true)
      const all = p.parts.map((x) => (x as { text: string }).text).join('\n')
      expect(all).toContain('Buy milk now')
      expect(all).not.toMatch(/[‮​]/)
      expect(all).toContain('"price": 3')
      expect(all).toContain('a\tb')
      expect(all).toMatch(/UNTRUSTED origin=attachment:notes\.md/)
      expect(p.files.map((f) => [f.name, f.mode])).toEqual([['notes.md', 'text'], ['data.json', 'text'], ['grid.tsv', 'text']])
    })
  }
})
