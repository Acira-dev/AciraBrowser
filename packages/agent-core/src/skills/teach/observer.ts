// SPDX-License-Identifier: AGPL-3.0-only
// THE ONLY MODULE IN agent-core/src/skills/ THAT TALKS TO THE PAGE DEBUGGER. "Teach by showing" watches the person's OWN actions
// in the tab they chose; it never acts on the page. That is the single documented exception to "every effect goes through the
// dispatcher" (lead decision, 2026-11-16; registered in Q's static-checks S1/S4 for exactly this path), and it holds only because:
//   (a) all page-side code runs in an ISOLATED world (`Page.addScriptToEvaluateOnNewDocument {worldName}`); the one
//       `Runtime.evaluate` below targets an isolated-world `contextId` it learned from `Runtime.executionContextCreated`
//       (`auxData.isDefault === false`, our world's name), and is refused at runtime without one: never the page's main world;
//   (b) it sends NO input (`Input.*`), NO `DOM.*`, no navigation, no emulation, no network/fetch interception: every method it
//       may send is in OBSERVER_CDP_METHODS (checked at compile time by `ObserverMethod`, at run time by `cdp()`, and by the
//       static test test/skills/teach-observer.test.ts);
//   (c) it runs only between the person's explicit "Teach by showing" (TeachService.start, panel-only) and Stop / tab close /
//       limit, with a visible in-page indicator the service turns on first, and it releases the debugger lease in `detach()`;
//   (d) the page script (page-script.ts) never reads a password / card / one-time-code value, so nothing here can forward one.
// Everything else in src/skills/teach is pure (steps, converter, page script text) and must not name a CDP method.

import type { BrowserHost, CdpTransport } from '../../contracts'
import { buildRecorderScript } from './page-script'

export const TEACH_BINDING = 'aciraTeach'
export const TEACH_WORLD = 'acira-teach'
/** The lease owner name the host records for this debugger claim. */
export const OBSERVER_LEASE_OWNER = 'acira-teach'

/** EVERY method this module may send. Read-only observation plus install/removal of its own isolated-world script and binding. */
export const OBSERVER_CDP_METHODS = [
  'Page.enable',
  'Runtime.enable',
  'Page.getFrameTree',
  'Runtime.addBinding',
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.removeScriptToEvaluateOnNewDocument',
  'Runtime.evaluate',
  'Runtime.removeBinding',
] as const
export type ObserverMethod = (typeof OBSERVER_CDP_METHODS)[number]
const ALLOWED = new Set<string>(OBSERVER_CDP_METHODS)

/** Events it listens to (listening cannot change the page). */
export const OBSERVER_CDP_EVENTS = [
  'Runtime.executionContextCreated',
  'Runtime.executionContextDestroyed',
  'Runtime.executionContextsCleared',
  'Runtime.bindingCalled',
  'Page.frameNavigated',
  'Page.navigatedWithinDocument',
] as const

/** What the page script and the tab's navigations report. Payloads are page-script JSON: never a secret (see page-script.ts). */
export interface ObserverSink {
  /** A message from the page script. Only our isolated world can call the binding, so a page cannot forge one. */
  message(payload: string): void
  /** The main frame navigated (`sameDocument`: pushState / hash change). */
  navigated(url: string, sameDocument: boolean): void
}

export interface ObserverOptions {
  /** TESTS ONLY (jsdom): the page script accepts synthetic events. */
  trustSynthetic?: boolean
}

/** Claim the page debugger for the person's own tab. Null when another tool holds it. */
export function acquireObserverTransport(host: Pick<BrowserHost, 'acquireCdp'>, tabId: string): Promise<CdpTransport | null> {
  // observeOnly: attach and enable Page/Runtime only: no focus emulation or lifecycle override on a tab the person is using.
  return host.acquireCdp(tabId, OBSERVER_LEASE_OWNER, { observeOnly: true })
}

const quiet = async (fn: () => Promise<unknown>): Promise<void> => {
  try {
    await fn()
  } catch {
    /* the tab may already be gone */
  }
}

