// SPDX-License-Identifier: AGPL-3.0-only
// The one documented exception to "every effect goes through the dispatcher": the Teach observer (src/skills/teach/observer.ts)
// may use the page debugger ONLY as a read-only observer of the person's own actions. These tests pin that down:
//   * static: nothing else in G's source names a CDP method or acquires the debugger; the observer names only a read-only
//     allowlist (no Input.*, DOM.*, navigation, emulation, network/fetch, ...), has exactly one Runtime.evaluate and it names a
//     contextId, and every send goes through one guarded door; the page script it installs mutates nothing and sends nothing out
//     except through its own binding;
//   * dynamic: with a fake debugger, everything sent is on the allowlist, page code runs only in the isolated world, and the
//     lease is given back.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CdpTransport } from '../../src/contracts'
import { OBSERVER_CDP_EVENTS, OBSERVER_CDP_METHODS, OBSERVER_LEASE_OWNER, TEACH_BINDING, TEACH_WORLD, TeachObserver, acquireObserverTransport } from '../../src/skills/teach/observer'
import { buildRecorderScript } from '../../src/skills/teach/page-script'

const SRC = path.resolve(__dirname, '..', '..', 'src')
const OBSERVER = path.join(SRC, 'skills', 'teach', 'observer.ts')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') walk(p, out)
    } else if (/\.(ts|tsx|mts|cts)$/.test(e.name)) out.push(p)
  }
  return out
}
// Block comments and whole-line / trailing line comments (not `://`), like Q's static checks.
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const text = (p: string) => strip(fs.readFileSync(p, 'utf8'))
const rel = (p: string) => path.relative(SRC, p).replace(/\\/g, '/')

