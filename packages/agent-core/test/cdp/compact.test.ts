import { describe, expect, test } from 'vitest'
import { compactSnapshotText } from '../../src/cdp/snapshot/compact'
import {
  buildSnapshotView,
  clampBudget,
  DEFAULT_SNAPSHOT_TOKENS,
  estimateTokens,
  MAX_SNAPSHOT_TOKENS,
  MIN_SNAPSHOT_TOKENS,
  openHandle,
  takeChunk,
} from '../../src/cdp/snapshot/view'

const items = (n: number, role = 'listitem', depth = 1, base = 0): string[] =>
  Array.from({ length: n }, (_, i) => [
    `${'  '.repeat(depth)}- ${role}`,
    `${'  '.repeat(depth + 1)}- link "Item ${i + 1}" [ref=e${base + i + 1}]`,
  ]).flat()

const wiki = (): string =>
  [
    '- heading "Article" [level=1]',
    '- navigation "Contents"',
    '  - list',
    ...items(60, 'listitem', 2),
    '- paragraph',
    '  - link "Intro link" [ref=e900]',
    '- list',
    ...items(300, 'listitem', 1, 1000),
    '- button "Search" [ref=e901]',
  ].join('\n')

describe('compactSnapshotText', () => {
  test('short runs and meaningful lines are untouched', () => {
    const text = ['- heading "Shop" [level=1]', '- textbox "Email" [ref=e1]', '- button "Go" [ref=e2]'].join('\n')
    const r = compactSnapshotText(text)
    expect(r.lines).toEqual(text.split('\n'))
    expect(r.collapsed.size).toBe(0)
  })

  test('a long run of list items keeps the first 5 and collapses the rest behind a handle', () => {
    const text = ['- list', ...items(40, 'listitem', 1)].join('\n')
    const r = compactSnapshotText(text)
    const out = r.lines.join('\n')
    // wrappers (list, listitem) are hoisted away; the first five items' links remain
    for (let i = 1; i <= 5; i++) expect(out).toContain(`link "Item ${i}" [ref=e${i}]`)
    expect(out).not.toContain('Item 6"')
    expect(out).toMatch(/- \.\.\. 35 more listitem collapsed \(items 6-40 of 40, 70 nodes, 35 with refs\) \[expand=c1\]/)
    // every item carries its position (campaign RS-2: "the first book" was taken from the opened rest of the list)
    expect(out).toContain('link "Item 1" [ref=e1] (item 1 of 40)')
    const hidden = r.collapsed.get('c1') as string[]
    expect(hidden).toHaveLength(35)
    expect(hidden[0]).toBe('- link "Item 6" [ref=e6] (item 6 of 40)')
    expect(hidden[34]).toBe('- link "Item 40" [ref=e40] (item 40 of 40)')
  })

  test('exactly the limit is not collapsed; one over is', () => {
    expect(compactSnapshotText(['- list', ...items(10)].join('\n')).collapsed.size).toBe(0)
    expect(compactSnapshotText(['- list', ...items(11)].join('\n')).collapsed.size).toBe(1)
  })

  test('refs are never renumbered or lost from the output of kept lines', () => {
    const r = compactSnapshotText(wiki())
    const refs = r.lines.join('\n').match(/\[ref=e\d+\]/g) ?? []
    expect(refs).toContain('[ref=e900]')
    expect(refs).toContain('[ref=e901]')
    expect(new Set(refs).size).toBe(refs.length)
  })

  test('wrappers without name/ref are dropped and their children hoisted; named/ref wrappers stay', () => {
    const text = [
      '- generic',
      '  - group',
      '    - button "A" [ref=e1]',
      '- group "Billing address"',
      '  - textbox "Street" [ref=e2]',
      '- generic [ref=e3] [cursor=pointer]',
      '- LabelText',
      '  - textbox "Name" [ref=e4]',
      '- ListMarker "1."',
      '- image',
      '- image "Logo"',
    ].join('\n')
    expect(compactSnapshotText(text).lines).toEqual([
      '- button "A" [ref=e1]',
      '- group "Billing address"',
      '  - textbox "Street" [ref=e2]',
      '- generic [ref=e3] [cursor=pointer]',
      '- textbox "Name" [ref=e4]',
      '- image "Logo"',
    ])
  })

  test('heterogeneous containers (forms) are never run-collapsed', () => {
    const fields = Array.from({ length: 30 }, (_, i) => (i % 2 ? `  - textbox "F${i}" [ref=e${i}]` : `  - combobox "F${i}" [ref=e${i}]`))
    const r = compactSnapshotText(['- form "Big form"', ...fields].join('\n'))
    expect(r.collapsed.size).toBe(0)
    expect(r.lines).toHaveLength(31)
  })

  test('a big page shrinks a lot', () => {
    const text = wiki()
    const r = compactSnapshotText(text)
    expect(estimateTokens(r.lines.join('\n'))).toBeLessThan(estimateTokens(text) / 5)
    expect(r.stats.collapsedRuns).toBe(2)
  })

  test('table rows collapse and cells hoist', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ['  - row', `    - cell`, `      - link "R${i}" [ref=e${i}]`]).flat()
    const r = compactSnapshotText(['- table', ...rows].join('\n'))
    expect(r.collapsed.size).toBe(1)
    expect(r.lines.filter((l) => l.includes('link "R')).length).toBe(5)
    expect(r.lines.some((l) => /20 more row collapsed/.test(l))).toBe(true)
  })

  test('nested runs get distinct handles in document order', () => {
    const text = ['- list', ...items(20, 'listitem', 1), '- list', ...items(20, 'listitem', 1).map((l, i) => l.replace(/e(\d+)/, (_, n) => `e${Number(n) + 100}`))].join('\n')
    const r = compactSnapshotText(text)
    expect([...r.collapsed.keys()]).toEqual(['c1', 'c2'])
  })
})

