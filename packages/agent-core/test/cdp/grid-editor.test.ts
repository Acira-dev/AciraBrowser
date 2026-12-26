// SHEETS1: the pure parts of the grid editor support (cdp/grid-editor.ts): cell references, tab-separated / comma-separated text, comparing what was written with what the grid shows, and the shell's guarded
// clipboard lending (desktop/agent/clipboard-guard.cjs createClipboardBorrow: the person's clipboard is back exactly as it was).
import { createRequire } from 'node:module'
import { describe, expect, test } from 'vitest'
import {
  blockRange,
  cellRef,
  colIndex,
  colLetters,
  compareCell,
  compareFormulaBar,
  diffGrid,
  sampleOf,
  encodeTsv,
  parseCell,
  parseCsv,
  parseRange,
  parseTsv,
  rangeRef,
  trimGrid,
} from '../../src/cdp/grid-editor'

const nodeRequire = createRequire(import.meta.url)
const { createClipboardBorrow } = nodeRequire('../../../../desktop/agent/clipboard-guard.cjs') as {
  createClipboardBorrow(o: { clipboard: unknown; ClipboardItem: unknown }): (opts: { write?: string; read?: boolean }, fn: () => Promise<unknown>) => Promise<{ ok: boolean; value?: unknown; text?: string; restored?: boolean; refused?: string }>
}

describe('cell references and ranges', () => {
  test('letters <-> index, A1 parsing, ranges', () => {
    expect(colLetters(0)).toBe('A')
    expect(colLetters(25)).toBe('Z')
    expect(colLetters(26)).toBe('AA')
    expect(colIndex('AB')).toBe(27)
    expect(parseCell('b2')).toEqual({ col: 1, row: 1 })
    expect(parseCell('$C$7')).toEqual({ col: 2, row: 6 })
    expect(parseCell('A0')).toBeUndefined()
    expect(parseCell('hello')).toBeUndefined()
    expect(parseRange('C7:A1')).toEqual({ from: { col: 0, row: 0 }, to: { col: 2, row: 6 } })
    expect(parseRange('Sheet1!A1:C7')).toEqual({ from: { col: 0, row: 0 }, to: { col: 2, row: 6 } })
    expect(rangeRef(parseRange('b2')!)).toBe('B2')
    expect(rangeRef(blockRange({ col: 0, row: 0 }, [['a', 'b', 'c'], ['d']]))).toBe('A1:C2')
    expect(cellRef({ col: 27, row: 9 })).toBe('AB10')
  })
})

describe('tab-separated and comma-separated text', () => {
  test('encode quotes only what needs it, parse reads it back (quotes, tabs and line breaks inside a cell)', () => {
    const rows = [['Date', 'Item', 'Amount'], ['2026-11-02', 'Printer, "paper"', '24.50'], ['a\tb', 'line1\nline2', '']]
    const text = encodeTsv(rows)
    expect(text.split('\n')[0]).toBe('Date\tItem\tAmount')
    expect(parseTsv(text)).toEqual(rows)
  })
  test('csv: quoted commas, CRLF, trailing line break', () => {
    expect(parseCsv('name,company,city\r\nRiley Test,"Example Trading, Ltd",Paris\r\n')).toEqual([['name', 'company', 'city'], ['Riley Test', 'Example Trading, Ltd', 'Paris']])
    expect(parseCsv('')).toEqual([])
  })
  test('trimGrid drops trailing empty cells and rows', () => {
    expect(trimGrid([['a', '', ''], ['', '', ''], ['', '', '']])).toEqual([['a']])
  })
})

