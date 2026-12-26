import { afterEach, describe, expect, test } from 'vitest'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import { createBrowserTools } from '../../src/tools'
import { isEmptyOutline, readWhenRendered } from '../../src/tools/ready-read'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const tool = (name: string) => createBrowserTools().find((t) => t.name === name)!
const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

/** A page whose accessibility tree is empty for the first `emptyReads` captures (the new document has not rendered yet). */
function lateRenderingPage(emptyReads: number, url = 'https://example.com/') {
  const counters = { captures: 0 }
  const transport = new FakeTransport(
    pageResponder((method) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'L1', url } } }
      if (method === 'Accessibility.getFullAXTree') {
        counters.captures++
        if (counters.captures <= emptyReads) return { nodes: [{ nodeId: '1', role: { type: 'role', value: 'RootWebArea' } }] }
      }
      return undefined
    }),
  )
  const host = makeHost({ tabs: [tab('t1', { url })], acquire: () => transport })
  hosts.push(host)
  return { host, counters }
}

describe('readWhenRendered: no "(empty page)" right after a navigation', () => {
  test('isEmptyOutline', () => {
    expect(isEmptyOutline('')).toBe(true)
    expect(isEmptyOutline('  \n')).toBe(true)
    expect(isEmptyOutline('(empty page)')).toBe(true)
    expect(isEmptyOutline('- button "Go"')).toBe(false)
  })

  test('the snapshot tool waits for the new document and returns its outline', async () => {
    const { host, counters } = lateRenderingPage(2)
    const ctx = makeCtx(host, ['t1'])
    const snap = tool('snapshot')
    const r = await snap.run(ctx, snap.inputSchema.parse({ tab: 't1' }), await snap.facts(ctx, { tab: 't1' }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect((r.data as { text: string }).text).toContain('Buy now')
    expect(counters.captures).toBeGreaterThanOrEqual(3)
  })

  test('an about:blank page is not waited for', async () => {
    const { host, counters } = lateRenderingPage(99, 'about:blank')
    const page = await pageSessionsFor(host).get('t1')
    const t0 = Date.now()
    const out = await readWhenRendered(page, () => page.observer.snapshot(), { expectContent: true })
    expect(out.text).toBe('')
    expect(counters.captures).toBe(1)
    expect(Date.now() - t0).toBeLessThan(1_000)
  })

  test('without expectContent an empty read is returned as is (an in-page diff with nothing new)', async () => {
    const { host, counters } = lateRenderingPage(99)
    const page = await pageSessionsFor(host).get('t1')
    const out = await readWhenRendered(page, () => page.observer.snapshot(), { expectContent: false })
    expect(out.text).toBe('')
    expect(counters.captures).toBe(1)
  })

  test('a diff read right after a navigation waits too: the retry returns the new page as the change', async () => {
    const { host } = lateRenderingPage(1)
    const page = await pageSessionsFor(host).get('t1')
    await page.observer.snapshot() // baseline: the (empty) old page
    const out = await readWhenRendered(page, () => page.observer.diff(), { expectContent: true })
    expect(out.text).toContain('Buy now')
  })

  test('Stop ends the extra waiting at once', async () => {
    const { host } = lateRenderingPage(99)
    const page = await pageSessionsFor(host).get('t1')
    const ctl = new AbortController()
    ctl.abort()
    const t0 = Date.now()
    const out = await readWhenRendered(page, () => page.observer.snapshot(), { expectContent: true, signal: ctl.signal })
    expect(out.text).toBe('')
    expect(Date.now() - t0).toBeLessThan(500)
  })
})
