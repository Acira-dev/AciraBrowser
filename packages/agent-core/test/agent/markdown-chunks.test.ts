// SPDX-License-Identifier: AGPL-3.0-only
// BU6: case tables PORTED from browser-use 0.13.14 (MIT, Copyright 2024 Gregor Zunic):
//   tests/ci/test_markdown_chunking.py   (the 20 unit tests of the classes TestChunkMarkdown*: Basic 4, Headers 1, HeaderPreferred 2, CodeFence 2, Table 3, ListItems 1, StartFromChar 3, Overlap 2, Mixed 2)
//   tests/ci/test_markdown_extractor.py  (the 13 `_preprocess_markdown_content` tests; the percent-encoded-URL test is in the real-Chromium test, it needs the HTML -> markdown step)
// plus our own: the table-header rule at a NEW table, the block cap, and de-duplication / header carry through extractRows with a deterministic parser.
import { describe, expect, it } from 'vitest'
import { chunkMarkdownByStructure, preprocessMarkdown } from '../../src/agent/markdown-chunks'

const chunk = (content: string, max = 100_000, extra: { overlapLines?: number; startFromChar?: number; maxChunkBlocks?: number } = {}) => chunkMarkdownByStructure(content, { maxChunkChars: max, ...extra })

describe('chunkMarkdownByStructure (test_markdown_chunking.py)', () => {
  describe('Basic', () => {
    it('short content: one chunk', () => {
      const content = '# Hello\n\nSome short content.'
      const c = chunk(content)
      expect(c).toHaveLength(1)
      expect(c[0]!.content).toBe(content)
      expect(c[0]!.chunkIndex).toBe(0)
      expect(c[0]!.totalChunks).toBe(1)
      expect(c[0]!.hasMore).toBe(false)
    })
    it('empty content: one empty chunk', () => {
      const c = chunk('', 100)
      expect(c).toHaveLength(1)
      expect(c[0]!.content).toBe('')
      expect(c[0]!.hasMore).toBe(false)
    })
    it('offsets cover the whole content without gaps', () => {
      const content = '# Header\n\nParagraph one.\n\n# Header 2\n\nParagraph two.'
      const c = chunk(content, 20)
      for (let i = 1; i < c.length; i++) expect(c[i]!.charOffsetStart).toBe(c[i - 1]!.charOffsetEnd)
      expect(c[0]!.charOffsetStart).toBe(0)
      expect(c[c.length - 1]!.charOffsetEnd).toBe(content.length)
    })
    it.each(['# Header\n\nParagraph one.\n\n# Header 2\n\nParagraph two.\n', 'Hello\n', 'Hello\n\nWorld\n'])('the last offset is the length for content with a trailing newline: %j', (content) => {
      const c = chunk(content, 20)
      expect(c[c.length - 1]!.charOffsetEnd).toBe(content.length)
    })
  })

  describe('Headers', () => {
    it('splits at a header boundary', () => {
      const a = `# Section A\n\n${'x'.repeat(50)}`
      const b = `\n\n# Section B\n\n${'y'.repeat(50)}`
      const c = chunk(a + b, a.length + 5)
      expect(c.length).toBeGreaterThanOrEqual(2)
      expect(c[0]!.content).toContain('# Section A')
      expect(c[1]!.content).toContain('# Section B')
    })
  })

  describe('HeaderPreferred', () => {
    it('a header in the middle of an overflowing chunk starts the next chunk', () => {
      const content = `${'A'.repeat(600)}\n\n# Section B\n\n${'B'.repeat(100)}`
      const c = chunk(content, 700)
      expect(c.length).toBeGreaterThanOrEqual(2)
      expect(c[1]!.content.trimStart().startsWith('# Section B')).toBe(true)
      expect(c[0]!.content).not.toContain('# Section B')
    })
    it('does not split at a header that would leave a first part under half a chunk', () => {
      const content = `# Section A\n\n${'A'.repeat(30)}\n\n# Section B\n\n${'B'.repeat(600)}`
      const c = chunk(content, 700)
      expect(c[0]!.content).toContain('# Section A')
      expect(c[0]!.content).toContain('# Section B')
    })
  })

  describe('CodeFence', () => {
    it('a code fence is never split (soft limit)', () => {
      const code = `\`\`\`python\n${'x = 1\n'.repeat(100)}\`\`\``
      const c = chunk(`# Title\n\n${code}\n\n# Footer\n\nDone.`, 50)
      expect(c.filter((x) => x.content.includes('```python') && x.content.split('```python')[1]!.includes('```')).length).toBeGreaterThanOrEqual(1)
    })
    it('an unclosed fence is one block', () => {
      const c = chunk('# Title\n\n```python\nx = 1\ny = 2')
      expect(c).toHaveLength(1)
      expect(c[0]!.content).toContain('y = 2')
    })
  })

  describe('Table', () => {
    const table = (n: number, h = '| Col1 | Col2 |', row = (i: number) => `| r${i} | d${i} |`) => [h, '| --- | --- |', ...Array.from({ length: n }, (_, i) => row(i))].join('\n')
    it('never splits inside a row', () => {
      const c = chunk(`# Data\n\n${table(50, '| Name | Value |', (i) => `| item${i} | val${i} |`)}`, 200)
      for (const x of c) for (const line of x.content.split('\n')) if (line.trim().startsWith('|') && line.trim().endsWith('|')) expect(line.trim().split('|').length - 1).toBeGreaterThanOrEqual(3)
    })
    it('the second chunk carries the table header in its overlap', () => {
      const c = chunk(table(100), 300)
      expect(c.length).toBeGreaterThan(1)
      expect(c[1]!.overlapPrefix).toContain('| Col1 | Col2 |')
      expect(c[1]!.overlapPrefix).toContain('| --- | --- |')
    })
    it('the header is carried into EVERY continuation of a table of 3+ chunks', () => {
      const c = chunk(table(200, '| Col1 | Col2 |', (i) => `| row${i} | data${i} |`), 200)
      expect(c.length).toBeGreaterThanOrEqual(3)
      for (let i = 1; i < c.length; i++) {
        expect(c[i]!.overlapPrefix).toContain('| Col1 | Col2 |')
        expect(c[i]!.overlapPrefix).toContain('| --- | --- |')
      }
    })
  })

  describe('ListItems', () => {
    it('list items stay whole', () => {
      const items = Array.from({ length: 50 }, (_, i) => `- Item ${i} with some description text`).join('\n')
      for (const x of chunk(`# List\n\n${items}`, 200)) for (const line of x.content.split('\n')) if (line.trim().startsWith('- ')) expect(line).toContain('Item')
    })
  })

  describe('StartFromChar', () => {
    it('returns the chunk that contains the offset', () => {
      const a = '# A\n\nContent A here.'
      const content = `${a}\n\n# B\n\nContent B here.`
      const all = chunk(content, a.length + 5)
      expect(all.length).toBeGreaterThan(1)
      const filtered = chunk(content, a.length + 5, { startFromChar: all[1]!.charOffsetStart + 1 })
      expect(filtered.length).toBeGreaterThanOrEqual(1)
      expect(filtered[0]!.chunkIndex).toBe(all[1]!.chunkIndex)
    })
    it('past the end: no chunks', () => expect(chunk('# Hello\n\nWorld.', 100_000, { startFromChar: 99_999 })).toEqual([]))
    it('zero: all chunks', () => expect(chunk('# Hello\n\nWorld.', 100_000, { startFromChar: 0 })).toHaveLength(1))
  })

  describe('Overlap', () => {
    it('carries the last lines of the previous chunk', () => {
      // (the original joins with one newline: that is ONE paragraph block = one chunk, and its check is skipped; blank lines between make blocks)
      const content = Array.from({ length: 100 }, (_, i) => `Line ${i}`).join('\n\n')
      const c = chunk(content, 200, { overlapLines: 3 })
      expect(c.length).toBeGreaterThan(1)
      expect(c[1]!.overlapPrefix).not.toBe('')
      expect(c[1]!.overlapPrefix.split('\n').length).toBeLessThanOrEqual(5)
    })
    it('no overlap on the first chunk', () => expect(chunk('# A\n\nSome content.\n\n# B\n\nMore content.', 25)[0]!.overlapPrefix).toBe(''))
  })

  describe('Mixed', () => {
    it('paragraphs separated by a blank line are separate blocks', () => expect(chunk('First paragraph with text.\n\nSecond paragraph with more text.', 30).length).toBeGreaterThanOrEqual(2))
    it('one block bigger than the limit is allowed whole', () => {
      const c = chunk('x'.repeat(200), 50)
      expect(c).toHaveLength(1)
      expect(c[0]!.content).toBe('x'.repeat(200))
    })
  })

  describe('ACIRA additions', () => {
    it('a chunk that starts at a NEW table does not get the previous table header as its carried header', () => {
      const t1 = ['| A | B |', '| --- | --- |', ...Array.from({ length: 6 }, (_, i) => `| a${i} | b${i} |`)].join('\n')
      const t2 = ['| X | Y |', '| --- | --- |', ...Array.from({ length: 6 }, (_, i) => `| x${i} | y${i} |`)].join('\n')
      const c = chunk(`${t1}\n\nSome text between.\n\n${t2}`, 160)
      const withX = c.filter((x) => x.content.startsWith('| X | Y |'))
      for (const x of withX) expect(x.overlapPrefix).not.toContain('| A | B |')
      // every chunk that starts inside table 2 carries ITS header
      for (const x of c.filter((y) => /^\| x\d/.test(y.content))) expect(x.overlapPrefix).toContain('| X | Y |')
    })
    it('maxChunkBlocks caps the rows of one chunk', () => {
      const c = chunk(['| H |', '| --- |', ...Array.from({ length: 50 }, (_, i) => `| r${i} |`)].join('\n'), 100_000, { maxChunkBlocks: 10 })
      expect(c.length).toBeGreaterThanOrEqual(5)
      for (const x of c) expect(x.content.split('\n').filter((l) => /^\| r\d+ \|$/.test(l)).length).toBeLessThanOrEqual(10)
      // every row is in exactly one chunk, in order
      const rows = c.flatMap((x) => x.content.split('\n').filter((l) => /^\| r\d+ \|$/.test(l)))
      expect(rows).toEqual(Array.from({ length: 50 }, (_, i) => `| r${i} |`))
    })
  })
})

