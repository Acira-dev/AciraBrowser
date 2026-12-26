// SPDX-License-Identifier: AGPL-3.0-or-later
// Replaces BrowserOS PageManager + WindowManager + BrowserSession (packages/browser-core/src/core/{pages,windows,session}.ts,
// AGPL-3.0-or-later). Those relied on a fork-only Browser.* CDP domain and numeric pageIds; Acira keys everything by the
// browser's TabId and gets CDP through BrowserHost.acquireCdp leases (desktop/page-debugger.cjs). Modified for Acira.

import type { BrowserHost, CdpTransport, TabId } from '../contracts'
import { CdpToolError } from './errors'
import { DialogGate } from './dialogs'
import { Input } from './input/input'
import { Navigation } from './navigation'
import { FrameRegistry } from './observer/frames'
import { Observer } from './observer/observer'
import { RefCounter } from './snapshot/refs'
import type { PagePort, PageSessionHandle, TargetMark } from './page-port'
import { createProtocolApi, type ProtocolApi } from './protocol'
import type { SnapshotView } from './snapshot/view'
import type { AdProbe } from './target-facts'

/** The browser registers its own ad / tracker engine as a read-only classifier (desktop/content-blocking.cjs); a host may also supply `classifyAd`. Never throws; no opinion = false. */
const AD_CLASSIFIER = Symbol.for('acira.ad-classifier-v1')
function listedAd(host: BrowserHost, url: string, o: { type: 'frame' | 'link'; sourceUrl?: string }): boolean {
  try {
    if (typeof host.classifyAd === 'function') return host.classifyAd(url, o) === true
    const fn = (globalThis as unknown as Record<symbol, unknown>)[AD_CLASSIFIER]
    return typeof fn === 'function' && (fn as (u: string, o: unknown) => unknown)(url, o) === true
  } catch {
    return false
  }
}

export interface DialogEvent {
  type: string
  message: string
  handledAs: 'accepted' | 'dismissed'
  at: number
  /** Who answered (parity #5): the layer itself, the handle_dialog tool, the 30 s hold timeout, or Stop/release. */
  by?: 'auto' | 'tool' | 'timeout' | 'stop'
}

const DEAD_SESSION = /detach|session ended|target closed|no target with given id|no session with given id|debugger is not attached/i

/** Wraps a lease transport so a dead debugger is noticed and the next get() reacquires. */
const IDLE_PROBE_MS = 3_000

/**
 * R101 DEMO-E: BrowserHost.acquireCdp is a call into the browser (it claims the page: several debugger commands). A page whose renderer is stuck behind a crashed network service never answers them, and the
 * lease every later command waits for never came: a real run hung 12 minutes inside one `tabs open`. Past this it is a failed call (the tool reports it; the run goes on). A lease that arrives after the
 * bound is released again so the page is not left claimed by nobody.
 */
export const ACQUIRE_CDP_MS = 30_000
function acquireWithin(pending: Promise<CdpTransport | null>, ms: number): Promise<CdpTransport | null> {
  return new Promise((resolve, reject) => {
    let late = false
    const timer = setTimeout(() => {
      late = true
      reject(new CdpToolError('timeout', `The tab did not accept the agent's debugger within ${Math.round(ms / 1000)} s (the browser's network part may have restarted).`, true))
    }, ms)
    pending.then(
      (lease) => {
        clearTimeout(timer)
        if (!late) return resolve(lease)
        try {
          lease?.release()
        } catch {
          /* gone */
        }
      },
      (error: unknown) => {
        clearTimeout(timer)
        if (!late) reject(error)
      },
    )
  })
}

class TrackedTransport implements CdpTransport {
  dead = false
  /** Last time any command on the root session succeeded. */
  lastOkAt = Date.now()
  constructor(private readonly inner: CdpTransport) {}

  /** Cheap liveness check; a dead-session error flips `dead`, a slow answer is not treated as death. */
  async probe(): Promise<void> {
    await Promise.race([
      this.send('Runtime.evaluate', { expression: '1', returnByValue: true }).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ])
  }

