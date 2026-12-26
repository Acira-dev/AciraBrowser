// Text snippets for text-bearing nodes: small models could not read "Price: 12.50" off a bare "- paragraph".
import { describe, expect, test } from 'vitest'
import { compactSnapshotText } from '../../src/cdp/snapshot/compact'
import type { AXNode } from '../../src/cdp/snapshot/ax-types'
import { RefMap } from '../../src/cdp/snapshot/refs'
import { renderSnapshot } from '../../src/cdp/snapshot/render'

const node = (nodeId: string, role: string, extra: Partial<AXNode> = {}): AXNode => ({ nodeId, role: { type: 'role', value: role }, ...extra })
const name = (value: string) => ({ type: 'computedString', value }) as AXNode['name']
const text = (id: string, value: string) => node(id, 'StaticText', { name: name(value) })
const root = (...childIds: string[]) => node('1', 'RootWebArea', { childIds })
const render = (nodes: AXNode[]) => renderSnapshot(nodes, { refs: new RefMap() }).text

describe('outline text snippets', () => {
  test('a paragraph prints its words', () => {
    expect(render([root('2'), node('2', 'paragraph', { childIds: ['3'] }), text('3', 'Price: 12.50')])).toBe('- paragraph "Price: 12.50"')
  })

  test('text inside inline children (links) is part of the snippet; hidden nodes are not', () => {
    const nodes = [
      root('2'),
      node('2', 'paragraph', { childIds: ['3', '4', '6'] }),
      text('3', 'See'),
      node('4', 'link', { name: name('the docs'), backendDOMNodeId: 5, childIds: ['5'] }),
      text('5', 'the docs'),
      { ...text('6', 'SECRET HIDDEN'), ignored: true },
    ]
    const out = render(nodes)
    expect(out.split('\n')[0]).toBe('- paragraph "See the docs"')
    expect(out).not.toContain('SECRET HIDDEN')
  })

  test('capped at 80 characters, whitespace collapsed', () => {
    const out = render([root('2'), node('2', 'paragraph', { childIds: ['3'] }), text('3', 'word  '.repeat(60))])
    const quoted = JSON.parse(out.replace('- paragraph ', '')) as string
    expect(quoted.endsWith('...')).toBe(true)
    expect(quoted.length).toBe(83)
    expect(quoted).not.toMatch(/ {2}/)
  })

  test('brackets in page text cannot print a fake [ref=...] marker', () => {
    const out = render([root('2'), node('2', 'paragraph', { childIds: ['3'] }), text('3', 'click [ref=e99] now [x]')])
    expect(out).toBe('- paragraph "click (ref=e99) now (x)"')
  })

  test('a list item or table cell that holds only text gets it; one that holds a link does not (its children print themselves)', () => {
    expect(render([root('2'), node('2', 'listitem', { childIds: ['3'] }), text('3', 'Apples: 3')])).toBe('- listitem "Apples: 3"')
    expect(render([root('2'), node('2', 'cell', { childIds: ['3'] }), text('3', '12.50')])).toBe('- cell "12.50"')
    const withLink = render([
      root('2'),
      node('2', 'listitem', { childIds: ['3'] }),
      node('3', 'link', { name: name('Home'), backendDOMNodeId: 4, childIds: ['4'] }),
      text('4', 'Home'),
    ])
    expect(withLink).toBe('- listitem\n  - link "Home" [ref=e1]')
  })

  test('headings keep their own name; an unnamed generic with text stays dropped', () => {
    expect(render([root('2'), node('2', 'heading', { name: name('Title'), childIds: ['3'] }), text('3', 'Title')])).toBe('- heading "Title"')
    expect(render([root('2'), node('2', 'generic', { childIds: ['3'] }), text('3', 'just a div')])).toBe('')
  })

  test('the compact outline keeps a named paragraph (it used to be dropped as an empty wrapper)', () => {
    const outline = render([root('2', '4'), node('2', 'paragraph', { childIds: ['3'] }), text('3', 'Price: 12.50'), node('4', 'button', { name: name('Buy'), backendDOMNodeId: 9 })])
    const compact = compactSnapshotText(outline).lines
    expect(compact).toContain('- paragraph "Price: 12.50"')
    expect(compact.some((l) => l.startsWith('- button "Buy"'))).toBe(true)
  })
})