describe('preprocessMarkdown (test_markdown_extractor.py)', () => {
  const pre = (c: string, n?: number) => preprocessMarkdown(c, n)
  it('keeps short lines', () => {
    const lines = pre('# Items\na\nb\nc\nOK\nNo').content.split('\n')
    for (const x of ['a', 'b', 'c', 'OK', 'No']) expect(lines).toContain(x)
  })
  it('keeps single digit page numbers', () => {
    const lines = pre('Page navigation:\n1\n2\n3\n10').content.split('\n')
    for (const x of ['1', '2', '3', '10']) expect(lines).toContain(x)
  })
  it('keeps markdown list items with short content', () => {
    const f = pre('Shopping list:\n- a\n- b\n- OK\n- No').content
    for (const x of ['- a', '- b', '- OK', '- No']) expect(f).toContain(x)
  })
  it('keeps two-letter state codes', () => {
    const lines = pre('States:\nCA\nNY\nTX').content.split('\n')
    for (const x of ['CA', 'NY', 'TX']) expect(lines).toContain(x)
  })
  it('removes empty and whitespace-only lines', () => {
    for (const line of pre('Header\n\n   \n\nContent').content.split('\n')) expect(line.trim()).not.toBe('')
  })
  it('removes a JSON blob line over 100 characters', () => {
    const blob = `{"key": "${'x'.repeat(100)}"}`
    const f = pre(`Header\n${blob}\nFooter`).content
    expect(f).not.toContain(blob)
    expect(f).toContain('Header')
    expect(f).toContain('Footer')
  })
  it('keeps small JSON', () => {
    const small = '{"key": "value"}'
    expect(pre(`Header\n${small}\nFooter`).content).toContain(small)
  })
  it('squeezes 4+ newlines', () => expect(pre('Header\n\n\n\n\nFooter', 2).content.split('\n').filter((l) => l.trim())).toEqual(['Header', 'Footer']))
  it('reports the characters removed', () => expect(pre('Header\n\n\n\n\nFooter').charsFiltered).toBeGreaterThan(0))
  it('strips the result', () => {
    const f = pre('  \n\nContent\n\n  ').content
    expect(f.startsWith(' ') || f.startsWith('\n') || f.endsWith(' ') || f.endsWith('\n')).toBe(false)
  })
  it('keeps a long markdown link line (the JSON test must really parse)', () => {
    const link = '[Read the full quarterly earnings report for fiscal year 2025](https://example.com/investor-relations/reports/q4-2025-earnings-full.pdf)'
    expect(link.length).toBeGreaterThan(100)
    expect(pre(`Header\n${link}\nFooter`).content).toContain(link)
  })
  it('keeps a long clickable-image line (starts with [![)', () => {
    const line = '[![Product photo of the deluxe widget](https://cdn.example.com/images/products/deluxe-widget-hero.jpg)](https://example.com/products/deluxe-widget)'
    expect(line.length).toBeGreaterThan(100)
    expect(pre(`Intro\n${line}\nOutro`).content).toContain(line)
  })
  it('removes a long JSON array line', () => {
    const arr = `[${Array.from({ length: 10 }, (_, i) => `{"id": ${i}, "name": "item-${i}"}`).join(', ')}]`
    expect(arr.length).toBeGreaterThan(100)
    const f = pre(`Header\n${arr}\nFooter`).content
    expect(f).not.toContain(arr)
    expect(f).toContain('Header')
  })
})