describe('compare what was written with what the grid shows', () => {
  test('numbers, dates in another format, text', () => {
    expect(compareCell('24.50', '24.5')).toBe('same')
    expect(compareCell('1234.5', '$1,234.50')).toBe('same')
    expect(compareCell('2026-11-02', '11/2/2026')).toBe('same')
    expect(compareCell('2026-11-02', '2/11/2026')).toBe('same') // day first
    expect(compareCell('Taxi', 'Taxi ')).toBe('same')
    expect(compareCell('Taxi', 'Cab')).toBe('differs')
    expect(compareCell('6.25', '6.52')).toBe('differs')
  })
  test('a formula must show as a value: its own text, an error or nothing is a difference', () => {
    expect(compareCell('=SUM(C2:C7)', '85')).toBe('formula_ok')
    expect(compareCell('=SUM(C2:C7)', '=SUM(C2:C7)')).toBe('formula_as_text')
    expect(compareCell('=SUM(C2:C7)', '#NAME?')).toBe('formula_error')
    expect(compareCell('=SUM(C2:C7)', '')).toBe('differs')
  })
  test('read through the formula bar (no clipboard): a formula is judged as a formula, not as a value; an apostrophe is text', () => {
    expect(compareFormulaBar('=SUM(C2:C7)', '=SUM(C2:C7)')).toBe('formula_ok')
    expect(compareFormulaBar('=SUM(C2:C7)', '=sum( C2:C7 )')).toBe('formula_ok')
    expect(compareFormulaBar('=SUM(C2:C7)', "'=SUM(C2:C7)")).toBe('formula_as_text')
    expect(compareFormulaBar('=SUM(C2:C7)', '85')).toBe('differs') // a value in the bar: the cell does not hold the formula
    expect(compareFormulaBar('=SUM(C2:C7)', '')).toBe('differs')
    expect(compareFormulaBar('24.50', '24.5')).toBe('same')
    const d = diffGrid({ col: 0, row: 0 }, [['1', '=A1+A1']], [['1', '=A1+A1']], 'formulas')
    expect(d.differs).toEqual([])
    expect(d.same).toBe(2)
    // the same formula bar text read as VALUES is the old "kept as text" finding: that is why the walk cannot be compared as values
    expect(diffGrid({ col: 0, row: 0 }, [['=A1+A1']], [['=A1+A1']], 'values').differs[0]?.why).toBe('formula_as_text')
  })
  test('diffGrid with a sample only compares those cells', () => {
    const d = diffGrid({ col: 0, row: 0 }, [['a', 'b'], ['c', 'd']], [['a', 'X'], ['c', 'Y']], 'values', new Set(['0,0', '1,0']))
    expect(d.differs).toEqual([])
    expect(d.checked).toBe(2)
  })
  test('sampleOf: first row, last row, last cell, a middle row and every formula, capped', () => {
    const rows = Array.from({ length: 50 }, (_, r) => Array.from({ length: 5 }, (_, c) => (r === 49 && c === 4 ? '=SUM(A1:A49)' : `v${r}${c}`)))
    const s = sampleOf(rows)
    expect(s.has('0,0') && s.has('0,4') && s.has('49,0') && s.has('49,4') && s.has('24,0')).toBe(true)
    expect(s.size).toBeLessThanOrEqual(20)
  })
  test('diffGrid reports exactly the cells that differ, with their addresses, and which cells hold formulas', () => {
    const expected = [['Date', 'Item', 'Amount'], ['2026-11-02', 'Paper', '24.50'], ['', 'Total', '=SUM(C2:C2)']]
    const shown = [['Date', 'Item', 'Amount'], ['11/2/2026', 'Pen', '24.5'], ['', 'Total', '24.5']]
    const d = diffGrid({ col: 0, row: 0 }, expected, shown)
    expect(d.differs).toEqual([{ cell: 'B2', expected: 'Paper', actual: 'Pen', why: 'differs' }])
    expect(d.formulas).toEqual(['C3'])
    expect(d.same).toBe(8)
    // a block that starts below and to the right keeps its own addresses
    expect(diffGrid({ col: 1, row: 4 }, [['x']], [['y']]).differs[0]!.cell).toBe('B5')
  })
})

// ---- the shell's clipboard lending, with a clipboard that keeps several formats ------------------------------------------------------------------------------------------

class FakeItem {
  constructor(public readonly entry: Record<string, Blob>) {}
}
class FakeClipboard {
  formats = new Map<string, Blob>()
  async read(): Promise<Array<{ types: string[]; getType(t: string): Promise<Blob> }>> {
    if (this.formats.size === 0) return []
    const m = new Map(this.formats)
    return [{ types: [...m.keys()], getType: async (t) => m.get(t)! }]
  }
  async readText(): Promise<string> {
    const b = this.formats.get('text/plain')
    return b ? await b.text() : ''
  }
  async writeText(t: string): Promise<void> {
    this.formats = new Map([['text/plain', new Blob([t], { type: 'text/plain' })]])
  }
  async write(items: FakeItem[]): Promise<void> {
    this.formats = new Map(Object.entries(items[0]?.entry ?? {}))
  }
  async clear(): Promise<void> {
    this.formats = new Map()
  }
  async dump(): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    for (const [k, v] of this.formats) out[k] = typeof (v as Blob).arrayBuffer === 'function' ? Buffer.from(await v.arrayBuffer()).toString('hex') : JSON.stringify(v)
    return out
  }
}
const person = (): FakeClipboard => {
  const c = new FakeClipboard()
  c.formats.set('text/plain', new Blob(['the person copied this'], { type: 'text/plain' }))
  c.formats.set('text/html', new Blob(['<b>the person</b> copied this'], { type: 'text/html' }))
  c.formats.set('image/png', new Blob([new Uint8Array([137, 80, 78, 71, 0, 1, 2, 3, 255])], { type: 'image/png' }))
  return c
}