  /**
   * Spike S-2: on a view that is detached or not focus-emulated, input and screenshot commands never
   * answer. Every command therefore carries a deadline so a hung tab becomes a tool error, not a hung run.
   */
  private deadline(method: string): number {
    if (method === 'Page.captureScreenshot') return 10_000
    if (method.startsWith('Input.')) return 8_000
    return 20_000
  }

  async send<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new CdpToolError(
                'timeout',
                `CDP command ${method} did not answer within ${this.deadline(method)} ms (the tab may be hidden, detached or frozen).`,
                true,
              ),
            ),
          this.deadline(method),
        )
      })
      const result = await Promise.race([
        this.inner.send<T>(method, params, sessionId),
        timeout,
      ])
      if (!sessionId) this.lastOkAt = Date.now()
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // F7a (agent review, 17 Dec 2026): a command that only took too long is a slow or frozen tab, not a gone one: this deadline's own message ("hidden, detached or frozen")
      // matched the dead-session words, so a page frozen by a held confirm() was attached again from scratch and the dialog was dismissed unseen on the way
      if (!sessionId && !(error instanceof CdpToolError && error.code === 'timeout') && DEAD_SESSION.test(message)) this.dead = true
      throw error
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  on(
    event: string,
    handler: (params: any, sessionId: string) => void,
  ): () => void {
    return this.inner.on(event, handler)
  }
  epoch(): number {
    return this.inner.epoch()
  }
  release(): void {
    this.inner.release()
  }
}

/**
 * Everything the CDP layer keeps for one tab: the lease, the per-tab observer (refs + diff baseline),
 * the frame registry (OOPIF sessions), input and navigation. Rebuilt wholesale when the debugger
 * re-attaches (epoch change) so refs minted against old backendNodeIds are never reused.
 */
export class PageSession implements PagePort {
  private transport?: TrackedTransport
  private offDialog?: () => void
  private offDialogClosed?: () => void
  private offDownload?: () => void
  private builtEpoch = -1
  private initializing?: Promise<void>
  /** Set by release(), for good: this object never holds a lease again, also not one that was still on its way. */
  private released = false
  observer!: Observer
  input!: Input
  nav!: Navigation
  frames!: FrameRegistry
  api!: ProtocolApi
  /** document.visibilityState right after attach + focus emulation; anything but 'visible' means input may hang. */
  visibility = 'unknown'
  /** Paged/compacted view over the last snapshot a tool presented (continuation + expand state). */
  snapshotView?: SnapshotView
  /** Main-page frame loads started since attach (Page.frameStartedLoading on the root session). */
  loadStarts = 0
  private readonly loadingFrames = new Set<string>()
  private offLoading: Array<() => void> = []
  /** confirm()/prompt() are HELD here for handle_dialog (parity #5); alert/beforeunload are answered at once. */
  dialogGate!: DialogGate
  /** Every dialog answered so far (diagnostics). */
  get dialogs(): readonly DialogEvent[] {
    return this.dialogGate?.all ?? []
  }
  readonly downloads: Array<{ url: string; filename?: string; at: number }> = []
  /** The team's ruling on F3: set by a tool while the agent acts on a tab it opened itself (tools/own-tabs.ts); true = a "Leave this page?" is answered "leave". */
  leaveOk?: () => boolean
  /** The person typed or clicked in this tab (BrowserHost.onUserInput) since the agent first used it: its "Leave this page?" is never answered "leave" again. */
  personTouched = false
  /** The file picker the agent's last upload-looking click opened (intercepted, never shown); see file-chooser.ts. */
  pendingFileChooser?: { backendNodeId: number; mode: string; at: number; /** F9: the ref whose click opened it */ ref?: string }

  constructor(
    readonly tabId: TabId,
    private readonly host: BrowserHost,
    private readonly owner: string,
    /** R101 FIX-2: the host's shared ref numbering, so a ref is unique across tabs. */
    private readonly refCounter?: RefCounter,
  ) {}

  /** Raw transport for the tab (rarely needed: tools use api/observer/input). */
  get rawTransport(): CdpTransport | undefined {
    return this.transport
  }

