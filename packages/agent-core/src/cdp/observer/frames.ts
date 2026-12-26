// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/observer/frames.ts, AGPL-3.0-or-later; modified for Acira.
import type { CdpTransport } from '../../contracts'
import { AD_SIGNAL_FN, type AdPageSignal } from '../../policy/ads'
import {
  createProtocolApi,
  type FrameId,
  type ProtocolApi,
  type SessionId,
} from '../protocol'

interface AttachedParams {
  sessionId: SessionId
  targetInfo?: { type?: string; targetId: string }
  waitingForDebugger?: boolean
}

interface DetachedParams {
  sessionId: SessionId
}

export interface FrameTarget {
  session: ProtocolApi
  axParams: { frameId?: FrameId }
}

/**
 * Tracks out-of-process iframe (OOPIF) sessions via flat auto-attach and resolves any frame to the
 * right CDP session + params. Acira has exactly one registry per tab (BrowserOS had one for the whole
 * browser, keyed by pageId): the tab's own debugger session is the root and OOPIF child sessions
 * arrive as `Target.attachedToTarget` events on it. OOPIF sessions are keyed by frameId, since Chrome
 * reuses the frameId as the OOPIF targetId. Same-origin frames are reached through the page session
 * with a frameId param.
 */
export class FrameRegistry {
  /**
   * Every live session attached to an OOPIF target, in attach order; the first is the one the agent uses. A second
   * consumer on the shared debugger (vault, a diagnostics tool, a recorder) that calls Target.attachToTarget produces
   * the same `attachedToTarget` event as the agent's own auto-attach, and events carry no owner. So an event can never
   * re-point the mapping: later sessions are only remembered, and promoted if (and only if) the one in use detaches.
   * The agent also never enables domains on, or resumes, a session that is not the one it uses.
   */
  private readonly oopifSessions = new Map<FrameId, SessionId[]>()
  /** CLICKMARK: the frame of each out-of-process session object handed out (weak: a session nobody holds is forgotten). */
  private readonly oopifApis = new WeakMap<ProtocolApi, FrameId>()
  private readonly unsubscribers: Array<() => void> = []
  private readonly root: ProtocolApi

  constructor(private readonly transport: CdpTransport) {
    this.root = createProtocolApi(transport)
    // Subscribe to every session (no sessionId filter) so nested OOPIFs are tracked too.
    this.unsubscribers.push(
      transport.on('Target.attachedToTarget', (params) => {
        void this.onAttached(params as AttachedParams)
      }),
      transport.on('Target.detachedFromTarget', (params) => {
        this.onDetached(params as DetachedParams)
      }),
    )
  }

  /** Enable cross-origin iframe attachment on the page session. */
  async enable(): Promise<void> {
    await this.root.Target.setAutoAttach({
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    }).catch(() => {})
  }

  /** Release event subscriptions (called when the tab's lease is dropped). */
  dispose(): void {
    for (const off of this.unsubscribers.splice(0)) off()
    this.oopifSessions.clear()
  }

  /** Frame ids of the out-of-process iframes currently attached. */
  oopifFrames(): FrameId[] {
    return [...this.oopifSessions.keys()]
  }

  /** True when `frameId` lives in its own out-of-process session. */
  isOopif(frameId: FrameId): boolean {
    return (this.oopifSessions.get(frameId)?.length ?? 0) > 0
  }

  /** The session id the agent uses for an OOPIF frame (undefined for same-process frames). */
  sessionIdFor(frameId: FrameId): SessionId | undefined {
    return this.oopifSessions.get(frameId)?.[0]
  }

  /**
   * main frame → page session, no frameId. cross-origin OOPIF → its dedicated session, no frameId.
   * same-origin iframe → page session WITH a frameId param.
   */
  /** CLICKMARK: whether `session` is this registry's own page session (refs in the main frame and its same-process frames resolve to it: their boxes are in the page's viewport). */
  isRootSession(session: ProtocolApi): boolean {
    return session === this.root
  }

  /** CLICKMARK: the out-of-process frame a session handed out by resolveFrameTarget speaks for (its boxes are in that frame's viewport: contentOffset places them on the page). */
  oopifFrameOf(session: ProtocolApi): FrameId | undefined {
    return this.oopifApis.get(session)
  }

  resolveFrameTarget(frameId: FrameId | undefined): FrameTarget {
    if (frameId === undefined) {
      return { session: this.root, axParams: {} }
    }
    const oopif = this.sessionIdFor(frameId)
    if (oopif) {
      const session = createProtocolApi(this.transport, oopif)
      this.oopifApis.set(session, frameId)
      return { session, axParams: {} }
    }
    return { session: this.root, axParams: { frameId } }
  }