describe('snapshot view paging', () => {
  test('budget clamps', () => {
    expect(clampBudget(undefined)).toBe(DEFAULT_SNAPSHOT_TOKENS)
    expect(clampBudget(10)).toBe(MIN_SNAPSHOT_TOKENS)
    expect(clampBudget(10_000_000)).toBe(MAX_SNAPSHOT_TOKENS)
    expect(clampBudget(5000)).toBe(5000)
  })

  test('first chunk fits the budget; more continues; the chunks cover every line exactly once', () => {
    const text = Array.from({ length: 2000 }, (_, i) => `- button "Button number ${i}" [ref=e${i + 1}]`).join('\n')
    const view = buildSnapshotView(text, 'full', 'https://a.test/')
    const seen: string[] = []
    let guard = 0
    while (guard++ < 50) {
      const chunk = takeChunk(view, 3000)
      expect(chunk.shownTokens).toBeLessThanOrEqual(3000)
      seen.push(...chunk.text.split('\n').filter((l) => l.startsWith('- button')))
      if (chunk.done) break
      expect(chunk.text).toMatch(/Call snapshot with more:true/)
    }
    expect(seen).toHaveLength(2000)
    expect(new Set(seen).size).toBe(2000)
  })

  test('at least one line is returned even when a single line exceeds the budget', () => {
    const view = buildSnapshotView(`- button "${'x'.repeat(5000)}" [ref=e1]\n- button "b" [ref=e2]`, 'full', 'u')
    const chunk = takeChunk(view, 1000)
    expect(chunk.from).toBe(1)
    expect(chunk.to).toBe(1)
    expect(chunk.done).toBe(false)
  })

  test('compact view reports fewer tokens than full and exposes expand handles', () => {
    const text = wiki()
    const view = buildSnapshotView(text, 'compact', 'u')
    expect(view.compactTokens).toBeLessThan(view.fullTokens / 5)
    expect(view.handles.size).toBe(2)
    const first = takeChunk(view, 8000)
    expect(first.done).toBe(true)
    expect(first.text).toMatch(/\[expand=c1\]/)
    expect(first.text).toMatch(/snapshot with expand:"cN"/)

    expect(openHandle(view, 'c2')).toBe(true)
    const run = takeChunk(view, 1000)
    expect(run.text).toContain('Item 6')
    expect(openHandle(view, 'c99')).toBe(false)
  })

  test('full mode keeps every node', () => {
    const text = wiki()
    const view = buildSnapshotView(text, 'full', 'u')
    expect(view.cursor.lines.join('\n')).toBe(text)
    expect(view.handles.size).toBe(0)
  })

  test('empty page', () => {
    expect(takeChunk(buildSnapshotView('', 'compact', 'u'), 1000).text).toBe('(empty page)')
  })
})