describe('clipboard lending (createClipboardBorrow)', () => {
  test('a link on the clipboard (the "bookmark" format: a title and an address, not a Blob) is kept and put back as itself; the real run was refused for it', async () => {
    const clip = person()
    clip.formats.set('electron application/bookmark', { title: 'Docs', url: 'https://example.test/a?b=1' } as unknown as Blob)
    const before = await clip.dump()
    class LinkItem extends FakeItem {}
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: LinkItem })
    const r = await borrow({ write: 'a	b' }, async () => 'pasted')
    expect(r).toMatchObject({ ok: true, value: 'pasted', restored: true })
    expect(await clip.dump()).toEqual(before)
  })
  test('a clipboard that is read half-way (a format whose read fails) is refused, not restored from its text alone', async () => {
    const clip = person()
    const realRead = clip.read.bind(clip)
    clip.read = async () => {
      const items = await realRead()
      return items.map((i) => ({ types: i.types, getType: async (t: string) => (t === 'image/png' ? Promise.reject(new Error('unreadable')) : i.getType(t)) }))
    }
    const before = await clip.dump()
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: FakeItem })
    expect(await borrow({ write: 'temp' }, async () => 1)).toMatchObject({ ok: false, refused: 'unrestorable' })
    expect(await clip.dump()).toEqual(before)
  })
  test('a link that does not come back as it was is reported as not restored (the title / address are compared)', async () => {
    const clip = person()
    clip.formats.set('electron application/bookmark', { title: 'Docs', url: 'https://example.test/' } as unknown as Blob)
    class LossyItem extends FakeItem {
      constructor(entry: Record<string, Blob>) {
        super(Object.fromEntries(Object.entries(entry).map(([k, v]) => [k, k === 'electron application/bookmark' ? ({ title: 'Docs', url: 'https://other.test/' } as unknown as Blob) : v])))
      }
    }
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: LossyItem })
    expect(await borrow({ write: 'a' }, async () => 1)).toMatchObject({ ok: true, restored: false })
  })
  test('a paste: the text is on the clipboard during the burst, the person\'s clipboard is back byte for byte in every format afterwards', async () => {
    const clip = person()
    const before = await clip.dump()
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: FakeItem })
    let during = ''
    const r = await borrow({ write: 'a\tb\n1\t2' }, async () => {
      during = await clip.readText()
      return 'pasted'
    })
    expect(r).toMatchObject({ ok: true, value: 'pasted', restored: true })
    expect(during).toBe('a\tb\n1\t2')
    expect(await clip.dump()).toEqual(before)
  })
  test('a copy: what the burst copied is returned, then the person\'s clipboard is back', async () => {
    const clip = person()
    const before = await clip.dump()
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: FakeItem })
    const r = await borrow({ read: true }, async () => {
      expect(await clip.readText()).toBe('') // cleared first: a copy that did not happen cannot be mistaken for the person's text
      await clip.writeText('x\ty\n1\t2')
    })
    expect(r).toMatchObject({ ok: true, text: 'x\ty\n1\t2', restored: true })
    expect(await clip.dump()).toEqual(before)
  })
  test('the clipboard is restored when the burst throws (Stop, a lost tab)', async () => {
    const clip = person()
    const before = await clip.dump()
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: FakeItem })
    await expect(borrow({ write: 'temp' }, async () => { throw new Error('stopped') })).rejects.toThrow('stopped')
    expect(await clip.dump()).toEqual(before)
  })
  test('an empty clipboard is back empty', async () => {
    const clip = new FakeClipboard()
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: FakeItem })
    const r = await borrow({ write: 'temp' }, async () => 1)
    expect(r.ok).toBe(true)
    expect(clip.formats.size).toBe(0)
  })
  test('a clipboard that cannot be put back exactly is never touched; one burst at a time', async () => {
    const clip = person()
    clip.formats.set('electron application/osclipboard;format="CF_PRIVATE"', new Blob(['x'])) // a raw system format: no documented way to write it back
    const borrow = createClipboardBorrow({ clipboard: clip, ClipboardItem: FakeItem })
    const kept = await clip.dump()
    expect(await borrow({ write: 'temp' }, async () => 1)).toEqual({ ok: false, refused: 'unrestorable', detail: 'electron application/osclipboard;format="CF_PRIVATE"' }) // the NAME of the format is reported, never its content
    expect(await clip.dump()).toEqual(kept)
    const clip2 = person()
    const b2 = createClipboardBorrow({ clipboard: clip2, ClipboardItem: FakeItem })
    let second: unknown
    await b2({ write: 'one' }, async () => {
      second = await b2({ write: 'two' }, async () => 2)
    })
    expect(second).toEqual({ ok: false, refused: 'busy' })
  })
})