  /**
   * R101 W-GAPS-A (founder ruling on ads): what the code underneath says about advertisements, for target facts (policy/ads.ts): this tab's frame owners, and the browser's own ad /
   * tracker engine through the host (read-only, asked about frames and links only).
   */
  get adProbe(): AdProbe {
    return {
      frameOwner: (frameId) => this.frames.ownerAdSignal(frameId),
      listed: (url, type) => listedAd(this.host, url, { type, sourceUrl: this.observer.currentScope?.url }),
    }
  }

  async getSession(): Promise<PageSessionHandle> {
    await this.ensureLive()
    return { session: this.api, sessionId: '', url: '' }
  }

  async currentUrl(): Promise<string | undefined> {
    return (await this.host.getTab(this.tabId))?.url
  }

  /**
   * CLICKMARK: the browser's pointer overlay outlines what the agent acts on, at its true place on the page. The page's own session (this.api, or the frame registry's root that a ref
   * resolves to: two objects over the same session) is in page coordinates already. An out-of-process frame's box (a card form from a payment site) is in that frame's viewport: it is
   * moved by where the frame sits on the page (FrameRegistry.contentOffset, reads nobody waits for); a frame that cannot be placed is not marked. Marks keep their order: while a frame's
   * mark is being placed, the ones after it wait behind it. Decoration only: synchronous for the caller, never throws.
   */
  showTarget(session: ProtocolApi, mark: TargetMark): void {
    if (typeof this.host.showAgentTarget !== 'function') return
    const send = (m: TargetMark): void => {
      try {
        this.host.showAgentTarget?.(this.tabId, m)
      } catch {
        // decoration: never part of the action
      }
    }
    let root = session === this.api
    try {
      root ||= Boolean(this.frames?.isRootSession(session))
    } catch {
      // a registry that cannot say: only this.api counts
    }
    if (root) {
      if (this.marks) this.marks = this.marks.then(() => send(mark))
      else send(mark)
      return
    }
    let frameId: string | undefined
    try {
      frameId = this.frames?.oopifFrameOf(session)
    } catch {
      return // decoration: never part of the action
    }
    if (frameId === undefined) return
    const frames = this.frames
    const placed = (this.marks ?? Promise.resolve()).then(async () => {
      if (mark.kind === 'end' || !mark.box) return send(mark)
      const at = await frames.contentOffset(frameId).catch(() => undefined)
      if (at) send({ ...mark, box: { ...mark.box, x: mark.box.x + at.x, y: mark.box.y + at.y } })
    })
    this.marks = placed
    void placed.finally(() => {
      if (this.marks === placed) this.marks = undefined
    })
  }
  /** CLICKMARK: the marks still being placed (an out-of-process frame's), so later ones keep their order. */
  private marks: Promise<void> | undefined

  /** Acquire/refresh the lease and rebuild per-attach state when needed. Safe to call before every action. */
  async ensureLive(): Promise<void> {
    if (this.initializing) return this.initializing
    if (
      this.transport &&
      !this.transport.dead &&
      this.transport.epoch() === this.builtEpoch
    ) {
      // After an idle spell the debugger may have been detached underneath us (DevTools opened, page crashed)
      // without the epoch moving yet; a 1 ms probe turns that into a clean reattach instead of a failed first action.
      // A held confirm()/prompt() freezes the page: every probe would hang until it is answered, and a frozen page is not a dead one.
      if (Date.now() - this.transport.lastOkAt < IDLE_PROBE_MS || this.dialogGate?.pending) return
      await this.transport.probe()
      if (!this.transport.dead && this.transport.epoch() === this.builtEpoch) return
    }
    this.initializing = this.attach().finally(() => {
      this.initializing = undefined
    })
    return this.initializing
  }

  private releasedError(): CdpToolError {
    return new CdpToolError('page_busy', 'The tab left the task while the agent was attaching to it.')
  }

