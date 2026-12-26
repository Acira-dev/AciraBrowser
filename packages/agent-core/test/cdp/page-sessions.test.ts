import { afterEach, describe, expect, test, vi } from 'vitest'
import { CdpToolError } from '../../src/cdp/errors'
import { disposePageSessions, PageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import { FakeTransport, makeHost, pageResponder, tab } from '../tools/fakes'

afterEach(() => {
  vi.useRealTimers()
})

describe('PageSessions', () => {
  test('claim recipe: focus emulation is sent before the domains are enabled, OOPIF auto-attach is on', async () => {
    const host = makeHost({ tabs: [tab('t1')] })
    const sessions = new PageSessions(host)
    await sessions.get('t1')
    const methods = host.transports.get('t1')!.methods()
    expect(methods[0]).toBe('Emulation.setFocusEmulationEnabled')
    expect(host.transports.get('t1')!.calls[0].params).toEqual({ enabled: true })
    for (const m of ['Page.enable', 'DOM.enable', 'Runtime.enable', 'Accessibility.enable', 'Target.setAutoAttach']) {
      expect(methods.indexOf(m)).toBeGreaterThan(0)
    }
    const autoAttach = host.transports.get('t1')!.calls.find((c) => c.method === 'Target.setAutoAttach')!
    expect(autoAttach.params).toMatchObject({ autoAttach: true, flatten: true })
    sessions.dispose()
  })

  test('acquireCdp returning null becomes page_busy', async () => {
    const host = makeHost({ tabs: [tab('t1')], acquire: () => null })
    const sessions = new PageSessions(host)
    await expect(sessions.get('t1')).rejects.toMatchObject({ code: 'page_busy' })
    // A failed acquire leaves no half-built session behind.
    expect(sessions.peek('t1')).toBeUndefined()
  })

  test('one lease per tab, reused across calls', async () => {
    const host = makeHost({ tabs: [tab('t1')] })
    const sessions = new PageSessions(host)
    const a = await sessions.get('t1')
    const b = await sessions.get('t1')
    expect(a).toBe(b)
    expect(host.calls.filter((c) => c.fn === 'acquireCdp')).toHaveLength(1)
    sessions.dispose()
  })

  test('an epoch change (debugger re-attached) rebuilds state, drops refs and re-sends focus emulation', async () => {
    const host = makeHost({ tabs: [tab('t1')] })
    const sessions = new PageSessions(host)
    const page = await sessions.get('t1')
    const snapshot = await page.observer.snapshot()
    expect(snapshot.text).toContain('[ref=e1]')
    const t = host.transports.get('t1') as FakeTransport
    const before = t.methods().filter((m) => m === 'Emulation.setFocusEmulationEnabled').length
    t.epochN++
    await sessions.get('t1')
    const after = t.methods().filter((m) => m === 'Emulation.setFocusEmulationEnabled').length
    expect(after).toBe(before + 1)
    await expect(page.observer.resolveRef('e1')).rejects.toMatchObject({ code: 'stale_ref' })
    sessions.dispose()
  })

  test('a dead debugger session makes the next get() reacquire the lease', async () => {
    let n = 0
    const host = makeHost({
      tabs: [tab('t1')],
      acquire: () => {
        n++
        return new FakeTransport(
          pageResponder((method) => (n === 1 && method === 'Page.navigate' ? new Error('Debugger is not attached to the tab') : undefined)),
        )
      },
    })
    const sessions = new PageSessions(host)
    const page = await sessions.get('t1')
    await expect(page.api.Page.navigate({ url: 'https://example.com' })).rejects.toThrow()
    await sessions.get('t1')
    expect(n).toBe(2)
    sessions.dispose()
  })

  test('commands carry a deadline: a hung Input event becomes a timeout error, not a hang', async () => {
    vi.useFakeTimers()
    const host = makeHost({
      tabs: [tab('t1')],
      acquire: () => {
        const t = new FakeTransport(pageResponder())
        const original = t.send.bind(t)
        t.send = ((method: string, ...rest: any[]) =>
          method === 'Input.dispatchMouseEvent' ? new Promise(() => {}) : original(method, ...rest)) as typeof t.send
        return t
      },
    })
    const sessions = new PageSessions(host)
    const pending = sessions.get('t1')
    await vi.advanceTimersByTimeAsync(0)
    const page = await pending
    const hung = page.api.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 })
    const assertion = expect(hung).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(8_001)
    await assertion
    sessions.dispose()
  })

  test('after an idle spell a probe notices a detached debugger and reattaches before the action', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let n = 0
    const host = makeHost({
      tabs: [tab('t1')],
      acquire: () => {
        n++
        const attempt = n
        let probes = 0
        return new FakeTransport(
          pageResponder((method, params) => {
            // First transport: attach-time visibility check works, later probe says the debugger is gone.
            if (attempt === 1 && method === 'Runtime.evaluate' && params?.expression === '1') {
              probes++
              return new Error('Debugger is not attached to the target')
            }
            return undefined
          }),
        )
      },
    })
    const sessions = new PageSessions(host)
    const first = await sessions.get('t1')
    const snap1 = await first.observer.snapshot()
    expect(snap1.text).toContain('[ref=e1]')
    vi.setSystemTime(Date.now() + 10_000)
    const second = await sessions.get('t1')
    expect(n).toBe(2)
    expect(second).toBe(first) // same PageSession, rebuilt state
    // ref numbering continues across the rebuild, so refs from before the reattach are unknown, not re-bound
    const snap2 = await second.observer.snapshot()
    expect(snap2.text).toContain('[ref=e2]')
    await expect(second.observer.resolveRef('e1')).rejects.toMatchObject({ code: 'stale_ref' })
    sessions.dispose()
  })

  test('closing a tab releases its lease', async () => {
    const host = makeHost({ tabs: [tab('t1')] })
    const sessions = new PageSessions(host)
    await sessions.get('t1')
    const t = host.transports.get('t1') as FakeTransport
    host.fireTabClosed('t1')
    // release() disables focus emulation first, then releases the lease.
    await vi.waitFor(() => expect(t.released).toBe(true))
    expect(sessions.peek('t1')).toBeUndefined()
    sessions.dispose()
  })

  test('JS dialogs: alert accepted at once, beforeunload dismissed at once, confirm HELD until answered (parity #5)', async () => {
    const host = makeHost({ tabs: [tab('t1')] })
    const sessions = new PageSessions(host)
    const page = await sessions.get('t1')
    const t = host.transports.get('t1') as FakeTransport
    const answers = () => t.calls.filter((c) => c.method === 'Page.handleJavaScriptDialog').map((c) => c.params)
    t.emit('Page.javascriptDialogOpening', { type: 'alert', message: 'hi' })
    t.emit('Page.javascriptDialogOpening', { type: 'beforeunload', message: 'leave?' })
    await vi.waitFor(() => expect(answers()).toHaveLength(2))
    expect(answers()).toEqual([{ accept: true }, { accept: false }])
    t.emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'sure?' })
    expect(page.dialogGate.pending).toMatchObject({ type: 'confirm', message: 'sure?' })
    expect(answers()).toHaveLength(2) // held: nothing answered yet
    expect(page.drainDialogs().map((d) => d.handledAs)).toEqual(['accepted', 'dismissed'])
    await page.dialogGate.resolve(false)
    expect(answers()[2]).toEqual({ accept: false })
    expect(page.drainDialogs().map((d) => d.by)).toEqual(['tool'])
    expect(page.drainDialogs()).toEqual([])
    sessions.dispose()
  })

  test('registry is per host and disposable', async () => {
    const host = makeHost({ tabs: [tab('t1')] })
    const a = pageSessionsFor(host)
    expect(pageSessionsFor(host)).toBe(a)
    await a.get('t1')
    disposePageSessions(host)
    expect(pageSessionsFor(host)).not.toBe(a)
    disposePageSessions(host)
  })

  test('CdpToolError carries the code', () => {
    expect(new CdpToolError('stale_ref', 'x').code).toBe('stale_ref')
  })
})
