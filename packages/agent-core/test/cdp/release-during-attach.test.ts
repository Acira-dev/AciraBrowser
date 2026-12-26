// SPDX-License-Identifier: AGPL-3.0-only
// A tab released while the agent's debugger is still being attached gets no lease left behind: whatever arrives afterwards is given back at once.
import { describe, expect, test } from 'vitest'
import { PageSessions } from '../../src/cdp/page-sessions'
import { FakeTransport, makeHost, pageResponder, tab } from '../tools/fakes'

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('release while attaching', () => {
  test('a lease that arrives after the release is released, and the waiting call fails', async () => {
    const lease = new FakeTransport(pageResponder())
    let arrive!: () => void
    const host = makeHost({ tabs: [tab('t1')] })
    host.acquireCdp = () => new Promise((resolve) => (arrive = () => resolve(lease)))
    const sessions = new PageSessions(host)
    const pending = sessions.get('t1').then(() => 'attached', () => 'refused')
    await tick()
    sessions.release('t1')
    arrive()
    expect(await pending).toBe('refused')
    await tick()
    expect(lease.released).toBe(true)
    expect(sessions.peek('t1')).toBeUndefined()
    sessions.dispose()
  })

  test('a release during the setup commands gives the lease back too', async () => {
    let sessions!: PageSessions
    const lease = new FakeTransport(pageResponder((method) => {
      if (method === 'Page.enable') sessions.release('t1')
      return undefined
    }))
    const host = makeHost({ tabs: [tab('t1')], acquire: () => lease })
    sessions = new PageSessions(host)
    await expect(sessions.get('t1')).rejects.toBeDefined()
    await tick()
    expect(lease.released).toBe(true)
    sessions.dispose()
  })
})
