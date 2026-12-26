// Parity #6: auto-wait for actionable targets, "usable" page waits (DOMContentLoaded + quiet DOM + network), custom comboboxes,
// scroll-until-found. The in-page logic itself is exercised in the Electron harness (.scratch/builders/E/a-overflow); here the
// Node-side orchestration is tested over scripted CDP answers.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ACTIONABLE_TIMEOUT_MS, waitActionable } from '../../src/cdp/actionability'
import { AbortedError } from '../../src/cdp/errors'
import { NetworkWatch, NETWORK_BLOCK_MS, waitForCommit, waitForInteractive } from '../../src/cdp/interactive-wait'
import { Navigation } from '../../src/cdp/navigation'
import type { PagePort } from '../../src/cdp/page-port'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import { createProtocolApi } from '../../src/cdp/protocol'
import { selectCustom } from '../../src/tools/combobox'
import { scrollUntil } from '../../src/tools/scroll-until'
import { FakeTransport, makeHost, pageResponder, tab } from '../tools/fakes'

function portFor(transport: FakeTransport): PagePort {
  const session = createProtocolApi(transport)
  return {
    getSession: async () => ({ session, sessionId: '', url: '' }),
    currentUrl: async () => undefined,
  }
}

/** A page whose readyState follows `states` (last one sticks) and whose DOM is instantly quiet. */
function readyResponder(states: string[], extra: (method: string, params?: Record<string, unknown>) => unknown = () => undefined) {
  let i = 0
  return (method: string, params?: Record<string, unknown>) => {
    const e = extra(method, params)
    if (e !== undefined) return e
    if (method === 'Runtime.evaluate') {
      const expr = String(params?.expression ?? '')
      if (expr === 'document.readyState') return { result: { value: states[Math.min(i++, states.length - 1)] } }
      if (expr === 'document') return { result: { objectId: 'doc1' } }
    }
    if (method === 'Runtime.callFunctionOn') return { result: { value: 5 } }
    return {}
  }
}