  private async attach(): Promise<void> {
    if (this.released) throw this.releasedError()
    const reusable =
      this.transport &&
      !this.transport.dead &&
      this.transport.epoch() !== this.builtEpoch
    if (!reusable) {
      this.teardown()
      const lease = await acquireWithin(this.host.acquireCdp(this.tabId, this.owner), ACQUIRE_CDP_MS)
      if (!lease) {
        throw new CdpToolError(
          'page_busy',
          'This tab is being inspected by another tool (DevTools or another debugger), so the agent cannot drive it.',
          true,
        )
      }
      if (this.released) {
        lease.release()
        throw this.releasedError()
      }
      this.transport = new TrackedTransport(lease)
    } else {
      // Debugger re-attached under the same lease: drop old per-attach state.
      this.disposeComponents()
    }
    const transport = this.transport as TrackedTransport
    const api = createProtocolApi(transport)
    this.api = api
    this.frames = new FrameRegistry(transport)
    this.observer = new Observer(this, this.frames, this.observer, this.refCounter)
    // R101 W-GAPS-A: the snapshot asks the browser's own ad engine about an iframe's address (read-only)
    this.observer.adListed = (url) => listedAd(this.host, url, { type: 'frame', sourceUrl: this.observer.currentScope?.url })
    this.input = new Input(this.observer, this)
    this.nav = new Navigation(this, () => this.dialogGate?.all ?? [], () => this.downloads) // F3: a "Leave this page?" answered "stay" ends a navigation with the plain reason; F8: so does an address that became a download

    // Spike finding (S-2): a background tab renders as hidden/unfocused; focus emulation first makes
    // rAF, Page.captureScreenshot, AX and Input behave exactly like a foreground tab.
    await api.Emulation.setFocusEmulationEnabled({ enabled: true }).catch(
      () => {},
    )
    await Promise.all([
      api.Page.enable(),
      api.DOM.enable(),
      api.Runtime.enable(),
      api.Accessibility.enable(),
    ])
    await this.frames.enable()

    this.dialogGate = new DialogGate(async (accept, promptText) => {
      await api.Page.handleJavaScriptDialog({ accept, ...(promptText !== undefined ? { promptText } : {}) })
    }, { leaveOk: () => this.leaveOk?.() === true })
    const gate = this.dialogGate
    this.offDialog = transport.on('Page.javascriptDialogOpening', (params, sid) => {
      if (sid) return
      gate.open(params as { type?: string; message?: string; defaultPrompt?: string })
    })
    this.offDialogClosed = transport.on('Page.javascriptDialogClosed', (_params, sid) => {
      if (!sid) gate.closed()
    })
    this.offDownload = transport.on('Page.downloadWillBegin', (params, sid) => {
      if (sid) return
      this.downloads.push({
        url: String((params as { url?: string }).url ?? ''),
        filename: (params as { suggestedFilename?: string }).suggestedFilename,
        at: Date.now(),
      })
    })
    this.loadingFrames.clear()
    this.offLoading = [
      transport.on('Page.frameStartedLoading', (params, sid) => {
        if (sid) return
        this.loadStarts++
        const id = (params as { frameId?: string }).frameId
        if (id) this.loadingFrames.add(id)
      }),
      transport.on('Page.frameStoppedLoading', (params, sid) => {
        if (sid) return
        const id = (params as { frameId?: string }).frameId
        if (id) this.loadingFrames.delete(id)
      }),
    ]
    // Self-check from the spike recipe: after focus emulation the page must report itself visible.
    this.visibility = await api.Runtime.evaluate({
      expression: 'document.visibilityState',
      returnByValue: true,
    })
      .then((r: any) => String(r?.result?.value ?? 'unknown'))
      .catch(() => 'unknown')
    if (this.released) {
      this.teardown() // what was set up after the release is taken down again (the lease itself went back with the release)
      throw this.releasedError()
    }
    this.builtEpoch = transport.epoch()
  }