const CDP_LITERAL = /['"`]((?:Accessibility|Animation|Audits|Browser|CSS|Debugger|DOM|DOMDebugger|DOMSnapshot|Emulation|Fetch|IO|Input|Log|Network|Overlay|Page|Performance|Runtime|Security|Storage|Target)\.[A-Za-z]+)['"`]/g
const literals = (s: string) => [...new Set([...s.matchAll(CDP_LITERAL)].map((m) => m[1]!))].sort()

describe('static: where the page debugger is touched', () => {
  const files = walk(SRC)

  it('only src/skills/teach/observer.ts names a CDP method or acquires the debugger, across everything G owns', () => {
    const mine = files.filter((f) => /^(mcp|scheduler|memory|skills)\//.test(rel(f)) && f !== OBSERVER)
    const offenders = mine.filter((f) => literals(text(f)).length > 0 || /\bacquireCdp\s*\(/.test(text(f)) || /\bwebContents\.debugger\b/.test(text(f)))
    expect(offenders.map(rel)).toEqual([])
  })

  it('the observer names only a read-only allowlist: no Input.*, DOM.*, navigation, emulation, network, fetch or target control', () => {
    const named = literals(text(OBSERVER))
    expect(named).toEqual([...OBSERVER_CDP_METHODS, ...OBSERVER_CDP_EVENTS].sort())
    for (const n of named) expect(n, n).not.toMatch(/^(Input|DOM|DOMDebugger|DOMSnapshot|Emulation|Fetch|Network|Target|Browser|CSS|Debugger|Overlay|IO|Storage|Security|Log|Animation|Audits|Accessibility|Performance)\./)
    // Page.* is limited to enabling events, reading the frame id, and installing/removing its OWN isolated-world script (+ two events).
    expect(named.filter((n) => n.startsWith('Page.'))).toEqual(['Page.addScriptToEvaluateOnNewDocument', 'Page.enable', 'Page.frameNavigated', 'Page.getFrameTree', 'Page.navigatedWithinDocument', 'Page.removeScriptToEvaluateOnNewDocument'])
    for (const banned of ['Page.navigate', 'Page.reload', 'Page.setDocumentContent', 'Page.setDownloadBehavior', 'Page.captureScreenshot', 'Runtime.callFunctionOn', 'Runtime.compileScript', 'Runtime.runScript']) expect(named).not.toContain(banned)
  })

  it('has exactly one Runtime.evaluate, it names a contextId, and every send goes through the single guarded door', () => {
    const s = text(OBSERVER)
    // (the allowlist entry and the guard's comparison also spell the name; only a call site passes it to this.cdp)
    const evals = s.split('\n').filter((l) => l.includes("'Runtime.evaluate'") && l.includes('this.cdp('))
    expect(evals).toHaveLength(1)
    expect(evals[0]).toContain('contextId')
    expect((s.match(/this\.transport\.send/g) ?? []).length).toBe(1) // inside cdp(), after the allowlist and isolated-world checks
    expect((s.match(/\bacquireCdp\s*\(/g) ?? []).length).toBe(1)
    expect((s.match(/\.release\(\)/g) ?? []).length).toBe(1)
    // nothing that reaches outside the debugger or touches the machine
    for (const spec of [...s.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!)) expect(spec, spec).toMatch(/^(\.\.\/\.\.\/contracts|\.\/page-script)$/)
  })

  it('the other teach modules never send on a transport', () => {
    const dir = path.join(SRC, 'skills', 'teach')
    for (const f of walk(dir).filter((x) => x !== OBSERVER)) expect(text(f), rel(f)).not.toMatch(/\btransport\s*\.\s*send\b|\.send\s*</)
  })

  it('the script installed in the page mutates nothing and sends nothing but through its own binding', () => {
    const src = buildRecorderScript({ binding: TEACH_BINDING })
    const forbidden: Array<[string, RegExp]> = [
      ['synthetic events', /dispatchEvent|\.click\(|\.focus\(|\.blur\(|\.submit\(|\.reset\(|execCommand|requestSubmit/],
      ['DOM writes', /setAttribute|removeAttribute|appendChild|insertBefore|insertAdjacent|innerHTML\s*=|outerHTML\s*=|removeChild|\.remove\(\)|createElement|document\.write|\.style\b|classList|scrollIntoView|scrollTo|\.select\(\)|setSelectionRange|\b(?:el|t|root|target|node|elem|input|form|doc|document)\.(?:value|checked|selectedIndex|textContent|innerText|disabled|title)\s*=[^=]/],
      ['network or storage', /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|localStorage|sessionStorage|document\.cookie|indexedDB|postMessage/],
      ['navigation or code eval', /location\s*(\.|=)\s*(assign|replace|reload|href\s*=)|\blocation\s*=[^=]|history\.(push|replace)State|\beval\s*\(|new\s+Function/],
    ]
    for (const [what, re] of forbidden) expect(src, what).not.toMatch(re)
    // listeners are passive and capture-phase only
    expect(src).toMatch(/passive:\s*true/)
  })
})

interface Sent {
  method: string
  params?: Record<string, any>
}

function fake(): CdpTransport & { sent: Sent[]; released: number; emit: (e: string, p: unknown) => void } {
  const handlers = new Map<string, Set<(p: any, s: string) => void>>()
  const t = {
    sent: [] as Sent[],
    released: 0,
    async send<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      t.sent.push({ method, params })
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } } as T
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'sid' } as T
      return {} as T
    },
    on(event: string, handler: (p: any, s: string) => void) {
      let set = handlers.get(event)
      if (!set) handlers.set(event, (set = new Set()))
      set.add(handler)
      return () => set!.delete(handler)
    },
    epoch: () => 1,
    release() {
      t.released++
    },
    emit(event: string, p: unknown) {
      for (const h of [...(handlers.get(event) ?? [])]) h(p, '')
    },
  }
  return t as unknown as CdpTransport & { sent: Sent[]; released: number; emit: (e: string, p: unknown) => void }
}

const noSink = { message: () => undefined, navigated: () => undefined }

describe('dynamic: what the observer sends', () => {
  it('sends only allowlisted methods; the script and binding live in the isolated world; evaluates only there; gives the lease back', async () => {
    const t = fake()
    const o = new TeachObserver(t)
    await o.attach(noSink)
    // the page's main world and a look-alike that is NOT isolated (isDefault true) must never become an evaluate target
    t.emit('Runtime.executionContextCreated', { context: { id: 1, name: '', auxData: { isDefault: true } } })
    t.emit('Runtime.executionContextCreated', { context: { id: 2, name: TEACH_WORLD, auxData: { isDefault: true } } })
    t.emit('Runtime.executionContextCreated', { context: { id: 3, name: 'someone-else', auxData: { isDefault: false } } })
    t.emit('Runtime.executionContextCreated', { context: { id: 9, name: TEACH_WORLD, auxData: { isDefault: false } } })
    await o.detach()

    for (const s of t.sent) expect(OBSERVER_CDP_METHODS as readonly string[], s.method).toContain(s.method)
    expect(t.sent.map((s) => s.method)).toEqual([
      'Page.enable',
      'Runtime.enable',
      'Page.getFrameTree',
      'Runtime.addBinding',
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.removeScriptToEvaluateOnNewDocument',
      'Runtime.evaluate',
      'Runtime.removeBinding',
    ])
    const add = t.sent.find((s) => s.method === 'Page.addScriptToEvaluateOnNewDocument')!
    expect(add.params?.worldName).toBe(TEACH_WORLD)
    expect(t.sent.find((s) => s.method === 'Runtime.addBinding')!.params).toEqual({ name: TEACH_BINDING, executionContextName: TEACH_WORLD })
    const ev = t.sent.filter((s) => s.method === 'Runtime.evaluate')
    expect(ev).toHaveLength(1)
    expect(ev[0]!.params?.contextId).toBe(9) // the isolated world only
    expect(String(ev[0]!.params?.expression)).toBe('globalThis.__aciraTeachOff && globalThis.__aciraTeachOff()')
    expect(t.released).toBe(1)
    await o.detach()
    expect(t.released).toBe(1) // idempotent
  })

  it('a page that is gone gets no cleanup traffic, but the lease is still released', async () => {
    const t = fake()
    const o = new TeachObserver(t)
    await o.attach(noSink)
    const before = t.sent.length
    await o.detach(false)
    expect(t.sent.length).toBe(before)
    expect(t.released).toBe(1)
  })

  it('the guard refuses input, DOM writes, navigation, and an evaluate outside the isolated world, even if code tried', async () => {
    const t = fake()
    const o = new TeachObserver(t) as unknown as { cdp: (m: string, p?: Record<string, unknown>) => Promise<unknown> }
    for (const m of ['Input.dispatchMouseEvent', 'Input.insertText', 'DOM.setFileInputFiles', 'DOM.setAttributeValue', 'Page.navigate', 'Emulation.setDeviceMetricsOverride', 'Runtime.callFunctionOn', 'Fetch.enable']) {
      expect(() => o.cdp(m, {}), m).toThrow(/may not send/)
    }
    expect(() => o.cdp('Runtime.evaluate', { expression: '1' })).toThrow(/isolated world/) // no contextId: the main world
    expect(() => o.cdp('Runtime.evaluate', { expression: '1', contextId: 1 })).toThrow(/isolated world/) // not one we learned
    expect(t.sent).toEqual([])
  })

  it('reports only what its own world says through its own binding; navigations pass through', async () => {
    const t = fake()
    const got: string[] = []
    const nav: Array<[string, boolean]> = []
    await new TeachObserver(t).attach({ message: (p) => void got.push(p), navigated: (u, s) => void nav.push([u, s]) })
    t.emit('Runtime.executionContextCreated', { context: { id: 9, name: TEACH_WORLD, auxData: { isDefault: false } } })
    t.emit('Runtime.bindingCalled', { name: TEACH_BINDING, executionContextId: 9, payload: '{"k":"click"}' })
    t.emit('Runtime.bindingCalled', { name: TEACH_BINDING, executionContextId: 1, payload: '{"k":"forged"}' }) // the page's world
    t.emit('Runtime.bindingCalled', { name: 'other', executionContextId: 9, payload: '{"k":"other"}' })
    t.emit('Page.frameNavigated', { frame: { id: 'main', url: 'https://a.example/x' } })
    t.emit('Page.frameNavigated', { frame: { id: 'kid', parentId: 'main', url: 'https://ads.example/' } }) // sub-frames ignored
    t.emit('Page.navigatedWithinDocument', { frameId: 'main', url: 'https://a.example/x#y' })
    expect(got).toEqual(['{"k":"click"}'])
    expect(nav).toEqual([
      ['https://a.example/x', false],
      ['https://a.example/x#y', true],
    ])
  })

  it('claims the debugger under its own lease owner name', async () => {
    const owners: Array<[string, string, unknown]> = []
    await acquireObserverTransport({ acquireCdp: async (id, owner, opts) => (owners.push([id, owner, opts]), null) }, 'tab-7')
    expect(owners).toEqual([['tab-7', OBSERVER_LEASE_OWNER, { observeOnly: true }]]) // attach + Page/Runtime only: no focus emulation on the person's own tab
    expect(OBSERVER_LEASE_OWNER).toBe('acira-teach')
  })
})