describe('prose pages (Wikipedia-like)', () => {
  const para = (n: number, base: number): string[] => [
    '- paragraph',
    ...Array.from({ length: n }, (_, i) => `  - link "Topic ${base + i}" [ref=e${base + i}]`),
  ]

  test('citation markers like [12] and [a] are dropped (grep over the full snapshot still finds them)', () => {
    const text = ['- paragraph', '  - link "Alan Turing" [ref=e1]', '  - superscript', '    - link "[1]" [ref=e2]', '  - link "[citation needed]" [ref=e3]', '  - link "Bletchley Park" [ref=e4]'].join('\n')
    expect(compactSnapshotText(text).lines).toEqual(['- link "Alan Turing" [ref=e1]', '- link "Bletchley Park" [ref=e4]'])
  })

  test('links of consecutive paragraphs form one run: a section shows 5 and collapses the rest', () => {
    const text = ['- heading "History" [level=2]', ...para(4, 1), ...para(4, 10), ...para(4, 20), '- heading "Legacy" [level=2]', ...para(3, 100)].join('\n')
    const r = compactSnapshotText(text)
    const out = r.lines.join('\n')
    expect(out).toContain('link "Topic 1" [ref=e1]')
    expect(out).toContain('link "Topic 4" [ref=e4]')
    expect(out).toContain('link "Topic 10" [ref=e10]') // 5th of the merged run
    expect(out).not.toContain('Topic 11"')
    expect(out).toMatch(/- \.\.\. 7 more link collapsed \(7 nodes, 7 with refs\) \[expand=c1\]/) // links in prose are not numbered
    // the next heading starts a fresh run, untouched
    expect(out).toContain('link "Topic 100" [ref=e100]')
    expect(r.collapsed.get('c1')?.[0]).toBe('- link "Topic 11" [ref=e11]')
  })

  test('superscript/subscript wrappers are hoisted', () => {
    expect(compactSnapshotText(['- superscript', '  - button "Footnote" [ref=e1]'].join('\n')).lines).toEqual(['- button "Footnote" [ref=e1]'])
  })
})

describe('positions in long runs (campaign RS-2: "the first book" taken from the opened rest of the list)', () => {
  const articles = (n: number) => Array.from({ length: n }, (_, i) => [`- article`, `  - link "Book ${i + 1}" [ref=e${i + 1}]`, `  - paragraph "£${10 + i}.00"`]).flat()
  test('visible articles say they are items 1-5 of N, the marker names the rest, opened items keep their own positions', () => {
    const r = compactSnapshotText(['- heading "All products" [level=1]', ...articles(20)].join('\n'))
    const out = r.lines.join('\n')
    expect(out).toContain('- article (item 1 of 20)')
    expect(out).toContain('- article (item 5 of 20)')
    expect(out).toMatch(/- \.\.\. 15 more article collapsed \(items 6-20 of 20, /)
    const opened = r.collapsed.get('c1') as string[]
    expect(opened[0]).toBe('- article (item 6 of 20)')
    expect(opened[1]).toBe('  - link "Book 6" [ref=e6]')
  })
  test('table rows are not numbered (a row is not one entity: Hacker News uses three rows per story)', () => {
    const rows = Array.from({ length: 30 }, (_, i) => [`- row`, `  - cell "${i + 1}."`, `  - link "Story ${i + 1}" [ref=e${i + 1}]`]).flat()
    const r = compactSnapshotText(['- table', ...rows.map((l) => '  ' + l)].join('\n'))
    expect(r.lines.join('\n')).not.toMatch(/\(item \d+ of/)
  })
})
