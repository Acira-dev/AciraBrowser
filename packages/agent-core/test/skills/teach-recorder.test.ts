// SPDX-License-Identifier: AGPL-3.0-only
// The recorder against a fake CDP transport: what it installs, who may report to it, how it stops, and that the page
// script's field classification is never weaker than A's `classifyField` (parity table, run in a plain vm sandbox).
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CdpTransport } from '../../src/contracts'
import { classifyField } from '../../src/cdp/target-facts'
import { buildRecorderScript } from '../../src/skills/teach/page-script'
import { TEACH_BINDING, TEACH_WORLD, TeachRecorder } from '../../src/skills/teach/recorder'
import type { StopReason } from '../../src/skills/teach/types'

class FakeTransport implements CdpTransport {
  sent: Array<{ method: string; params?: Record<string, unknown> }> = []
  handlers = new Map<string, Set<(p: any, s: string) => void>>()
  released = 0
  failOn?: string
  async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    this.sent.push({ method, params })
    if (this.failOn === method) throw new Error(`boom ${method}`)
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } } as T
    if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script-1' } as T
    return {} as T
  }
  on(event: string, handler: (p: any, s: string) => void): () => void {
    let set = this.handlers.get(event)
    if (!set) this.handlers.set(event, (set = new Set()))
    set.add(handler)
    return () => set!.delete(handler)
  }
  epoch(): number {
    return 1
  }
  release(): void {
    this.released++
  }
  emit(event: string, params: unknown): void {
    for (const h of [...(this.handlers.get(event) ?? [])]) h(params, '')
  }
  methods(): string[] {
    return this.sent.map((s) => s.method)
  }
  listeners(): number {
    return [...this.handlers.values()].reduce((n, s) => n + s.size, 0)
  }
}

const ISOLATED = 7
const MAIN_WORLD = 1
const SHOP = 'https://shop.example'
const click = (name: string) => JSON.stringify({ k: 'click', role: 'button', name, tag: 'button', type: 'button', submits: false, url: `${SHOP}/p` })

function rig(over: Partial<ConstructorParameters<typeof TeachRecorder>[0]> = {}) {
  const t = new FakeTransport()
  const stopped: StopReason[] = []
  const activity: Array<{ steps: number }> = []
  const rec = new TeachRecorder({ transport: t, startUrl: `${SHOP}/p`, onStopped: (r) => void stopped.push(r), onActivity: (a) => void activity.push(a), ...over })
  const world = () => {
    t.emit('Runtime.executionContextCreated', { context: { id: MAIN_WORLD, name: '', auxData: { isDefault: true } } })
    t.emit('Runtime.executionContextCreated', { context: { id: ISOLATED, name: TEACH_WORLD, auxData: { isDefault: false } } })
  }
  return { t, rec, stopped, activity, world }
}

afterEach(() => vi.useRealTimers())

describe('start', () => {
  it('installs the passive script in an isolated world, through a binding that exists only there', async () => {
    const { t, rec } = rig()
    await rec.start()
    expect(t.methods()).toEqual(['Page.enable', 'Runtime.enable', 'Page.getFrameTree', 'Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument'])
    expect(t.sent.find((s) => s.method === 'Runtime.addBinding')!.params).toEqual({ name: TEACH_BINDING, executionContextName: TEACH_WORLD })
    const add = t.sent.find((s) => s.method === 'Page.addScriptToEvaluateOnNewDocument')!.params!
    expect(add.worldName).toBe(TEACH_WORLD)
    expect(add.runImmediately).toBe(true)
    expect(String(add.source)).toContain(JSON.stringify(TEACH_BINDING))
    // it only listens: nothing that sends input, evaluates in the page's own world or changes the page
    expect(t.methods().some((m) => m.startsWith('Input.') || m.startsWith('DOM.') || m === 'Runtime.callFunctionOn')).toBe(false)
    expect(rec.recording).toBe(true)
  })

  it('a failure while starting releases the lease and throws', async () => {
    const { t, rec } = rig()
    t.failOn = 'Runtime.addBinding'
    await expect(rec.start()).rejects.toThrow('boom')
    expect(t.released).toBe(1)
    expect(rec.recording).toBe(false)
    expect(t.listeners()).toBe(0)
  })

  it('cannot be started twice', async () => {
    const { rec } = rig()
    await rec.start()
    await expect(rec.start()).rejects.toThrow('already started')
  })
})

