import { describe, expect, test, vi } from 'vitest'
import { createProtocolApi } from '../../src/cdp/protocol'
import { FakeTransport } from '../tools/fakes'

describe('createProtocolApi', () => {
  test('routes Domain.method(params) to transport.send', async () => {
    const t = new FakeTransport(() => ({ ok: 1 }))
    const api = createProtocolApi(t)
    const out = await api.Runtime.evaluate({ expression: '1' })
    expect(out).toEqual({ ok: 1 })
    expect(t.calls).toEqual([{ method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: undefined }])
  })

  test('a child-session api addresses its sessionId; the root api does not', async () => {
    const t = new FakeTransport()
    await createProtocolApi(t).DOM.enable()
    await createProtocolApi(t, 'S1').DOM.enable()
    expect(t.calls.map((c) => c.sessionId)).toEqual([undefined, 'S1'])
  })

  test('on() only delivers events of its own session', () => {
    const t = new FakeTransport()
    const rootHandler = vi.fn()
    const childHandler = vi.fn()
    createProtocolApi(t).Page.on('loadEventFired', rootHandler)
    createProtocolApi(t, 'S1').Page.on('loadEventFired', childHandler)
    t.emit('Page.loadEventFired', { n: 1 }, '')
    t.emit('Page.loadEventFired', { n: 2 }, 'S1')
    t.emit('Page.loadEventFired', { n: 3 }, 'S2')
    expect(rootHandler.mock.calls).toEqual([[{ n: 1 }]])
    expect(childHandler.mock.calls).toEqual([[{ n: 2 }]])
  })

  test('on() returns an unsubscribe', () => {
    const t = new FakeTransport()
    const h = vi.fn()
    const off = createProtocolApi(t).Target.on('attachedToTarget', h)
    expect(t.listenerCount('Target.attachedToTarget')).toBe(1)
    off()
    t.emit('Target.attachedToTarget', {})
    expect(h).not.toHaveBeenCalled()
  })

  test('send errors propagate', async () => {
    const t = new FakeTransport(() => new Error('boom'))
    await expect(createProtocolApi(t).Page.navigate({ url: 'x' })).rejects.toThrow('boom')
  })
})
