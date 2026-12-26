// SPDX-License-Identifier: AGPL-3.0-only
// SPEED1 part 1 (founder order; real shop runs: 6.6-8.2 s per page of an `extract` walk on a busy shop, 2 s on a quiet one): a busy page keeps mutating its DOM (carousels, ads, beacons), so "the DOM went quiet" and
// "no request in flight" never come and each ran to its cap (1.5 s + 1.5 s) on every page of a read-only walk. The walk's page (networkMaxMs given) is now usable when its TEXT has stopped changing, with a hard cap.
// The ordinary navigation (the model's own `navigate`, a click) is unchanged; the read after the wait runs the same checks on the same content as before.
import { afterEach, describe, expect, it } from 'vitest'
import { QUICK_TEXT_MAX_MS, QUICK_TEXT_STABLE_MS, waitForInteractive } from '../../src/cdp/interactive-wait'
import { waitForTextStable } from '../../src/cdp/settle'

type Doc = { body: { innerText: string } | null }
const g = globalThis as unknown as { document?: Doc }
afterEach(() => {
  delete g.document
})

/** A page session whose page function runs here, against `doc` (the function reads `document.body.innerText` only; the DOM may churn as much as it likes). */
function fakeSession(doc: Doc, opts: { readyState?: string; failPageFunction?: boolean } = {}) {
  const calls = { quietObserver: 0, pageFunction: 0 }
  const session = {
    Runtime: {
      evaluate: async (p: { expression: string }) => (p.expression === 'document.readyState' ? { result: { value: opts.readyState ?? 'complete' } } : { result: { objectId: 'doc-1' } }),
      callFunctionOn: async (p: { functionDeclaration: string; arguments: Array<{ value: unknown }> }) => {
        if (opts.failPageFunction) throw new Error('Cannot find context with specified id')
        if (/MutationObserver/.test(p.functionDeclaration)) calls.quietObserver++
        else calls.pageFunction++
        g.document = doc
        const fn = new Function(`return (${p.functionDeclaration})`)() as (...a: unknown[]) => Promise<unknown>
        return { result: { value: await fn(...p.arguments.map((a) => a.value)) } }
      },
      releaseObjectGroup: async () => ({}),
    },
  }
  return { session: session as never, calls }
}
const busyNetwork = { get busy() { return true } } as never