describe('who may report', () => {
  it('only the recorder\'s own isolated world: the page (main world), unknown contexts and other bindings are ignored', async () => {
    const { t, rec, world, activity } = rig()
    await rec.start()
    world()
    const call = (executionContextId: number, name = TEACH_BINDING, payload: unknown = click('Buy')) => t.emit('Runtime.bindingCalled', { name, payload, executionContextId })
    call(MAIN_WORLD) // a hostile page cannot reach the binding, but even a forged call from its context is ignored
    call(999)
    call(ISOLATED, 'somethingElse')
    call(ISOLATED, TEACH_BINDING, 42)
    expect(rec.stepCount).toBe(0)
    call(ISOLATED)
    expect(rec.stepCount).toBe(1)
    expect(activity).toEqual([{ steps: 1 }]) // a count, never content
    t.emit('Runtime.executionContextDestroyed', { executionContextId: ISOLATED })
    call(ISOLATED, TEACH_BINDING, click('Again'))
    expect(rec.stepCount).toBe(1)
  })

  it('a page cannot make the recorder keep a secret even if it forges a perfect message from the right world', async () => {
    const { t, rec, world } = rig()
    await rec.start()
    world()
    t.emit('Runtime.bindingCalled', {
      name: TEACH_BINDING,
      executionContextId: ISOLATED,
      payload: JSON.stringify({ k: 'type', url: `${SHOP}/login`, value: 'hunter2', field: { tag: 'input', type: 'password', role: 'textbox', label: 'Password', autocomplete: 'current-password', id: 'p', name: 'password' } }),
    })
    expect(JSON.stringify(rec.steps())).not.toContain('hunter2')
  })

  it('follows the main frame\'s navigations only', async () => {
    const { t, rec, world } = rig()
    await rec.start()
    world()
    t.emit('Page.frameNavigated', { frame: { id: 'child', parentId: 'main-frame', url: 'https://ads.example/x' } })
    expect(rec.stepCount).toBe(0)
    t.emit('Page.frameNavigated', { frame: { id: 'main-frame', url: `${SHOP}/checkout?x=1` } })
    expect(rec.steps()[0]).toMatchObject({ kind: 'navigate', url: `${SHOP}/checkout`, cause: 'user' })
    t.emit('Page.navigatedWithinDocument', { frameId: 'child', url: `${SHOP}/spa` })
    expect(rec.stepCount).toBe(1)
    t.emit('Page.navigatedWithinDocument', { frameId: 'main-frame', url: `${SHOP}/spa/step2` })
    expect(rec.steps()[1]).toMatchObject({ kind: 'navigate', url: `${SHOP}/spa/step2`, cause: 'spa' })
  })
})

describe('stop', () => {
  it('removes everything it installed, releases the lease once, and ignores later events', async () => {
    const { t, rec, world, stopped } = rig()
    await rec.start()
    world()
    t.emit('Runtime.bindingCalled', { name: TEACH_BINDING, executionContextId: ISOLATED, payload: click('Save') })
    const steps = await rec.stop()
    expect(steps).toHaveLength(1)
    expect(t.sent.filter((s) => s.method === 'Page.removeScriptToEvaluateOnNewDocument')).toEqual([{ method: 'Page.removeScriptToEvaluateOnNewDocument', params: { identifier: 'script-1' } }])
    expect(t.sent.some((s) => s.method === 'Runtime.evaluate' && String(s.params?.expression).includes('__aciraTeachOff') && s.params?.contextId === ISOLATED)).toBe(true)
    expect(t.methods()).toContain('Runtime.removeBinding')
    expect(t.released).toBe(1)
    expect(t.listeners()).toBe(0)
    t.emit('Runtime.bindingCalled', { name: TEACH_BINDING, executionContextId: ISOLATED, payload: click('Late') })
    expect(rec.stepCount).toBe(1)
    await rec.stop()
    expect(t.released).toBe(1) // idempotent
    expect(stopped).toEqual([]) // the caller's own stop is not "stopped by something else"
    expect(rec.stopReason).toBe('user')
  })

  it('a tab that closes under it: no clean-up traffic to a dead page, lease released, the owner is told', async () => {
    const { t, rec, stopped } = rig()
    await rec.start()
    const before = t.sent.length
    await rec.handleGone('tab_closed')
    expect(t.sent.length).toBe(before)
    expect(t.released).toBe(1)
    expect(stopped).toEqual(['tab_closed'])
    expect(rec.recording).toBe(false)
  })

  it('stops by itself at the step cap and at the time cap', async () => {
    const a = rig({ limits: { maxSteps: 2 } })
    await a.rec.start()
    a.world()
    for (const n of ['A', 'B']) a.t.emit('Runtime.bindingCalled', { name: TEACH_BINDING, executionContextId: ISOLATED, payload: JSON.stringify({ k: 'click', role: 'button', name: n, tag: 'button', type: 'button', submits: false, url: `${SHOP}/p` }) })
    a.t.emit('Runtime.bindingCalled', { name: TEACH_BINDING, executionContextId: ISOLATED, payload: JSON.stringify({ k: 'click', role: 'button', name: 'C', tag: 'button', type: 'button', submits: false, url: `${SHOP}/p` }) })
    await vi.waitFor(() => expect(a.stopped).toEqual(['limit']))
    expect(a.rec.stepCount).toBe(2)

    vi.useFakeTimers()
    const b = rig({ limits: { maxMs: 5000 } })
    await b.rec.start()
    await vi.advanceTimersByTimeAsync(5001)
    expect(b.stopped).toEqual(['time'])
    expect(b.t.released).toBe(1)
  })
})

