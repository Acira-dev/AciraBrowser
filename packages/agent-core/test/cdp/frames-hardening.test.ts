import { afterEach, describe, expect, test } from 'vitest'
import { FrameRegistry } from '../../src/cdp/observer/frames'
import { disposePageSessions, PageSessions } from '../../src/cdp/page-sessions'
import { FakeTransport, makeHost, pageResponder, tab } from '../tools/fakes'

const attach = (t: FakeTransport, sessionId: string, targetId = 'F1', type = 'iframe') =>
  t.emit('Target.attachedToTarget', { sessionId, targetInfo: { type, targetId }, waitingForDebugger: false })
const detach = (t: FakeTransport, sessionId: string) => t.emit('Target.detachedFromTarget', { sessionId })
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('FrameRegistry is not re-pointed or emptied by a second consumer of the shared debugger', () => {
  test('a second attach to the same iframe never re-points the mapping', async () => {
    const t = new FakeTransport()
    const frames = new FrameRegistry(t)
    attach(t, 'S-agent')
    await settle()
    attach(t, 'S-vault') // e.g. Target.attachToTarget from the vault on the payment iframe
    await settle()
    expect(frames.sessionIdFor('F1')).toBe('S-agent')
    await frames.resolveFrameTarget('F1').session.Accessibility.getFullAXTree()
    expect(t.calls.at(-1)).toMatchObject({ method: 'Accessibility.getFullAXTree', sessionId: 'S-agent' })
  })

  test('the other consumer detaching does not drop the agent mapping', async () => {
    const t = new FakeTransport()
    const frames = new FrameRegistry(t)
    attach(t, 'S-agent')
    attach(t, 'S-vault')
    await settle()
    detach(t, 'S-vault')
    expect(frames.isOopif('F1')).toBe(true)
    expect(frames.sessionIdFor('F1')).toBe('S-agent')
  })

  test('domains are only enabled on the session the agent uses, never on the other consumer\'s', async () => {
    const t = new FakeTransport()
    new FrameRegistry(t)
    attach(t, 'S-agent')
    attach(t, 'S-vault')
    await settle()
    const touched = new Set(t.calls.map((c) => c.sessionId))
    expect(touched.has('S-agent')).toBe(true)
    expect(touched.has('S-vault')).toBe(false)
  })

  test('if the other consumer attached FIRST, the agent session takes over when that one detaches', async () => {
    const t = new FakeTransport()
    const frames = new FrameRegistry(t)
    attach(t, 'S-vault')
    attach(t, 'S-agent')
    await settle()
    expect(frames.sessionIdFor('F1')).toBe('S-vault')
    detach(t, 'S-vault')
    await settle()
    expect(frames.sessionIdFor('F1')).toBe('S-agent')
    // the promoted session is set up before use
    expect(t.calls.some((c) => c.sessionId === 'S-agent' && c.method === 'DOM.enable')).toBe(true)
  })

  test('the agent session itself detaching (iframe navigated) followed by a fresh attach still works', async () => {
    const t = new FakeTransport()
    const frames = new FrameRegistry(t)
    attach(t, 'S1')
    detach(t, 'S1')
    expect(frames.isOopif('F1')).toBe(false)
    attach(t, 'S2')
    await settle()
    expect(frames.sessionIdFor('F1')).toBe('S2')
  })

  test('duplicate attach events for the same session are ignored; non-iframe targets are not tracked', async () => {
    const t = new FakeTransport()
    const frames = new FrameRegistry(t)
    attach(t, 'S1')
    attach(t, 'S1')
    attach(t, 'W1', 'worker-1', 'worker')
    await settle()
    expect(frames.oopifFrames()).toEqual(['F1'])
    expect(t.calls.filter((c) => c.sessionId === 'S1' && c.method === 'DOM.enable')).toHaveLength(1)
  })
})

describe('agent refs inside a payment iframe keep resolving while another consumer attaches and detaches', () => {
  const hosts: Array<ReturnType<typeof makeHost>> = []
  afterEach(() => {
    for (const h of hosts.splice(0)) disposePageSessions(h)
  })

  function scriptedPage() {
    return new FakeTransport(
      pageResponder((method, params, sessionId) => {
        if (method === 'Accessibility.getFullAXTree') {
          if (sessionId === 'S-agent') {
            return {
              nodes: [
                { nodeId: '1', role: { type: 'role', value: 'RootWebArea' }, childIds: ['2'] },
                { nodeId: '2', role: { type: 'role', value: 'textbox' }, name: { type: 'string', value: 'Card number' }, backendDOMNodeId: 301 },
              ],
            }
          }
          return {
            nodes: [
              { nodeId: '1', role: { type: 'role', value: 'RootWebArea' }, childIds: ['2', '3'] },
              { nodeId: '2', role: { type: 'role', value: 'heading' }, name: { type: 'string', value: 'Pay' }, backendDOMNodeId: 10 },
              { nodeId: '3', role: { type: 'role', value: 'Iframe' }, name: { type: 'string', value: 'Secure card' }, backendDOMNodeId: 20 },
            ],
          }
        }
        if (method === 'DOM.describeNode') return { node: { frameId: 'F1' } }
        if (method === 'Page.getFrameTree') {
          return sessionId === 'S-agent'
            ? { frameTree: { frame: { id: 'F1', loaderId: 'LF' } } }
            : { frameTree: { frame: { id: 'main', loaderId: 'L1', url: 'https://shop.test/' } } }
        }
        if (method === 'DOM.resolveNode') return { object: { objectId: `obj-${sessionId ?? 'root'}-${(params as any)?.backendNodeId}` } }
        return undefined
      }),
    )
  }

  test('snapshot, second consumer attach + detach, resolveRef still goes to the agent session', async () => {
    const transport = scriptedPage()
    const host = makeHost({ tabs: [tab('t1')], acquire: () => transport })
    hosts.push(host)
    const sessions = new PageSessions(host)
    const page = await sessions.get('t1')

    attach(transport, 'S-agent')
    await settle()
    const snap = await page.observer.snapshot()
    const line = snap.text.split('\n').find((l) => l.includes('Card number')) as string
    expect(line).toBeTruthy()
    const ref = /\[ref=(e\d+)\]/.exec(line)?.[1] as string

    const resolvedBefore = await page.observer.resolveRef(ref)
    expect(resolvedBefore.backendNodeId).toBe(301)

    // A second consumer (vault, recorder) attaches to the payment iframe and later detaches.
    attach(transport, 'S-vault')
    await settle()
    const mid = await page.observer.resolveRef(ref)
    detach(transport, 'S-vault')
    await settle()
    const after = await page.observer.resolveRef(ref)

    for (const r of [mid, after]) {
      expect(r.backendNodeId).toBe(301)
      // the session handed back is bound to the agent's session id: commands through it carry sessionId S-agent
      await r.session.DOM.resolveNode({ backendNodeId: r.backendNodeId })
      expect(transport.calls.at(-1)).toMatchObject({ method: 'DOM.resolveNode', sessionId: 'S-agent' })
    }
    // the agent never talked to the other consumer's session
    expect(transport.calls.some((c) => c.sessionId === 'S-vault')).toBe(false)
    sessions.dispose()
  })
})