describe('waitForInteractive', () => {
  test('a page stuck at readyState "interactive" (slow image) is usable after DOMContentLoaded + quiet, not after load', async () => {
    const transport = new FakeTransport(readyResponder(['loading', 'loading', 'interactive']))
    const t0 = Date.now()
    const r = await waitForInteractive(portFor(transport))
    expect(r).toMatchObject({ settled: true, reason: 'ready' })
    expect(Date.now() - t0).toBeLessThan(1_200)
  })

  test('still loading at the cap -> settled false (reason timeout), never throws', async () => {
    const transport = new FakeTransport(readyResponder(['loading']))
    const r = await waitForInteractive(portFor(transport), { maxMs: 300 })
    expect(r).toMatchObject({ settled: false, reason: 'timeout' })
  })

  test('an aborted signal ends the wait at once', async () => {
    const transport = new FakeTransport(readyResponder(['loading']))
    const ctl = new AbortController()
    setTimeout(() => ctl.abort(), 50)
    const r = await waitForInteractive(portFor(transport), { signal: ctl.signal, maxMs: 5_000 })
    expect(r.reason).toBe('aborted')
  })

  test('a transport that cannot answer page questions does not hang a "ready" document', async () => {
    const transport = new FakeTransport(readyResponder(['complete'], (m, p) => (m === 'Runtime.evaluate' && p?.expression === 'document' ? { result: {} } : undefined)))
    const t0 = Date.now()
    const r = await waitForInteractive(portFor(transport))
    expect(r.settled).toBe(true)
    expect(Date.now() - t0).toBeLessThan(1_500)
  })

  test('waits for script/XHR in flight, ignores images and requests older than the block window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const transport = new FakeTransport(readyResponder(['complete']))
      const session = createProtocolApi(transport)
      const watch = (await NetworkWatch.start(session))!
      transport.emit('Network.requestWillBeSent', { requestId: 'img', type: 'Image' })
      transport.emit('Network.requestWillBeSent', { requestId: 'sock', type: 'WebSocket' })
      expect(watch.busy).toBe(false)
      transport.emit('Network.requestWillBeSent', { requestId: 'x1', type: 'XHR' })
      expect(watch.busy).toBe(true)
      transport.emit('Network.loadingFinished', { requestId: 'x1' })
      expect(watch.busy).toBe(false)
      transport.emit('Network.requestWillBeSent', { requestId: 'poll', type: 'Fetch' })
      expect(watch.busy).toBe(true)
      vi.setSystemTime(Date.now() + NETWORK_BLOCK_MS + 10)
      expect(watch.busy).toBe(false)
      await watch.stop()
      expect(transport.methods()).toContain('Network.enable')
      expect(transport.methods()).toContain('Network.disable')
      expect(transport.listenerCount('Network.requestWillBeSent')).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test('holds for an in-flight request, then returns once it finishes', async () => {
    const transport = new FakeTransport(readyResponder(['complete']))
    const port = portFor(transport)
    const watch = (await NetworkWatch.start((await port.getSession()).session))!
    transport.emit('Network.requestWillBeSent', { requestId: 'api', type: 'XHR' })
    setTimeout(() => transport.emit('Network.loadingFinished', { requestId: 'api' }), 250)
    const r = await waitForInteractive(port, { watch, maxMs: 4_000 })
    expect(r.settled).toBe(true)
    expect(r.waitedMs).toBeGreaterThanOrEqual(240)
    // a stuck request holds it to the cap
    transport.emit('Network.requestWillBeSent', { requestId: 'stuck', type: 'Script' })
    const capped = await waitForInteractive(port, { watch, maxMs: 300 })
    expect(capped.settled).toBe(false)
    await watch.stop()
  })
})

describe('waitForCommit', () => {
  test('returns once the main frame document changed; or when the load ended without a change', async () => {
    let loader = 'L1'
    const transport = new FakeTransport((method) => (method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main', loaderId: loader, url: 'https://a.test/' } } } : {}))
    const port = portFor(transport)
    setTimeout(() => (loader = 'L2'), 150)
    expect(await waitForCommit(port, { beforeDocumentId: 'main:L1', isLoading: () => true })).toBe(true)
    expect(await waitForCommit(port, { beforeDocumentId: 'main:L2', isLoading: () => false })).toBe(false)
  })
})

describe('Navigation.goto waits for "usable", not for load', () => {
  test('goto resolves quickly on a page whose load event never comes (readyState stays interactive)', async () => {
    const transport = new FakeTransport(
      readyResponder(['interactive'], (method) => {
        if (method === 'Page.navigate') return { loaderId: 'L2' }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'L2', url: 'https://a.test/' } } }
        return undefined
      }),
    )
    const nav = new Navigation(portFor(transport))
    const t0 = Date.now()
    const r = await nav.goto('https://a.test/')
    expect(r.settled).toBe(true)
    expect(Date.now() - t0).toBeLessThan(1_200)
    // the network watch is started before the navigation and removed after it
    const order = transport.methods()
    expect(order.indexOf('Network.enable')).toBeLessThan(order.indexOf('Page.navigate'))
    expect(order).toContain('Network.disable')
  })

  test('a navigation error still throws navigation_failed and cleans the watch up', async () => {
    const transport = new FakeTransport((method) => (method === 'Page.navigate' ? { errorText: 'net::ERR_NAME_NOT_RESOLVED' } : {}))
    const nav = new Navigation(portFor(transport))
    await expect(nav.goto('https://nope.invalid/')).rejects.toMatchObject({ code: 'navigation_failed' })
    expect(transport.methods()).toContain('Network.disable')
  })
})