describe('the page script', () => {
  it('is passive: no preventDefault, no stopPropagation, no dispatching, no network, no storage', () => {
    const src = buildRecorderScript({ binding: TEACH_BINDING })
    for (const bad of ['preventDefault', 'stopPropagation', 'stopImmediatePropagation', 'dispatchEvent', 'fetch(', 'XMLHttpRequest', 'sendBeacon', 'localStorage', 'sessionStorage', 'document.cookie', 'eval(', 'new Function', 'innerHTML', 'appendChild', 'insertBefore', '.click()', '.focus()']) {
      expect(src, bad).not.toContain(bad)
    }
    expect(src).toContain('isTrusted')
    expect(src).toContain('passive: true')
    expect(buildRecorderScript({ binding: 'b' })).toContain('"trustSynthetic":false')
    expect(buildRecorderScript({ binding: 'b', trustSynthetic: true })).toContain('"trustSynthetic":true')
  })

  it('never reads a value before it has decided the field is not sensitive', () => {
    const src = buildRecorderScript({ binding: TEACH_BINDING })
    // the only reads of .value / innerText for content are inside the `else` of the sensitivity check
    const typeBranch = src.slice(src.indexOf("var sens = r.c.credential"))
    const firstRead = typeBranch.search(/el\.value|root\.innerText/)
    const guard = typeBranch.indexOf('if (sens) o.sensitive = sens;')
    expect(guard).toBeGreaterThanOrEqual(0)
    expect(firstRead).toBeGreaterThan(guard)
    expect(typeBranch.slice(guard, firstRead)).toContain('else')
  })

  /** Runs the script in a bare vm context (no document): it exposes classify() for the parity check. */
  function pageClassify(): (info: Record<string, unknown>) => { credential: boolean; payment: boolean; otp: boolean } {
    const sandbox: Record<string, unknown> = {}
    sandbox.globalThis = sandbox
    vm.createContext(sandbox)
    vm.runInContext(buildRecorderScript({ binding: TEACH_BINDING, expose: true }), sandbox)
    return (sandbox.__aciraTeachTest as { classify: never }).classify
  }

  const base = { tag: 'input', type: 'text', autocomplete: '', id: '', name: '', placeholder: '', ariaLabel: '', labelsText: '', roleAttr: '', isEditable: false }
  const table: Array<Partial<typeof base>> = [
    { type: 'password' }, { type: 'password', labelsText: 'Password' }, { autocomplete: 'current-password' }, { autocomplete: 'new-password' }, { autocomplete: 'one-time-code' },
    { name: 'password' }, { name: 'user_pwd' }, { id: 'passcode' }, { placeholder: 'Enter PIN' }, { ariaLabel: 'Two-factor code' }, { name: 'otp' }, { name: 'totp_code' }, { labelsText: 'Verification code' },
    { labelsText: 'Security code' }, { autocomplete: 'cc-number' }, { autocomplete: 'cc-csc' }, { autocomplete: 'cc-exp' }, { name: 'cardnumber' }, { name: 'card_number' }, { name: 'cvv' }, { name: 'cvc' },
    { labelsText: 'Card number' }, { labelsText: 'Expiry date' }, { labelsText: 'Exp month' }, { name: 'iban' }, { name: 'ccnum' }, { placeholder: 'CC number' }, { labelsText: 'Name on card' },
    // ordinary fields that must stay recordable
    { name: 'name', labelsText: 'Your name' }, { type: 'email', labelsText: 'Email address' }, { labelsText: 'Search the site' }, { name: 'q', type: 'search' }, { labelsText: 'Coupon code' },
    { labelsText: 'ZIP code' }, { labelsText: 'Message' }, { tag: 'textarea', labelsText: 'Notes' }, { labelsText: 'Noise cancellation' }, { labelsText: 'Cc' }, { type: 'checkbox', name: 'password_reminder' },
    { type: 'submit', name: 'password' }, { tag: 'input', type: 'text', labelsText: 'Shipping address' }, { labelsText: 'Company' }, { tag: 'div', isEditable: true, ariaLabel: 'Message body' },
  ]

  it('is never weaker than classifyField on the parity table, and equal on the ordinary fields', () => {
    const page = pageClassify()
    let ordinaryChecked = 0
    for (const partial of table) {
      const info = { ...base, ...partial }
      const node = classifyField({ ...info, roleAttr: info.roleAttr })
      const p = page(info)
      const nodeFlag = node.isCredentialField || node.isPaymentField || node.isOtpField
      const pageFlag = p.credential || p.payment || p.otp
      expect(pageFlag || !nodeFlag, JSON.stringify(partial)).toBe(true) // the page flags at least everything Node flags
      if (!nodeFlag) {
        expect(pageFlag, `over-flagged ${JSON.stringify(partial)}`).toBe(false) // and does not over-flag ordinary fields
        ordinaryChecked++
      }
      expect(p.payment === node.isPaymentField && p.otp === node.isOtpField, JSON.stringify(partial)).toBe(true)
    }
    expect(ordinaryChecked).toBeGreaterThan(10)
  })
})
