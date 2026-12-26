import { describe, expect, test } from 'vitest'
import type { AXNode } from '../../src/cdp/snapshot/ax-types'
import { RefMap } from '../../src/cdp/snapshot/refs'
import { renderSnapshot } from '../../src/cdp/snapshot/render'

const node = (nodeId: string, role: string, extra: Partial<AXNode> = {}): AXNode => ({
  nodeId,
  role: { type: 'role', value: role },
  ...extra,
})
const name = (value: string) => ({ type: 'computedString', value }) as AXNode['name']

describe('Acira render additions', () => {
  test('live regions show their message text so diffs surface page feedback', () => {
    const nodes = [
      node('1', 'RootWebArea', { childIds: ['2'] }),
      node('2', 'status', { childIds: ['3'] }),
      node('3', 'StaticText', { name: name('Added to cart') }),
    ]
    const { text } = renderSnapshot(nodes, { refs: new RefMap() })
    expect(text).toBe('- status "Added to cart"')
  })

  test('alert text is whitespace-collapsed and capped', () => {
    const long = 'x '.repeat(300)
    const nodes = [
      node('1', 'RootWebArea', { childIds: ['2'] }),
      node('2', 'alert', { childIds: ['3', '4'] }),
      node('3', 'StaticText', { name: name('Invalid   email') }),
      node('4', 'StaticText', { name: name(long) }),
    ]
    const { text } = renderSnapshot(nodes, { refs: new RefMap() })
    expect(text.startsWith('- alert "Invalid email x x')).toBe(true)
    expect(text.endsWith('..."')).toBe(true)
  })

  test('cursor:pointer generics take their child text as a name', () => {
    const nodes = [
      node('1', 'RootWebArea', { childIds: ['2'] }),
      node('2', 'generic', { backendDOMNodeId: 7, childIds: ['3'] }),
      node('3', 'StaticText', { name: name('Pointer div') }),
    ]
    const { text } = renderSnapshot(nodes, {
      refs: new RefMap(),
      cursorHits: new Map([[7, ['cursor:pointer']]]),
    })
    expect(text).toBe('- generic "Pointer div" [ref=e1] [cursor=pointer]')
  })

  test('plain unnamed generics stay dropped', () => {
    const nodes = [
      node('1', 'RootWebArea', { childIds: ['2'] }),
      node('2', 'generic', { backendDOMNodeId: 7, childIds: ['3'] }),
      node('3', 'StaticText', { name: name('layout wrapper text') }),
    ]
    expect(renderSnapshot(nodes, { refs: new RefMap() }).text).toBe('')
  })

  test('ref numbers keep increasing across documents (old refs must not be re-bound)', () => {
    const first = new RefMap()
    first.mint({ backendNodeId: 1, role: 'button', name: 'A', documentId: 'd1' })
    first.mint({ backendNodeId: 2, role: 'button', name: 'B', documentId: 'd1' })
    const next = new RefMap()
    next.continueNumberingFrom(first)
    expect(next.mint({ backendNodeId: 9, role: 'button', name: 'C', documentId: 'd2' })).toBe('e3')
    expect(next.get('e1')).toBeUndefined()
  })

  test('refs carry the documentId they were minted in', () => {
    const refs = new RefMap()
    const ref = refs.mint({ backendNodeId: 1, role: 'button', name: 'A', documentId: 'f:l', frameId: 'f' })
    expect(refs.get(ref)).toMatchObject({ documentId: 'f:l', frameId: 'f' })
  })
})
