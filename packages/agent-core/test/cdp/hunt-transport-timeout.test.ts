// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026, browser area), finding F7a: a CDP command that only took too long was read as a DEAD debugger, because the time-out's own message says
// "(the tab may be hidden, detached or frozen)" and "detach" is one of the dead-session words. The next step then took the lease again from scratch: the per-attach state was
// rebuilt and a confirm() the gate was holding for handle_dialog was dismissed on the way ("stopped"), unseen. A time-out is a slow tab, not a gone one.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { disposePageSessions, pageSessionsFor } from '../../src/cdp/page-sessions'
import { FakeTransport, makeHost, pageResponder, tab } from '../tools/fakes'

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  vi.useRealTimers()
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

function slowOn(method: string) {
  const answered: Array<{ method: string }> = []
  const transport = new FakeTransport(
    pageResponder((m) => {
      if (m === method) return new Promise(() => undefined) // never answers
      answered.push({ method: m })
      return undefined
    }),
  )
  const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
  hosts.push(host)
  return { host, transport }
}

describe('F7a: a command that times out does not make the debugger look dead', () => {
  test('a root command past its 20 s deadline: a timeout error, the same lease is kept, no second acquire', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { host } = slowOn('Page.getFrameTree')
    const page = await pageSessionsFor(host).get('t1')
    const pending = page.api.Page.getFrameTree().then(() => 'answered', (e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(20_100)
    expect(await pending).toMatch(/did not answer within 20000 ms/)
    await vi.advanceTimersByTimeAsync(4_000) // past the idle probe window
    const again = await pageSessionsFor(host).get('t1')
    expect(again).toBe(page)
    expect(host.calls.filter((c) => c.fn === 'acquireCdp')).toHaveLength(1)
  })

  test('a held confirm() survives a slow command: it is still pending afterwards, never dismissed as "stopped"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { host, transport } = slowOn('Accessibility.getFullAXTree')
    const page = await pageSessionsFor(host).get('t1')
    transport.emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete it?' })
    expect(page.dialogGate.pending?.message).toBe('Delete it?')
    const read = page.api.Accessibility.getFullAXTree({}).catch((e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(20_100)
    expect(await read).toMatch(/did not answer/)
    const again = await pageSessionsFor(host).get('t1')
    expect(again.dialogGate.pending?.message).toBe('Delete it?')
    expect(again.dialogGate.all.filter((d) => d.by === 'stop')).toHaveLength(0)
    expect(transport.calls.some((c) => c.method === 'Page.handleJavaScriptDialog')).toBe(false)
  })

  test('a real dead-session error still marks the lease dead and the next use takes a new one (guard)', async () => {
    let gone = false
    const transports: FakeTransport[] = []
    const host = makeHost({
      tabs: [tab('t1')],
      acquire: () => {
        const t = new FakeTransport(pageResponder((m) => (gone && transports.length === 1 && m === 'Runtime.evaluate' ? new Error('Target closed') : undefined)))
        transports.push(t)
        return t
      },
    })
    hosts.push(host)
    const page = await pageSessionsFor(host).get('t1')
    gone = true
    await expect(page.api.Runtime.evaluate({ expression: '1' })).rejects.toThrow(/Target closed/)
    await pageSessionsFor(host).get('t1')
    expect(host.calls.filter((c) => c.fn === 'acquireCdp')).toHaveLength(2)
  })
})
