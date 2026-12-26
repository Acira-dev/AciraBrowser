// SPDX-License-Identifier: AGPL-3.0-only
// A2: click delivery. A hidden window can swallow the first CDP mouse event; the click probe (armed before the dispatch) says whether the
// page saw it. Missed -> dispatch ONCE more; landed -> never again; unreadable -> counts as landed; Stop wins over the retry.
import { afterEach, describe, expect, test } from 'vitest'
import { AbortedError } from '../../src/cdp/errors'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import { armClickProbe } from '../../src/cdp/input/click-probe'
import { makeGate } from '../../src/tools/common'
import { FakeTransport, makeHost, pageResponder, tab } from '../tools/fakes'

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

type Reads = Array<number | 'throw' | 'hang'>

/**
 * A page where: the element is clickable and hit-tests fine; the probe arms (unless `arm` is false); each probe READ answers the next
 * value of `reads` (1 landed, 0 missed, -1 gone) and the last one repeats.
 */
async function setup(reads: Reads, opts: { arm?: boolean; armValue?: unknown } = {}) {
  let readIndex = 0
  const responder = pageResponder((method, params) => {
    if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } }
    if (method === 'DOM.scrollIntoViewIfNeeded') return {}
    if (method === 'DOM.getContentQuads') return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] }
    if (method === 'Runtime.callFunctionOn') {
      const fn = String(params?.functionDeclaration ?? '')
      if (fn.includes("Symbol.for('acira.clickProbe')") && fn.includes('types')) {
        return opts.arm === false ? { result: { value: opts.armValue ?? false } } : { result: { value: true } }
      }
      if (fn.includes("Symbol.for('acira.clickProbe')")) {
        const next = reads[Math.min(readIndex++, reads.length - 1)]
        if (next === 'throw') return new Error('Cannot find context with specified id')
        if (next === 'hang') return new Promise(() => undefined)
        return { result: { value: next } }
      }
      return { result: { value: { ok: true, disabled: false, readOnly: false } } }
    }
    return undefined
  })
  const transport = new FakeTransport(responder)
  const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
  hosts.push(host)
  const page = await pageSessionsFor(host).get('t1')
  const mouse = (type: string) => transport.calls.filter((c) => c.method === 'Input.dispatchMouseEvent' && c.params?.type === type).length
  const click = (gate?: () => void) => page.input.clickResolved({ session: page.api, backendNodeId: 5 }, gate ? { gate: gate as never } : {})
  return { page, transport, click, mouse }
}

describe('click delivery check', () => {
  test('a click the page saw is dispatched exactly once (never repeated)', async () => {
    const { click, mouse } = await setup([1])
    const out = await click()
    expect(out).toMatchObject({ method: 'mouse' })
    expect(out.retried).toBeUndefined()
    expect(mouse('mousePressed')).toBe(1)
    expect(mouse('mouseReleased')).toBe(1)
  })

  test('swallowed once: dispatched once more, and the second one lands', async () => {
    // reads: first look 0 ... (the grace loop keeps looking) ... the first batch of looks all say missed, then after the retry it says landed
    const { click, mouse } = await setup([0, 0, 0, 0, 0, 0, 0, 1])
    const out = await click()
    expect(out.retried).toBe(true)
    expect(out.landed).toBe(true)
    expect(mouse('mousePressed')).toBe(2)
    expect(mouse('mouseReleased')).toBe(2)
  })

  test('swallowed twice: stops after ONE retry (never a third dispatch) and says it may not have landed', async () => {
    const { click, mouse } = await setup([0])
    const out = await click()
    expect(out).toMatchObject({ retried: true, landed: false })
    expect(mouse('mousePressed')).toBe(2)
  }, 10_000)

  test('a probe that cannot be read (navigation, frozen page, gone node) counts as landed: no second click', async () => {
    for (const reads of [[-1], ['throw'], ['hang']] as Reads[]) {
      const { click, mouse } = await setup(reads)
      const out = await click()
      expect(out.retried, String(reads[0])).toBeUndefined()
      expect(mouse('mousePressed'), String(reads[0])).toBe(1)
    }
  }, 10_000)

  test('a probe that cannot be armed: the click goes out once, as before', async () => {
    for (const armValue of [false, undefined]) {
      const { click, mouse, transport } = await setup([0], { arm: false, armValue })
      const out = await click()
      expect(out.retried).toBeUndefined()
      expect(mouse('mousePressed')).toBe(1)
      expect(transport.calls.some((c) => c.method === 'Runtime.callFunctionOn' && String(c.params?.functionDeclaration).includes("Symbol.for('acira.clickProbe')") && !String(c.params?.functionDeclaration).includes('types'))).toBe(false)
    }
  })

  test('Stop between the lost click and the retry: no second click is sent', async () => {
    const ctl = new AbortController()
    const { gate } = makeGate(ctl.signal)
    let reads = 0
    const { click, mouse, transport } = await setup([0])
    // abort as soon as the first probe look has answered "missed"
    const send = transport.send.bind(transport)
    transport.send = (async (method: string, params?: Record<string, unknown>, sessionId?: string) => {
      const r = await send(method, params, sessionId)
      if (method === 'Runtime.callFunctionOn' && String(params?.functionDeclaration).includes("Symbol.for('acira.clickProbe')") && !String(params?.functionDeclaration).includes('types') && ++reads === 2) ctl.abort()
      return r
    }) as typeof transport.send
    await expect(click(gate as never)).rejects.toBeInstanceOf(AbortedError)
    expect(mouse('mousePressed')).toBe(1)
  }, 10_000)

  test('the probe listens for trusted mouse events on the target\'s window and removes itself (page function contract)', async () => {
    const { page, transport } = await setup([1])
    const probe = await armClickProbe(page.api, 5)
    expect(probe).toBeDefined()
    const arm = transport.calls.find((c) => c.method === 'Runtime.callFunctionOn' && String(c.params?.functionDeclaration).includes('types'))!
    const fn = String(arm.params?.functionDeclaration)
    for (const t of ['pointerdown', 'mousedown', 'click']) expect(fn).toContain(`'${t}'`)
    expect(fn).toContain('e.isTrusted') // synthetic events from page scripts do not count
    expect(fn).toContain('removeEventListener') // one-shot: removed after the first landing
    expect(fn).toContain('addEventListener(types[i], h, true)') // capture phase, earliest possible
  })
})
