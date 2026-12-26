// SPDX-License-Identifier: AGPL-3.0-only
// CLICKMARK (founder, 10 Dec: "you rarely see what exactly he's clicking on"): the agent's input layer tells the browser's pointer overlay what it is about to click, type into or select,
// with the element's box, so the person sees WHERE and WHAT. The marks are decoration: they come from the reads the action already makes (no extra wait), they never change what is
// sent to the page, and an overlay that fails never fails the action. Driven here over a fake page that records every CDP call in order.
import { describe, expect, it } from 'vitest'
import { Input, cssViewport, visibleCentre } from '../../src/cdp/input/input'
import type { TargetMark } from '../../src/cdp/page-port'
import { FrameRegistry } from '../../src/cdp/observer/frames'
import { PageSession } from '../../src/cdp/page-sessions'
import type { ProtocolApi } from '../../src/cdp/protocol'

interface El { node: number; tag: string; type: string; editable: boolean; value: string }

/** A page of a few elements, each a 50 x 20 box at x = node * 100: every call is logged (`calls`), marks are logged in the same list. */
function world(opts: { throwingOverlay?: boolean; holdQuads?: boolean } = {}) {
  const els = new Map<string, El>()
  const add = (ref: string, tag: string, type = '', editable = false) => els.set(ref, { node: els.size + 1, tag, type, editable, value: '' })
  const byNode = (n: number) => [...els.values()].find((e) => e.node === n)!
  const calls: string[] = []
  const marks: TargetMark[] = []
  let focused: El | undefined
  let release: () => void = () => undefined
  const held = new Promise<void>((r) => { release = r })
  const respond = (domain: string, method: string, p: any): unknown => {
    if (domain === 'DOM' && method === 'resolveNode') return { object: { objectId: `obj:${p.backendNodeId}` } }
    if (domain === 'DOM' && method === 'getContentQuads') {
      calls.push(`quads:${p.backendNodeId}`)
      const x = p.backendNodeId * 100, quads = { quads: [[x, 10, x + 50, 10, x + 50, 30, x, 30]] }
      return opts.holdQuads ? held.then(() => quads) : quads
    }
    if (domain === 'DOM' && method === 'focus') { focused = byNode(p.backendNodeId); calls.push('focus'); return {} }
    if (domain === 'Runtime' && method === 'callFunctionOn') {
      const el = byNode(Number(String(p.objectId).split(':')[1]))
      const fn: string = p.functionDeclaration
      if (fn.includes('tag:(this.tagName')) return { result: { value: { tag: el.tag, type: el.type, disabled: false, readOnly: false, editable: el.editable } } }
      if (fn.includes('selectedIndex')) { calls.push('select'); return { result: { value: { ok: true, label: 'Two', value: '2', index: 1 } } } }
      if (p.arguments?.length === 2) return { result: { value: { ok: true } } } // the hit test
      return { result: { value: el.value } }
    }
    if (domain === 'Input' && method === 'dispatchMouseEvent') {
      calls.push(`mouse:${p.type}`)
      if (p.type === 'mousePressed') focused = byNode(Math.floor(p.x / 100))
      return {}
    }
    if (domain === 'Input' && method === 'dispatchKeyEvent') {
      calls.push(`key:${p.type}`)
      if (focused && p.type === 'char' && typeof p.text === 'string') focused.value += p.text
      if (focused && p.type === 'keyDown' && p.key === 'Backspace') focused.value = ''
      return {}
    }
    if (domain === 'Input' && method === 'insertText') { calls.push('insertText'); if (focused) focused.value += p.text; return {} }
    return {}
  }
  const session = new Proxy({}, { get: (_t, domain: string) => new Proxy({}, { get: (_u, method: string) => async (params: any) => respond(domain, method, params) }) }) as unknown as ProtocolApi
  const other = new Proxy({}, { get: (_t, domain: string) => new Proxy({}, { get: (_u, method: string) => async (params: any) => respond(domain, method, params) }) }) as unknown as ProtocolApi
  const page = {
    getSession: async () => ({ session, sessionId: '', url: '' }),
    currentUrl: async () => undefined,
    showTarget(s: ProtocolApi, mark: TargetMark) {
      if (opts.throwingOverlay) throw new Error('the overlay is gone')
      calls.push(`MARK:${mark.kind}`)
      marks.push({ ...mark, ...(s === other ? { box: undefined, kind: mark.kind } : {}) })
    },
  }
  const observer = { resolveRef: async (ref: string) => ({ session, backendNodeId: els.get(ref)!.node }) }
  const input = new Input(observer as never, page as never)
  return { add, els, calls, marks, input, session, other, release }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('the agent tells the pointer overlay what it acts on', () => {
  it('a click: the element\'s box (the same read that gave the press point) is marked once, before the press, and the press is unchanged', async () => {
    const w = world()
    w.add('buy', 'button', 'submit')
    const out = await w.input.click('buy')
    expect(out).toMatchObject({ method: 'mouse', point: { x: 125, y: 20 } })
    expect(w.marks).toEqual([{ kind: 'click', box: { x: 100, y: 10, width: 50, height: 20 } }])
    const at = w.calls.indexOf('MARK:click')
    expect(at).toBeGreaterThan(w.calls.lastIndexOf('quads:1')) // no read after the mark: it is drawn from the reads the click made
    expect(w.calls.indexOf('mouse:mousePressed')).toBeGreaterThan(at)
    expect(w.calls.filter((c) => c.startsWith('mouse:'))).toEqual(['mouse:mouseMoved', 'mouse:mousePressed', 'mouse:mouseReleased'])
  })

  it('typing: the field is marked before the focusing press, and "end" follows the last key', async () => {
    const w = world()
    w.add('name', 'input', 'text')
    const out = await w.input.fill('name', 'Ada')
    expect(out.verified).toBe(true)
    expect(w.marks).toEqual([{ kind: 'type', box: { x: 100, y: 10, width: 50, height: 20 } }, { kind: 'end' }])
    const typeAt = w.calls.indexOf('MARK:type'), endAt = w.calls.indexOf('MARK:end')
    expect(typeAt).toBeLessThan(w.calls.indexOf('mouse:mousePressed'))
    expect(endAt).toBeGreaterThan(w.calls.lastIndexOf('key:keyUp'))
  })

  it('a refused fill still says "end" (the overlay lets the field go) and nothing was typed', async () => {
    const w = world()
    w.add('pick', 'select')
    await expect(w.input.fill('pick', 'x')).rejects.toMatchObject({ code: 'invalid_args' })
    expect(w.marks).toEqual([{ kind: 'end' }])
    expect(w.calls.some((c) => c.startsWith('key:') || c.startsWith('mouse:'))).toBe(false)
  })

  it('a native select (set by script, no pointer): marked "select" with its box from one read nobody waits for', async () => {
    const w = world({ holdQuads: true })
    w.add('qty', 'select')
    await expect(w.input.selectOption('qty', 'Two')).resolves.toMatchObject({ label: 'Two' }) // done while the read is still out
    expect(w.calls).toContain('select')
    expect(w.marks).toEqual([])
    w.release(); await flush()
    expect(w.marks).toEqual([{ kind: 'select', box: { x: 100, y: 10, width: 50, height: 20 } }])
    expect(w.calls.filter((c) => c.startsWith('quads:'))).toEqual(['quads:1']) // one read
  })

  it('an overlay that throws never fails or changes the action', async () => {
    const w = world({ throwingOverlay: true })
    w.add('buy', 'button', 'submit')
    w.add('name', 'input', 'text')
    w.add('qty', 'select')
    await expect(w.input.click('buy')).resolves.toMatchObject({ method: 'mouse' })
    await expect(w.input.fill('name', 'Ada')).resolves.toMatchObject({ verified: true })
    await expect(w.input.selectOption('qty', 'Two')).resolves.toMatchObject({ label: 'Two' })
    await flush()
  })

  it('a page port with no overlay (another host, a test) costs nothing: no extra read', async () => {
    const w = world()
    w.add('qty', 'select')
    const bare = new Input({ resolveRef: async () => ({ session: w.session, backendNodeId: 1 }) } as never, { getSession: async () => ({ session: w.session, sessionId: '', url: '' }) } as never)
    await bare.selectOption('qty', 'Two')
    await flush()
    expect(w.calls.filter((c) => c.startsWith('quads:'))).toEqual([])
  })
})

describe('TRUE TARGET: where the wheel goes', () => {
  it('the viewport in CSS px: cssLayoutViewport when the browser gives it, else the device-px one divided by the device scale (a 2x screen put the "middle" in the bottom-right corner)', async () => {
    const api = (metrics: unknown, dpr = 2) => new Proxy({}, { get: (_t, d: string) => new Proxy({}, { get: (_u, m: string) => async () => (d === 'Page' && m === 'getLayoutMetrics' ? metrics : d === 'Runtime' ? { result: { value: dpr } } : {}) }) }) as never
    expect(await cssViewport(api({ cssLayoutViewport: { clientWidth: 1200, clientHeight: 800 }, layoutViewport: { clientWidth: 2400, clientHeight: 1600 } }))).toEqual({ width: 1200, height: 800 })
    expect(await cssViewport(api({ layoutViewport: { clientWidth: 2400, clientHeight: 1600 } }))).toEqual({ width: 1200, height: 800 })
  })
  it('a container partly off the page is wheeled in the middle of the part a person sees; one wholly off it has none', () => {
    const view = { width: 1000, height: 800 }
    expect(visibleCentre({ x: 100, y: 700, width: 400, height: 1500 }, view)).toEqual({ x: 300, y: 749 })
    expect(visibleCentre({ x: -200, y: -300, width: 2400, height: 2000 }, view)).toEqual({ x: 500, y: 400 })
    expect(visibleCentre({ x: 100, y: 900, width: 400, height: 300 }, view)).toBeUndefined()
  })
})

describe('PageSession.showTarget: the host gets the marks of the page\'s own session only', () => {
  it('the frame registry\'s root (what a ref resolves to in the main frame) is the page\'s own session; an out-of-process frame\'s is not', () => {
    // the real registry, over a transport that does nothing: its root and an OOPIF session are told apart
    const transport = { send: async () => ({}), on: () => () => undefined, epoch: () => 1 } as never
    const frames = new FrameRegistry(transport)
    const root = frames.resolveFrameTarget(undefined).session
    expect(frames.isRootSession(root)).toBe(true)
    expect(frames.isRootSession(frames.resolveFrameTarget('same-process-frame').session)).toBe(true)
    expect(frames.isRootSession({} as never)).toBe(false)
    expect(frames.oopifFrameOf(root)).toBeUndefined()
  })

  it('a box in a frame of another site (a card form) is placed on the page by where that frame sits; the marks after it wait, so their order holds; a frame that cannot be placed is not marked', async () => {
    const seen: TargetMark[] = []
    const page = new PageSession('t1', { showAgentTarget: (_t: string, m: TargetMark) => seen.push(m) } as never, 'acira-agent' as never) as unknown as { api: unknown; frames: unknown; showTarget(s: unknown, m: TargetMark): void }
    const root = {}, card = {}, lost = {}
    let release: (v: unknown) => void = () => undefined
    page.api = root
    page.frames = {
      isRootSession: (s: unknown) => s === root,
      oopifFrameOf: (s: unknown) => (s === card ? 'pay-frame' : s === lost ? 'gone-frame' : undefined),
      contentOffset: (id: string) => (id === 'gone-frame' ? Promise.resolve(undefined) : new Promise((r) => { release = r })),
    }
    page.showTarget(card, { kind: 'type', box: { x: 10, y: 20, width: 100, height: 30 } })
    page.showTarget(card, { kind: 'end' })
    page.showTarget(root, { kind: 'click', box: { x: 1, y: 2, width: 5, height: 6 } })
    expect(seen).toEqual([]) // all wait behind the frame's mark
    await flush(); expect(seen).toEqual([]) // the frame's place is still being read
    release({ x: 200, y: 300 }); await flush()
    expect(seen).toEqual([{ kind: 'type', box: { x: 210, y: 320, width: 100, height: 30 } }, { kind: 'end' }, { kind: 'click', box: { x: 1, y: 2, width: 5, height: 6 } }])
    page.showTarget(lost, { kind: 'click', box: { x: 1, y: 1, width: 9, height: 9 } })
    page.showTarget({}, { kind: 'click', box: { x: 1, y: 1, width: 9, height: 9 } }) // not the page's session and no known frame
    await flush()
    expect(seen).toHaveLength(3)
    page.showTarget(root, { kind: 'end' })
    expect(seen).toHaveLength(4) // nothing waiting any more: at once again
  })

  it('forwards to host.showAgentTarget for the root session, drops an out-of-process frame\'s, and swallows a host that throws', () => {
    const seen: unknown[] = []
    const host = { showAgentTarget: (tabId: string, mark: TargetMark) => seen.push([tabId, mark]), onTabClosed: () => () => undefined } as never
    const page = new PageSession('t1', host, 'acira-agent' as never) as unknown as { api: unknown; frames: unknown; showTarget(s: unknown, m: TargetMark): void }
    const root = {}, refRoot = {}, frame = {}
    page.api = root
    // a ref resolves to the frame registry's own root session: another object over the same page session (the first real run showed no box at all without this)
    page.frames = { isRootSession: (s: unknown) => s === refRoot }
    page.showTarget(root, { kind: 'click', box: { x: 1, y: 2, width: 3, height: 4 } })
    page.showTarget(refRoot, { kind: 'type', box: { x: 5, y: 6, width: 7, height: 8 } })
    page.showTarget(frame, { kind: 'click', box: { x: 9, y: 9, width: 9, height: 9 } })
    expect(seen).toEqual([['t1', { kind: 'click', box: { x: 1, y: 2, width: 3, height: 4 } }], ['t1', { kind: 'type', box: { x: 5, y: 6, width: 7, height: 8 } }]])
    const angry = new PageSession('t1', { showAgentTarget: () => { throw new Error('gone') } } as never, 'acira-agent' as never) as unknown as { api: unknown; showTarget(s: unknown, m: TargetMark): void }
    angry.api = root
    expect(() => angry.showTarget(root, { kind: 'end' })).not.toThrow()
  })
})