export class TeachObserver {
  private readonly offs: Array<() => void> = []
  /** Execution contexts of OUR isolated world only (never the main world). */
  private readonly contexts = new Set<number>()
  private scriptId?: string
  private mainFrameId?: string
  private attached = false
  private detached = false

  constructor(
    private readonly transport: CdpTransport,
    private readonly opts: ObserverOptions = {},
  ) {}

  get active(): boolean {
    return this.attached && !this.detached
  }

  /** The single door to the debugger: refuses anything outside OBSERVER_CDP_METHODS, and any evaluate outside our isolated world. */
  private cdp<T = unknown>(method: ObserverMethod, params?: Record<string, unknown>): Promise<T> {
    if (!ALLOWED.has(method)) throw new Error(`teach observer may not send ${method}`)
    if (method === 'Runtime.evaluate') {
      const id = params?.contextId
      if (typeof id !== 'number' || !this.contexts.has(id)) throw new Error('teach observer evaluates only inside its isolated world')
    }
    return this.transport.send<T>(method, params)
  }

  async attach(sink: ObserverSink): Promise<void> {
    if (this.attached || this.detached) throw new Error('observer already used')
    this.attached = true
    const t = this.transport
    this.offs.push(
      t.on('Runtime.executionContextCreated', (p) => {
        const c = p?.context
        if (c && c.name === TEACH_WORLD && c.auxData?.isDefault === false && typeof c.id === 'number') this.contexts.add(c.id)
      }),
      t.on('Runtime.executionContextDestroyed', (p) => {
        if (typeof p?.executionContextId === 'number') this.contexts.delete(p.executionContextId)
      }),
      t.on('Runtime.executionContextsCleared', () => this.contexts.clear()),
      t.on('Runtime.bindingCalled', (p) => {
        if (p?.name !== TEACH_BINDING || !this.contexts.has(p.executionContextId) || typeof p.payload !== 'string') return
        sink.message(p.payload)
      }),
      t.on('Page.frameNavigated', (p) => {
        const f = p?.frame
        if (!f || f.parentId) return
        this.mainFrameId = f.id
        sink.navigated(String(f.url ?? ''), false)
      }),
      t.on('Page.navigatedWithinDocument', (p) => {
        if (!p || (this.mainFrameId && p.frameId !== this.mainFrameId)) return
        sink.navigated(String(p.url ?? ''), true)
      }),
    )
    await this.cdp('Page.enable')
    await this.cdp('Runtime.enable')
    try {
      const tree = await this.cdp<{ frameTree?: { frame?: { id?: string } } }>('Page.getFrameTree')
      this.mainFrameId = tree?.frameTree?.frame?.id
    } catch {
      /* the first navigation event sets it */
    }
    // The binding is callable only from contexts with our world's name: the page's own scripts cannot reach it.
    await this.cdp('Runtime.addBinding', { name: TEACH_BINDING, executionContextName: TEACH_WORLD })
    const source = buildRecorderScript({ binding: TEACH_BINDING, trustSynthetic: this.opts.trustSynthetic })
    const added = await this.cdp<{ identifier?: string }>('Page.addScriptToEvaluateOnNewDocument', { source, worldName: TEACH_WORLD, runImmediately: true })
    this.scriptId = added?.identifier
  }

  /** Stop watching, undo everything we installed (when the page is still there), and give the debugger lease back. Idempotent. */
  async detach(pageAlive = true): Promise<void> {
    if (this.detached) return
    this.detached = true
    for (const off of this.offs.splice(0)) {
      try {
        off()
      } catch {
        /* ignore */
      }
    }
    if (pageAlive) {
      if (this.scriptId) await quiet(() => this.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.scriptId }))
      // Switch the recorder off inside our isolated world(s) only; `cdp()` refuses a context that is not ours.
      for (const contextId of this.contexts) await quiet(() => this.cdp('Runtime.evaluate', { expression: 'globalThis.__aciraTeachOff && globalThis.__aciraTeachOff()', contextId }))
      await quiet(() => this.cdp('Runtime.removeBinding', { name: TEACH_BINDING }))
    }
    this.contexts.clear()
    try {
      this.transport.release()
    } catch {
      /* ignore */
    }
  }
}