describe('SPEED1 text-stable settle (read-only walk pages)', () => {
  it('a busy page (its DOM never rests) whose text is final: usable after the stable window, not after the cap', async () => {
    const doc: Doc = { body: { innerText: 'Product title\nPrice $12.99\nShips free' } }
    const { session } = fakeSession(doc)
    const t0 = Date.now()
    const waited = await waitForTextStable(session, { stableMs: 300, maxMs: 2000 })
    const took = Date.now() - t0
    expect(waited).toBeGreaterThanOrEqual(300)
    expect(took).toBeLessThan(900)
    console.log(`SPEED1 text-stable: ${took} ms (old quiet cap 1500 ms + network hold 1500 ms per page)`)
  })

  it('text that keeps changing is not final: the wait runs on until the text rests, never past the hard cap', async () => {
    const doc: Doc = { body: { innerText: 'loading 0' } }
    const { session } = fakeSession(doc)
    let n = 0
    const timer = setInterval(() => { doc.body!.innerText = `loading ${++n}` }, 100)
    const t0 = Date.now()
    const waited = await waitForTextStable(session, { stableMs: 300, maxMs: 1000 })
    clearInterval(timer)
    expect(waited).toBeDefined()
    expect(Date.now() - t0).toBeGreaterThanOrEqual(950) // never ready while the text still changed
    expect(Date.now() - t0).toBeLessThan(1700) // the hard cap
    // and a page that finishes writing its text is ready one stable window after the last change
    const t1 = Date.now()
    const later = setTimeout(() => { doc.body!.innerText = 'final text' }, 150)
    const w2 = await waitForTextStable(session, { stableMs: 300, maxMs: 3000 })
    clearTimeout(later)
    expect(w2).toBeDefined()
    expect(Date.now() - t1).toBeGreaterThanOrEqual(430) // 150 ms to the last change + the 300 ms window
    expect(Date.now() - t1).toBeLessThan(1000)
  })

  it('an empty body is "not measured" (the caller keeps its own waits); a page function that cannot run is "not measured"', async () => {
    expect(await waitForTextStable(fakeSession({ body: { innerText: '' } }).session, { stableMs: 100, maxMs: 300 })).toBeUndefined()
    expect(await waitForTextStable(fakeSession({ body: null }).session, { stableMs: 100, maxMs: 300 })).toBeUndefined()
    expect(await waitForTextStable(fakeSession({ body: { innerText: 'x' } }, { failPageFunction: true }).session, { stableMs: 100, maxMs: 300 })).toBeUndefined()
  })

  it('the walk page (networkMaxMs given): a network that never goes quiet no longer holds the wait; the document must still be past loading', async () => {
    const doc: Doc = { body: { innerText: 'Item\nPrice 9.50' } }
    const { session, calls } = fakeSession(doc)
    const page = { getSession: async () => ({ session }) } as never
    const t0 = Date.now()
    const r = await waitForInteractive(page, { watch: busyNetwork, networkMaxMs: 1500 })
    const took = Date.now() - t0
    expect(r).toMatchObject({ settled: true, reason: 'ready' })
    expect(took).toBeLessThan(900)
    expect(calls.quietObserver).toBe(0) // no DOM-quiet wait on this path
    // a document that is still loading is not usable, whatever its text says
    const loading = fakeSession(doc, { readyState: 'loading' })
    const r2 = await waitForInteractive({ getSession: async () => ({ session: loading.session }) } as never, { watch: busyNetwork, networkMaxMs: 1500, maxMs: 400 })
    expect(r2).toMatchObject({ settled: false, reason: 'timeout' })
    expect(loading.calls.pageFunction).toBe(0)
  })

  it('the ordinary navigation (no networkMaxMs) takes the waits it always took: no text measurement', async () => {
    const doc: Doc = { body: { innerText: 'Item\nPrice 9.50' } }
    const { session, calls } = fakeSession(doc)
    const page = { getSession: async () => ({ session }) } as never
    const r = await waitForInteractive(page, { maxMs: 4000 })
    expect(r.reason).toBe('ready')
    expect(calls.pageFunction).toBe(0)
    expect(calls.quietObserver).toBeGreaterThan(0)
  })

  it('a page that cannot be measured falls back to the old waits (never ready on less)', async () => {
    const doc: Doc = { body: { innerText: 'Item' } }
    const { session, calls } = fakeSession(doc, { failPageFunction: true })
    const page = { getSession: async () => ({ session }) } as never
    const r = await waitForInteractive(page, { watch: busyNetwork, networkMaxMs: 300, maxMs: 3000 })
    expect(r).toMatchObject({ settled: true, reason: 'ready' })
    expect(calls.quietObserver + calls.pageFunction).toBe(0) // both page functions failed (the old wait gives up quietly after three tries)
  })

  it('the bounds', () => {
    expect(QUICK_TEXT_STABLE_MS).toBe(300)
    expect(QUICK_TEXT_MAX_MS).toBe(2000)
  })
})

describe('SPEED1 the page\'s own HTTP status reaches the walk', () => {
  it('the first Document response seen by the network watch is the status the wait reports (a sub-frame or a later document does not replace it)', async () => {
    const { NetworkWatch } = await import('../../src/cdp/interactive-wait')
    const handlers = new Map<string, (p: unknown) => void>()
    const session = {
      Network: { on: (ev: string, fn: (p: unknown) => void) => (handlers.set(ev, fn), () => handlers.delete(ev)), enable: async () => ({}), disable: async () => ({}) },
      Runtime: {
        evaluate: async (p: { expression: string }) => (p.expression === 'document.readyState' ? { result: { value: 'complete' } } : { result: { objectId: 'doc-1' } }),
        callFunctionOn: async (p: { functionDeclaration: string }) => {
          g.document = { body: { innerText: 'Too many requests. Try again later.' } }
          const fn = new Function(`return (${p.functionDeclaration})`)() as (...a: unknown[]) => Promise<unknown>
          return { result: { value: await fn(300, 2000) } }
        },
        releaseObjectGroup: async () => ({}),
      },
    }
    const watch = await NetworkWatch.start(session as never)
    handlers.get('responseReceived')?.({ requestId: 'r1', type: 'Document', response: { status: 429, mimeType: 'text/html' } })
    handlers.get('responseReceived')?.({ requestId: 'r2', type: 'Document', response: { status: 200, mimeType: 'text/html' } })
    handlers.get('responseReceived')?.({ requestId: 'r3', type: 'XHR', response: { status: 500, mimeType: 'application/json' } })
    const r = await waitForInteractive({ getSession: async () => ({ session }) } as never, { watch, networkMaxMs: 1500 })
    expect(r).toMatchObject({ settled: true, reason: 'ready', documentStatus: 429 })
    await watch?.stop()
  })
})