  /**
   * Where the content area of `frameId` begins, in the MAIN frame's viewport CSS px (NG-1). A cross-origin iframe's own script cannot reach its
   * `frameElement`, so an element's rect read inside it is relative to that frame's viewport; the missing parent offset has to come from the
   * parent's session: the iframe owner element's content quad (DOM.getFrameOwner + DOM.getContentQuads), recursively for nested frames.
   * The owner lives in the session of the frame that contains it: the page session first (main frame and its same-process children, where
   * the quad is already main-viewport relative), then each OOPIF session (the quad is relative to that OOPIF's viewport, so its own offset
   * is added). undefined when the chain cannot be resolved, so callers drop the box instead of drawing it in the wrong place.
   */
  async contentOffset(frameId: FrameId, depth = 0): Promise<{ x: number; y: number } | undefined> {
    if (depth > 8) return undefined
    const parents: Array<{ session: ProtocolApi; frameId?: FrameId }> = [{ session: this.root }]
    for (const [other] of this.oopifSessions) {
      const sessionId = this.sessionIdFor(other)
      if (other !== frameId && sessionId) parents.push({ session: createProtocolApi(this.transport, sessionId), frameId: other })
    }
    for (const parent of parents) {
      let box: { x: number; y: number } | undefined
      try {
        const owner = await parent.session.DOM.getFrameOwner({ frameId })
        if (typeof owner?.backendNodeId !== 'number') continue
        // The box model's CONTENT quad: getContentQuads reports the border box, which would put every rect inside a bordered or padded frame off by that much.
        const model = (await parent.session.DOM.getBoxModel({ backendNodeId: owner.backendNodeId }))?.model as { content?: number[] } | undefined
        const quad = model?.content
        if (quad && quad.length >= 8) {
          const xs = [quad[0], quad[2], quad[4], quad[6]] as number[]
          const ys = [quad[1], quad[3], quad[5], quad[7]] as number[]
          box = { x: Math.min(...xs), y: Math.min(...ys) }
        }
      } catch {
        continue // this session does not contain the frame's owner
      }
      if (!box) return undefined
      if (parent.frameId === undefined) return box
      const up = await this.contentOffset(parent.frameId, depth + 1)
      return up ? { x: box.x + up.x, y: box.y + up.y } : undefined
    }
    return undefined
  }

  /**
   * R101 W-GAPS-A (founder ruling on ads): what the iframe ELEMENT that holds `frameId` says about itself and its place in the embedding page ('' | 'slot' | 'label'), read from the
   * parent's session (a cross-origin frame cannot see its own owner), going up through nested frames. undefined when the frame has no owner element (the main frame) or it cannot be
   * resolved. See policy/ads.ts.
   */
  async ownerAdSignal(frameId: FrameId, depth = 0): Promise<AdPageSignal | undefined> {
    if (depth > 8) return undefined
    const parents: Array<{ session: ProtocolApi; frameId?: FrameId }> = [{ session: this.root }]
    for (const [other] of this.oopifSessions) {
      const sessionId = this.sessionIdFor(other)
      if (other !== frameId && sessionId) parents.push({ session: createProtocolApi(this.transport, sessionId), frameId: other })
    }
    for (const parent of parents) {
      try {
        const owner = await parent.session.DOM.getFrameOwner({ frameId })
        if (typeof owner?.backendNodeId !== 'number') continue
        const resolved = await parent.session.DOM.resolveNode({ backendNodeId: owner.backendNodeId, objectGroup: 'acira-ad' })
        const objectId = resolved?.object?.objectId as string | undefined
        if (!objectId) continue
        try {
          const scanned = await parent.session.Runtime.callFunctionOn({ functionDeclaration: AD_SIGNAL_FN, objectId, returnByValue: true })
          const v = scanned?.result?.value
          if (v === 'slot' || v === 'label') return v
          if (parent.frameId) return (await this.ownerAdSignal(parent.frameId, depth + 1)) ?? ''
          return ''
        } finally {
          void parent.session.Runtime.releaseObjectGroup({ objectGroup: 'acira-ad' }).catch(() => {})
        }
      } catch {
        continue // this session does not contain the frame's owner
      }
    }
    return undefined
  }

  private async onAttached(params: AttachedParams): Promise<void> {
    if (params.targetInfo?.type !== 'iframe') return
    const frameId = params.targetInfo.targetId
    const known = this.oopifSessions.get(frameId) ?? []
    if (known.includes(params.sessionId)) return
    known.push(params.sessionId)
    this.oopifSessions.set(frameId, known)
    // Only the session in use is set up; a second session for the same frame is just remembered.
    if (known[0] !== params.sessionId) return
    await this.bootstrap(params.sessionId, params.waitingForDebugger === true)
  }

  private async bootstrap(sessionId: SessionId, waitingForDebugger: boolean): Promise<void> {
    const session = createProtocolApi(this.transport, sessionId)
    if (waitingForDebugger) {
      await session.Runtime.runIfWaitingForDebugger().catch(() => {})
    }
    await session.DOM.enable().catch(() => {})
    await session.Accessibility.enable().catch(() => {})
    // Nested OOPIFs attach to this child session, not to the page.
    await session.Target.setAutoAttach({
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    }).catch(() => {})
  }

  private onDetached(params: DetachedParams): void {
    for (const [frameId, sessions] of this.oopifSessions) {
      const index = sessions.indexOf(params.sessionId)
      if (index < 0) continue
      sessions.splice(index, 1)
      if (sessions.length === 0) {
        this.oopifSessions.delete(frameId)
      } else if (index === 0) {
        // The session in use went away while another consumer's session to the same frame is still alive: use that one.
        void this.bootstrap(sessions[0] as SessionId, false)
      }
    }
  }
}