  /**
   * Runs a READ-ONLY operation; if the debugger turned out to be gone (a cross-process navigation in a background tab
   * ends the session with "target closed"; DevTools or a crash can too) it reacquires the lease and runs the operation
   * once more against the rebuilt state. Never use for operations with effects: a retry could repeat them.
   */
  async retryRead<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      if (!this.transport?.dead) throw error
      await this.ensureLive()
      return operation()
    }
  }

  /**
   * True between frameStartedLoading and frameStoppedLoading for this frame. Only frames reported on the page's own
   * session are tracked: an out-of-process iframe's stop event arrives on its child session, so it must never be
   * what the main-document wait keys on.
   */
  isFrameLoading(frameId: string): boolean {
    return this.loadingFrames.has(frameId)
  }

  /** True while any frame reported on the page's own session is between started and stopped loading (a document is on its way). */
  get anyFrameLoading(): boolean {
    return this.loadingFrames.size > 0
  }

  /** Dialogs handled since the last call (cleared on read). */
  drainDialogs(): DialogEvent[] {
    return this.dialogGate?.drain() ?? []
  }

  private disposeComponents(): void {
    this.offDialog?.()
    this.offDialogClosed?.()
    this.offDownload?.()
    for (const off of this.offLoading.splice(0)) off()
    this.offDialog = undefined
    this.offDialogClosed = undefined
    this.offDownload = undefined
    // A dialog still held is dismissed so the page is not left frozen when the session ends (Stop, tab released).
    this.dialogGate?.dispose()
    this.frames?.dispose()
  }

  private teardown(): void {
    this.disposeComponents()
    const transport = this.transport
    this.transport = undefined
    if (transport) {
      // Debugger detach clears emulation; with shared leases it may not, so turn it off explicitly.
      void transport
        .send('Emulation.setFocusEmulationEnabled', { enabled: false })
        .catch(() => {})
        .finally(() => transport.release())
    }
    this.builtEpoch = -1
  }

  release(): void {
    this.released = true
    this.teardown()
  }
}

/** Per-host registry of PageSessions: one lazily acquired lease per tab. */
export class PageSessions {
  private readonly sessions = new Map<TabId, PageSession>()
  /** R101 FIX-2: one ref numbering for every tab of this host (a ref names an element of one tab only). */
  private readonly refCounter = new RefCounter()
  private readonly offClosed: () => void
  private readonly offInput: () => void

  constructor(
    private readonly host: BrowserHost,
    private readonly owner = 'acira-agent',
  ) {
    this.offClosed = host.onTabClosed((tabId) => this.release(tabId))
    // the person's own input in a tab (never the agent's: the host tells them apart): that tab's unsaved changes may be theirs
    let offInput: () => void = () => undefined
    try {
      offInput = host.onUserInput((tabId) => {
        const s = this.sessions.get(tabId)
        if (s) s.personTouched = true
      }) ?? offInput
    } catch {
      /* a host without input events: no tab is ever left with a question answered "leave" */
    }
    this.offInput = offInput
  }

  /** The tab's PageSession with a live lease (acquired on first use, reacquired after a detach). */
  async get(tabId: TabId): Promise<PageSession> {
    let session = this.sessions.get(tabId)
    if (!session) {
      session = new PageSession(tabId, this.host, this.owner, this.refCounter)
      this.sessions.set(tabId, session)
    }
    try {
      await session.ensureLive()
    } catch (error) {
      // (only this one: after a release a newer session of the tab may be in the map)
      if (!session.rawTransport && this.sessions.get(tabId) === session) this.sessions.delete(tabId)
      throw error
    }
    return session
  }

  /** Existing session without acquiring a lease (undefined if never used). */
  peek(tabId: TabId): PageSession | undefined {
    return this.sessions.get(tabId)
  }

  release(tabId: TabId): void {
    const session = this.sessions.get(tabId)
    if (!session) return
    this.sessions.delete(tabId)
    session.release()
  }

  /** Release every lease (run finished / app quitting). */
  dispose(): void {
    this.offClosed()
    this.offInput()
    for (const tabId of [...this.sessions.keys()]) this.release(tabId)
  }
}

const registries = new WeakMap<BrowserHost, PageSessions>()

/** The shared PageSessions for a host; tools call this so they stay stateless. */
export function pageSessionsFor(host: BrowserHost): PageSessions {
  let registry = registries.get(host)
  if (!registry) {
    registry = new PageSessions(host)
    registries.set(host, registry)
  }
  return registry
}

/** Drop a host's registry and release all leases (call when the agent runtime shuts down). */
export function disposePageSessions(host: BrowserHost): void {
  registries.get(host)?.dispose()
  registries.delete(host)
}
