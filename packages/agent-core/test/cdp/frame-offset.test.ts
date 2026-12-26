import { describe, expect, test } from 'vitest'
import { FrameRegistry } from '../../src/cdp/observer/frames'
import type { ProtocolApi } from '../../src/cdp/protocol'
import { describeElement, type RawElementInfo } from '../../src/cdp/target-facts'
import { FakeTransport } from '../tools/fakes'

// NG-1: an element inside a cross-origin iframe reports a rect relative to that frame's viewport (its script cannot climb out through
// frameElement), so the approval highlight landed in the wrong place for Stripe / PayPal checkout frames. The missing offset comes from the
// parent session (DOM.getFrameOwner + DOM.getContentQuads), recursively for nested frames.

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const attach = (t: FakeTransport, sessionId: string, targetId: string) =>
  t.emit('Target.attachedToTarget', { sessionId, targetInfo: { type: 'iframe', targetId }, waitingForDebugger: false })
const quad = (x: number, y: number, w = 200, h = 100): number[] => [x, y, x + w, y, x + w, y + h, x, y + h]

/** Owners by `${sessionId}|${frameId}` -> backendNodeId; content quads by `${sessionId}|${backendNodeId}`. A missing owner entry throws like CDP does. */
function responder(owners: Record<string, number>, quads: Record<string, number[]>) {
  return (method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'DOM.getFrameOwner') {
      const id = owners[`${sessionId ?? ''}|${String(params?.frameId)}`]
      return id === undefined ? new Error('Frame with the given id was not found.') : { backendNodeId: id }
    }
    if (method === 'DOM.getBoxModel') {
      const q = quads[`${sessionId ?? ''}|${String(params?.backendNodeId)}`]
      return q ? { model: { content: q } } : new Error('Could not compute box model.')
    }
    return {}
  }
}

describe('FrameRegistry.contentOffset', () => {
  test('a cross-origin iframe in the main frame: the owner element content box', async () => {
    const t = new FakeTransport(responder({ '|F1': 10 }, { '|10': quad(120, 340) }))
    const frames = new FrameRegistry(t)
    attach(t, 'S1', 'F1')
    await settle()
    expect(await frames.contentOffset('F1')).toEqual({ x: 120, y: 340 })
  })

  test('a same-process frame (no OOPIF session) is found through the page session too', async () => {
    const t = new FakeTransport(responder({ '|F9': 7 }, { '|7': quad(15, 25) }))
    const frames = new FrameRegistry(t)
    expect(await frames.contentOffset('F9')).toEqual({ x: 15, y: 25 })
  })

  test('a nested cross-origin frame adds every ancestor frame offset', async () => {
    const t = new FakeTransport(
      responder(
        { '|F1': 10, 'S1|F2': 20 }, // F1's owner sits in the main document, F2's owner inside F1
        { '|10': quad(100, 50), 'S1|20': quad(10, 20) },
      ),
    )
    const frames = new FrameRegistry(t)
    attach(t, 'S1', 'F1')
    attach(t, 'S2', 'F2')
    await settle()
    expect(await frames.contentOffset('F2')).toEqual({ x: 110, y: 70 })
  })

  test('an unresolvable chain is undefined, never a guess', async () => {
    const t = new FakeTransport(responder({}, {}))
    const frames = new FrameRegistry(t)
    attach(t, 'S1', 'F1')
    await settle()
    expect(await frames.contentOffset('F1')).toBeUndefined()
  })

  test('a chain whose middle frame cannot be located is undefined', async () => {
    const t = new FakeTransport(responder({ 'S1|F2': 20 }, { 'S1|20': quad(10, 20) })) // F1 itself has no owner anywhere
    const frames = new FrameRegistry(t)
    attach(t, 'S1', 'F1')
    attach(t, 'S2', 'F2')
    await settle()
    expect(await frames.contentOffset('F2')).toBeUndefined()
  })
})

describe('describeElement: the highlight rect of an element in a cross-origin frame', () => {
  const info = (over: Partial<RawElementInfo>): RawElementInfo => ({
    tag: 'button',
    type: 'submit',
    autocomplete: '',
    id: 'pay',
    name: '',
    placeholder: '',
    ariaLabel: '',
    title: '',
    inputMode: '',
    labelsText: '',
    roleAttr: '',
    isEditable: false,
    ...over,
  })
  const sessionFor = (raw: RawElementInfo): ProtocolApi =>
    ({ Runtime: { callFunctionOn: async () => ({ result: { value: raw } }) } }) as unknown as ProtocolApi

  test('a cut walk is re-projected with the parent offset', async () => {
    const raw = info({ rect: { x: 30, y: 40, width: 80, height: 24 }, localRect: { x: 30, y: 40, width: 80, height: 24 }, cut: true })
    const facts = await describeElement({
      session: sessionFor(raw),
      objectId: 'o1',
      backendNodeId: 5,
      ref: 'e1',
      frameId: 'F1',
      frameOffset: async (id) => (id === 'F1' ? { x: 200, y: 310 } : undefined),
    })
    expect(facts.rect).toEqual({ x: 230, y: 350, width: 80, height: 24 })
  })

  test('a cut walk with no resolvable offset has no rect (no box beats a wrong box)', async () => {
    const raw = info({ rect: { x: 30, y: 40, width: 80, height: 24 }, localRect: { x: 30, y: 40, width: 80, height: 24 }, cut: true })
    const withoutResolver = await describeElement({ session: sessionFor(raw), objectId: 'o1', backendNodeId: 5, ref: 'e1', frameId: 'F1' })
    expect(withoutResolver.rect).toBeUndefined()
    const unresolved = await describeElement({
      session: sessionFor(raw),
      objectId: 'o1',
      backendNodeId: 5,
      ref: 'e1',
      frameId: 'F1',
      frameOffset: async () => undefined,
    })
    expect(unresolved.rect).toBeUndefined()
    const throwing = await describeElement({
      session: sessionFor(raw),
      objectId: 'o1',
      backendNodeId: 5,
      ref: 'e1',
      frameId: 'F1',
      frameOffset: async () => {
        throw new Error('detached')
      },
    })
    expect(throwing.rect).toBeUndefined()
  })

  test('an uncut walk (main frame, same-origin frames) keeps the page-computed rect and never asks for an offset', async () => {
    const raw = info({ rect: { x: 12, y: 34, width: 56, height: 20 }, localRect: { x: 2, y: 4, width: 56, height: 20 }, cut: false })
    let asked = 0
    const facts = await describeElement({
      session: sessionFor(raw),
      objectId: 'o1',
      backendNodeId: 5,
      ref: 'e1',
      frameOffset: async () => {
        asked++
        return { x: 999, y: 999 }
      },
    })
    expect(facts.rect).toEqual({ x: 12, y: 34, width: 56, height: 20 })
    expect(asked).toBe(0)
  })
})
