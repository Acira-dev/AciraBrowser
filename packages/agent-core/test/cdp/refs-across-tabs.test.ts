// SPDX-License-Identifier: AGPL-3.0-only
// R101 FIX-2: a ref belongs to the tab its snapshot was taken of. Every tab of a host numbers its refs from ONE counter, so `e1` of tab A does not exist on tab B and a ref used against the wrong
// tab (or with no tab id after the agent switched tabs) is refused as unknown instead of being re-bound to whatever element carries the same number on the other page.
import { describe, expect, test } from 'vitest'
import { PageSessions } from '../../src/cdp/page-sessions'
import { RefCounter, RefMap } from '../../src/cdp/snapshot/refs'
import { makeHost, tab } from '../tools/fakes'

describe('refs are unique across the tabs of a host', () => {
  test('two tabs snapshot with disjoint refs and a ref of tab A is unknown on tab B', async () => {
    const host = makeHost({ tabs: [tab('t1'), tab('t2')] })
    const sessions = new PageSessions(host)
    const a = await sessions.get('t1')
    const b = await sessions.get('t2')
    const sa = await a.observer.snapshot()
    const sb = await b.observer.snapshot()
    const refsA = [...sa.refs.byRef.keys()]
    const refsB = [...sb.refs.byRef.keys()]
    expect(refsA.length).toBeGreaterThan(0)
    expect(refsB.length).toBeGreaterThan(0)
    expect(refsB.filter((r) => refsA.includes(r))).toEqual([])
    await expect(b.observer.resolveRef(refsA[0])).rejects.toMatchObject({ code: 'stale_ref', message: expect.stringMatching(/only works on the tab/) })
    await expect(a.observer.resolveRef(refsB[0])).rejects.toMatchObject({ code: 'stale_ref' })
    sessions.dispose()
  })

  test('a lone tab still numbers from e1 (nothing changes for a one-tab task)', async () => {
    const host = makeHost({ tabs: [tab('t1')] })
    const sessions = new PageSessions(host)
    const snap = await (await sessions.get('t1')).observer.snapshot()
    expect(snap.text).toContain('[ref=e1]')
    sessions.dispose()
  })

  test('a RefMap with a shared counter draws every number (stable and fallback) from it; without one it numbers on its own', () => {
    const counter = new RefCounter()
    const x = new RefMap(counter)
    const y = new RefMap(counter)
    const node = (backendNodeId: number, documentId?: string) => ({ backendNodeId, role: 'button', name: 'b', ...(documentId ? { documentId } : {}) })
    expect([x.mint(node(1, 'd1')), y.mint(node(1, 'd2')), x.mint(node(2)), y.mint(node(2)), x.mint(node(3, 'd1'))]).toEqual(['e1', 'e2', 'e3', 'e4', 'e5'])
    const solo = new RefMap()
    expect([solo.mint(node(1, 'd')), solo.mint(node(2, 'd'))]).toEqual(['e1', 'e2'])
  })
})