describe('waitActionable', () => {
  const resolving = (answers: unknown[]) => {
    let i = 0
    return new FakeTransport((method) => {
      if (method === 'DOM.resolveNode') return { object: { objectId: 'o1' } }
      if (method === 'Runtime.callFunctionOn') return { result: { value: answers[Math.min(i++, answers.length - 1)] } }
      return {}
    })
  }

  test('waits through disabled / moving, returns as soon as it is actionable', async () => {
    const transport = resolving([{ ok: false, reason: 'disabled' }, { ok: false, reason: 'moving' }, { ok: true }])
    const r = await waitActionable(createProtocolApi(transport), 11)
    expect(r.actionable).toBe(true)
    expect(transport.methods().filter((m) => m === 'Runtime.callFunctionOn')).toHaveLength(3)
  })

  test('a permanent condition ends at the timeout with the last reason (the caller then reports its usual error)', async () => {
    const transport = resolving([{ ok: false, reason: 'covered', coveredBy: 'div' }])
    const r = await waitActionable(createProtocolApi(transport), 11, { timeoutMs: 200 })
    expect(r).toMatchObject({ actionable: false, reason: 'covered', coveredBy: 'div' })
    expect(r.waitedMs).toBeGreaterThanOrEqual(190)
    expect(ACTIONABLE_TIMEOUT_MS).toBe(1_500)
  })

  test('hidden/detached are final (a visually hidden checkbox is not made to wait the full second)', async () => {
    const transport = resolving([{ ok: false, reason: 'hidden', final: true }])
    const t0 = Date.now()
    const r = await waitActionable(createProtocolApi(transport), 11)
    expect(r).toMatchObject({ actionable: false, reason: 'hidden' })
    expect(Date.now() - t0).toBeLessThan(300)
  })

  test('a transport/page that cannot answer never blocks: unknown result, no throw', async () => {
    const dead = new FakeTransport((method) => (method === 'DOM.resolveNode' ? new Error('No node with given id found') : {}))
    expect(await waitActionable(createProtocolApi(dead), 11)).toMatchObject({ actionable: false, reason: 'unknown' })
    const odd = resolving([{ tag: 'button' }])
    expect((await waitActionable(createProtocolApi(odd), 11)).actionable).toBe(true)
  })

  test('Stop is honoured between slices (the gate throws)', async () => {
    const transport = resolving([{ ok: false, reason: 'disabled' }])
    let n = 0
    const gate = () => {
      if (++n > 2) throw new AbortedError()
    }
    await expect(waitActionable(createProtocolApi(transport), 11, { gate })).rejects.toBeInstanceOf(AbortedError)
  })
})

