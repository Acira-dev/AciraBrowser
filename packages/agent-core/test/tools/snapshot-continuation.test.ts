// SPDX-License-Identifier: AGPL-3.0-only
// Campaign final2 RS-2 (books.toscrape.com): the model opened a collapsed run of book articles and called its first item "the first book",
// although the first book was in the snapshot above it. An opened run now says it continues the list.
import { describe, expect, it } from 'vitest'
import { buildSnapshotView } from '../../src/cdp/snapshot/view'
import { presentContinuation } from '../../src/tools/snapshot-present'

const items = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => ['- article', `  - link "Book ${i + 1}" [ref=e${i + 1}]`, `  - paragraph "£${10 + i}.00"`]).flat()

function page() {
  const view = buildSnapshotView(['- heading "All products" [level=1]', ...items(40)].join('\n'), 'compact', 'https://books.example/')
  return { snapshotView: view, observer: { commits: view.seq } } as never
}

describe('opening a collapsed run', () => {
  it('labels the run as a continuation of the list, not its start', () => {
    const p = page() as { snapshotView: { handles: Map<string, unknown> } }
    const handle = [...p.snapshotView.handles.keys()][0]!
    const out = presentContinuation(p as never, { expand: handle })
    expect(out.text.split('\n')[0]).toBe(`[Opened collapsed run ${handle}: these items continue the list after the ones shown before them in the snapshot; they are not the start of the list.]`)
    expect(out.text).not.toMatch(/"Book 1"/) // the first items are in the snapshot, not in the run
  })

  it('a plain "more" continuation is unchanged', () => {
    const p = page() as { snapshotView: { cursor: { next: number; lines: string[] } } }
    p.snapshotView.cursor.next = 0
    const out = presentContinuation(p as never, { more: true })
    expect(out.text).not.toMatch(/Opened collapsed run/)
  })
})

describe('a long outline shown in parts', () => {
  it('says where a fact is found when it stops (campaign RS-4: the model summarised sections instead of finding the population)', () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `- paragraph "Section text number ${i} with enough words to cost tokens in the budget"`)
    const view = buildSnapshotView(lines.join('\n'), 'full', 'https://wiki.example/')
    const out = presentContinuation({ snapshotView: view, observer: { commits: view.seq } } as never, { more: true })
    expect(out.text).toMatch(/To find a fact \(a number, a date, a name\), grep with over:"content" searches all of the page's text at once/)
  })
})
