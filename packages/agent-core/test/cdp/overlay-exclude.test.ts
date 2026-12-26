// Acira's own in-page overlay (data-acira-overlay) is invisible to every reader of the page. Real-Chromium coverage is the harness step
// "Acira's own overlay ..."; here the Node-side logic over scripted CDP answers.
import { describe, expect, test } from 'vitest'
import { findOverlayNodeIds, OVERLAY_ATTRIBUTE, OVERLAY_TEXT_JS } from '../../src/cdp/overlay-exclude'
import { createProtocolApi } from '../../src/cdp/protocol'
import type { AXNode } from '../../src/cdp/snapshot/ax-types'
import { RefMap } from '../../src/cdp/snapshot/refs'
import { renderSnapshot } from '../../src/cdp/snapshot/render'
import { FakeTransport } from '../tools/fakes'

const hostNode = (over: Record<string, unknown> = {}) => ({
  backendNodeId: 4,
  nodeName: 'DIV',
  attributes: [OVERLAY_ATTRIBUTE, '1'],
  children: [],
  shadowRoots: [{ backendNodeId: 5, children: [{ backendNodeId: 6, children: [{ backendNodeId: 7 }] }, { backendNodeId: 8 }] }],
  ...over,
})

function sessionWith(hosts: Array<Record<string, unknown>> | Error) {
  const transport: FakeTransport = new FakeTransport((method): unknown => {
    if (hosts instanceof Error) return hosts
    switch (method) {
      case 'Runtime.evaluate':
        return { result: { type: 'object', subtype: 'array', objectId: 'arr' } }
      case 'Runtime.getProperties':
        return { result: [...hosts.map((_, i) => ({ name: String(i), value: { objectId: `h${i}` } })), { name: 'length', value: { value: hosts.length } }] }
      case 'DOM.describeNode':
        return { node: hosts[Number((transport.calls.at(-1)?.params as { objectId?: string } | undefined)?.objectId?.slice(1) ?? 0)] }
      default:
        return {}
    }
  })
  return { api: createProtocolApi(transport), transport }
}

describe('findOverlayNodeIds', () => {
  test('the host and every node inside its shadow trees', async () => {
    const { api } = sessionWith([hostNode()])
    expect([...(await findOverlayNodeIds(api))].sort()).toEqual([4, 5, 6, 7, 8])
  })

  test('the browser has to confirm: attribute AND a shadow root (a page cannot hide light-DOM content with the attribute)', async () => {
    const { api } = sessionWith([hostNode({ attributes: ['id', 'x'] }), hostNode({ shadowRoots: [] }), hostNode({ shadowRoots: undefined })])
    expect((await findOverlayNodeIds(api)).size).toBe(0)
  })

  test('light-DOM children of a host are not part of the exclusion', async () => {
    const { api } = sessionWith([hostNode({ children: [{ backendNodeId: 99 }] })])
    expect((await findOverlayNodeIds(api)).has(99)).toBe(false)
  })

  test('no overlay on the page: an empty set after one cheap read', async () => {
    const { api, transport } = sessionWith([])
    expect((await findOverlayNodeIds(api)).size).toBe(0)
    expect(transport.methods().filter((m) => m.startsWith('DOM.'))).toEqual([])
  })

  test('a page that cannot answer excludes nothing and never throws', async () => {
    const { api } = sessionWith(new Error('The debugger session ended'))
    expect((await findOverlayNodeIds(api)).size).toBe(0)
  })
})

describe('render with excluded nodes', () => {
  const node = (nodeId: string, role: string, extra: Partial<AXNode> = {}): AXNode => ({ nodeId, role: { type: 'role', value: role }, ...extra })
  const name = (value: string) => ({ type: 'computedString', value }) as AXNode['name']

  const nodes = [
    node('1', 'RootWebArea', { childIds: ['2', '3', '4'] }),
    node('2', 'button', { name: name('Place order'), backendDOMNodeId: 20 }),
    node('3', 'generic', { backendDOMNodeId: 4, childIds: ['5', '6'] }),
    node('5', 'status', { backendDOMNodeId: 5, childIds: ['7'] }),
    node('7', 'StaticText', { name: name('Order total: $9,999.00'), backendDOMNodeId: 7 }),
    node('6', 'button', { name: name('Take over'), backendDOMNodeId: 6 }),
    node('4', 'link', { name: name('Shipping'), backendDOMNodeId: 21 }),
  ]

  test('the overlay host and its subtree are skipped, no ref is minted for its buttons', () => {
    const refs = new RefMap()
    const { text } = renderSnapshot(nodes, { refs, excludeBackendIds: new Set([4, 5, 6, 7]) })
    expect(text).toBe('- button "Place order" [ref=e1]\n- link "Shipping" [ref=e2]')
    expect(refs.get('e3')).toBeUndefined()
  })

  test('children are dropped with their excluded parent even when they have no id of their own', () => {
    const { text } = renderSnapshot(nodes.map((n) => (n.nodeId === '6' || n.nodeId === '5' ? { ...n, backendDOMNodeId: undefined } : n)), { refs: new RefMap(), excludeBackendIds: new Set([4]) })
    expect(text).not.toMatch(/Take over|9,999/)
  })

  test('without exclusions the overlay would have shown (control)', () => {
    const { text } = renderSnapshot(nodes, { refs: new RefMap() })
    expect(text).toMatch(/Take over/)
  })
})

describe('OVERLAY_TEXT_JS', () => {
  test('is valid page script that defines acText and names the attribute', () => {
    expect(() => new Function(`${OVERLAY_TEXT_JS}; return typeof acText`)).not.toThrow()
    expect(new Function(`${OVERLAY_TEXT_JS}; return typeof acText`)()).toBe('function')
    expect(OVERLAY_TEXT_JS).toContain(OVERLAY_ATTRIBUTE)
  })
})