describe('custom comboboxes and scroll-until over scripted pages', () => {
  const hosts: Array<ReturnType<typeof makeHost>> = []
  afterEach(() => {
    for (const h of hosts.splice(0)) disposePageSessions(h)
  })

  /** A page whose single ref e1 is a combobox; `fnAnswers` maps a marker in functionDeclaration to the answer. */
  async function comboPage(fnAnswers: Array<[RegExp, () => unknown]>) {
    const transport = new FakeTransport(
      pageResponder((method, params) => {
        if (method === 'DOM.resolveNode') return { object: { objectId: 'obj1' } }
        if (method === 'DOM.getContentQuads') return { quads: [[0, 0, 10, 0, 10, 10, 0, 10]] }
        if (method === 'Runtime.callFunctionOn') {
          const fn = String(params?.functionDeclaration ?? '')
          if (fn.includes('elementFromPoint') && fn.includes('var self=this')) return { result: { value: { ok: true } } }
          for (const [re, answer] of fnAnswers) if (re.test(fn)) return { result: { value: answer() } }
          return { result: { value: {} } }
        }
        return undefined
      }),
    )
    const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
    hosts.push(host)
    const page = await pageSessionsFor(host).get('t1')
    await page.observer.snapshot()
    return { page, transport }
  }
  const describeRef = (r: string) => r
  const gate = () => undefined

  test('a native <select> is left to the caller (returns undefined)', async () => {
    const { page } = await comboPage([[/aria-haspopup/, () => ({ tag: 'select', role: '', expanded: false, editable: false, popup: false, hasDatalist: false, disabled: false })]])
    expect(await selectCustom(page, 'e1', 'Spain', gate, describeRef)).toBeUndefined()
  })

  test('not a dropdown -> invalid_args that points at click', async () => {
    const { page } = await comboPage([[/aria-haspopup/, () => ({ tag: 'div', role: '', expanded: false, editable: false, popup: false, hasDatalist: false, disabled: false })]])
    await expect(selectCustom(page, 'e1', 'Spain', gate, describeRef)).rejects.toMatchObject({ code: 'invalid_args' })
  })

  test('an open list with no matching option -> element_not_found WITHOUT echoing page text; nothing is clicked', async () => {
    const { page, transport } = await comboPage([
      [/aria-haspopup/, () => ({ tag: 'div', role: 'combobox', expanded: true, editable: false, popup: true, hasDatalist: false, disabled: false })],
      [/function\(want\)\{/, () => ({ count: 3, matches: 0, index: -1, kind: 'none' })],
      [/scrollTop/, () => ({ moved: false, has: true })],
    ])
    const err = await selectCustom(page, 'e1', 'Atlantis', gate, describeRef).catch((e) => e)
    expect(err).toMatchObject({ code: 'element_not_found' })
    expect(String(err.message)).toContain('Atlantis')
    expect(transport.methods().filter((m) => m === 'Input.dispatchMouseEvent')).toEqual([])
  })

  test('two equally good matches are refused, never guessed', async () => {
    const { page, transport } = await comboPage([
      [/aria-haspopup/, () => ({ tag: 'div', role: 'combobox', expanded: true, editable: false, popup: true, hasDatalist: false, disabled: false })],
      [/function\(want\)\{/, () => ({ count: 4, matches: 2, index: -1, kind: 'exact' })],
    ])
    await expect(selectCustom(page, 'e1', 'Georgia', gate, describeRef)).rejects.toMatchObject({ code: 'invalid_args' })
    expect(transport.methods().filter((m) => m === 'Input.dispatchMouseEvent')).toEqual([])
  })

  test('a closed combobox that never shows options -> element_not_interactable (retryable)', async () => {
    const { page } = await comboPage([
      [/aria-haspopup/, () => ({ tag: 'div', role: 'combobox', expanded: false, editable: false, popup: true, hasDatalist: false, disabled: false })],
      [/function\(want\)\{/, () => ({ count: 0, matches: 0, index: -1, kind: 'none' })],
    ])
    await expect(selectCustom(page, 'e1', 'Spain', gate, describeRef)).rejects.toMatchObject({ code: 'element_not_interactable', retryable: true })
  }, 10_000)

  test('scrollUntil: found on the 3rd step; reports found + scroll count, no page text', async () => {
    let looks = 0
    let y = 0
    const transport = new FakeTransport(
      pageResponder((method, params) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr === 'document') return { result: { objectId: 'doc1' } }
          if (expr.includes('scrollX')) return { result: { value: { x: 0, y: (y += 300) } } }
          if (expr.includes('scrollBy')) return { result: { value: undefined } }
        }
        if (method === 'Page.getLayoutMetrics') return { layoutViewport: { clientWidth: 800, clientHeight: 600 } }
        if (method === 'Runtime.callFunctionOn') {
          const fn = String(params?.functionDeclaration ?? '')
          if (fn.includes('createTreeWalker')) return { result: { value: { found: ++looks >= 4 } } }
          return { result: { value: 0 } }
        }
        return undefined
      }),
    )
    const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
    hosts.push(host)
    const page = await pageSessionsFor(host).get('t1')
    const out = await scrollUntil(page, { direction: 'down', until: 'Invoice 4711', amount: 5 }, gate, describeRef)
    expect(out.extra).toMatchObject({ found: true, scrolls: 3 })
    expect(out.text).toContain('Invoice 4711')
  }, 15_000)

  test('scrollUntil gives up at the limit with found:false', async () => {
    let y = 0
    const transport = new FakeTransport(
      pageResponder((method, params) => {
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '')
          if (expr === 'document') return { result: { objectId: 'doc1' } }
          if (expr.includes('scrollX')) return { result: { value: { x: 0, y: (y += 300) } } }
          if (expr.includes('scrollBy')) return { result: { value: undefined } }
        }
        if (method === 'Page.getLayoutMetrics') return { layoutViewport: { clientWidth: 800, clientHeight: 600 } }
        if (method === 'Runtime.callFunctionOn') return { result: { value: { found: false } } }
        return undefined
      }),
    )
    const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
    hosts.push(host)
    const page = await pageSessionsFor(host).get('t1')
    const out = await scrollUntil(page, { direction: 'down', until: 'Nope', maxScrolls: 3 }, gate, describeRef)
    expect(out.extra).toMatchObject({ found: false, scrolls: 3, reachedEnd: false })
  }, 15_000)
})
