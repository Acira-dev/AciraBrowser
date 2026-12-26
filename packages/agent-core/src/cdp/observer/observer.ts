// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/observer/observer.ts, AGPL-3.0-or-later; modified for Acira.
import { CdpToolError } from '../errors'
import type { PagePort } from '../page-port'
import type { FrameId, ProtocolApi } from '../protocol'
import { diffSnapshotObservations, type SnapshotDiff } from '../snapshot/diff'
import { type DocumentId, type RefEntry, RefCounter, RefMap } from '../snapshot/refs'
import { AD_MARKER_TEXT, renderSnapshot } from '../snapshot/render'
import { findFieldFacts, type FieldFacts } from './field-facts'
import { findAdNodeIds, iframeSrcIsAd } from './ad-nodes'
import { findInvisibleNodeIds } from './invisible-nodes'
import { findSensitiveValueNodes } from '../field-redact'
import { findOverlayNodeIds } from '../overlay-exclude'
import { fetchAxTree } from './ax-tree'
import { findCursorHits } from './cursor-augment'
import { emptyGeometry, type Geometry, type PagePosition, readGeometry, readPagePosition } from './page-geometry'
import type { FrameRegistry } from './frames'
import { type ResolvedElement, resolveRefEntry } from './resolve'
import { windowedSnapshotMode } from '../windowed/switch'
import { captureWindowed, newWindowedState, type WindowedStats } from '../windowed/windowed-snapshot'

const MAX_FRAME_DEPTH = 5
const MAX_STABLE_CAPTURE_ATTEMPTS = 3

export interface ResolvedRef extends ResolvedElement {
  /** The ref's snapshot entry (role, name, frameId, documentId) as minted: NOT the element's current identity. */
  entry: RefEntry
  /** Document the ref's frame is in now (frameId:loaderId). */
  documentId?: DocumentId
}

export interface SnapshotResult {
  text: string
  refs: RefMap
  url: string
  /** BU1 (R101): how far down the page the screen is (undefined when the page cannot say, or in the windowed view, which prints its own header). Kept out of `text`: a scroll is not a page change. */
  position?: PagePosition
  /** BU1: how many controls were left out of `text` because something is painted over them (a custom modal, a cookie wall, a drawer). */
  coveredControls?: number
  /** LEFT1: text the person cannot see, left out of `text`; only the runtime's scan reads it (never shown to the model) */
  withheldText?: string
}

/** Per-capture reader of the page geometry (one DOMSnapshot per session) and the running count of covered controls. */
interface CaptureCtx {
  geometry(session: ProtocolApi): Promise<Geometry>
  covered: number
  withheld?: string[]
}

/** Numbers of the last geometry read (BU1): time, nodes looked at, nodes covered, scroll containers shown. */
export interface GeometryStats {
  ms: number
  nodes: number
  covered: number
  scrollers: number
  failed: boolean
  reason?: string
}

interface MainFrameState {
  url: string
  documentId?: DocumentId
  frameDocuments: Map<FrameId | undefined, DocumentId>
}

interface RefScope {
  documentId: DocumentId
  url: string
}

interface CaptureResult extends SnapshotResult {
  scope?: RefScope
}

interface FrameTreeNode {
  frame: {
    id: FrameId
    loaderId?: string
    url?: string
    urlFragment?: string
  }
  childFrames?: FrameTreeNode[]
}

/** Per-page snapshot, ref, and diff state for one Acira tab. */
export class Observer {
  private baseline?: { text: string; url: string }
  private refs: RefMap
  private readonly refCounter?: RefCounter
  private refScope?: RefScope
  /** R101 W-GAPS-A: the browser's own ad engine on a frame's address (set by the page session; read-only; absent = no opinion). */
  adListed?: (url: string) => boolean
  /** The windowed outline's per-page state (internal switch, off by default: see windowed/switch.ts). */
  private readonly windowedState = newWindowedState()
  /** BU1: numbers of the last geometry read of the main document (undefined before the first, or while the windowed view is on). */
  geometryStats?: GeometryStats

  /** Numbers of the last windowed snapshot (capture and build time, refs of the page and shown, omissions); undefined while the switch is off. */
  get windowedStats(): WindowedStats | undefined {
    return this.windowedState.last
  }

  constructor(
    private readonly page: PagePort,
    private readonly frames: FrameRegistry,
    /** Observer this one replaces (debugger re-attach): ref numbers continue so old refs stay unknown. */
    previous?: Observer,
    /** R101 FIX-2: the host's shared ref numbering (see RefCounter); a replacement observer keeps the one of the observer it replaces. */
    refCounter?: RefCounter,
  ) {
    this.refCounter = refCounter ?? previous?.refCounter
    this.refs = new RefMap(this.refCounter)
    if (previous) this.refs.continueNumberingFrom(previous.refs)
  }

  /** Current main-frame document identity as of the last snapshot (undefined before the first). */
  get currentScope(): { documentId: DocumentId; url: string } | undefined {
    return this.refScope
  }

  /** Text of the latest snapshot, or undefined before the first one. */
  get lastText(): string | undefined {
    return this.baseline?.text
  }

  /** Forget refs/baseline (e.g. after the debugger reattached: backendNodeIds are no longer valid). */
  reset(): void {
    this.baseline = undefined
    this.refs = new RefMap(this.refCounter)
    this.refScope = undefined
  }

  /** `full`: the whole page (a search over it); only matters while the windowed outline is switched on. */
  async snapshot(opts: { full?: boolean } = {}): Promise<SnapshotResult> {
    const result = await this.capture(opts)
    this.commit(result)
    return result
  }

  async diff(): Promise<SnapshotDiff> {
    const before = this.baseline
    const result = await this.capture()
    this.commit(result)
    return diffSnapshotObservations(before, result)
  }

  get lastRefs(): RefMap {
    return this.refs
  }

  /** Resolve a ref from the last snapshot to a live element, routed to its frame's session. */
  async resolveRef(ref: string): Promise<ResolvedRef> {
    const entry = this.refs.get(ref)
    if (!entry) {
      throw new CdpToolError(
        'stale_ref',
        `Unknown ref ${ref}: the page view you are using is out of date (or belongs to another tab), so nothing was done. Look again with a new snapshot and use the refs it shows. A ref only works on the tab its snapshot was taken of.`,
      )
    }
    const { session: rootSession } = await this.page.getSession()
    // The document the ref's frame is in RIGHT NOW (never the one cached at snapshot time): it goes into the target facts that
    // policy, approvals and the digest re-check are built on.
    const current = await this.readFrameDocuments(rootSession).catch(
      () => undefined,
    )
    let now = current?.get(entry.frameId)
    if (
      now === undefined &&
      entry.frameId !== undefined &&
      this.frames.isOopif?.(entry.frameId)
    ) {
      now = await this.oopifDocumentId(entry.frameId)
    }
    // Acira addition: a ref minted in a document that has since been replaced (navigation, reload)
    // must not be "healed" by role/name matching against a different page.
    if (
      entry.documentId !== undefined &&
      now !== undefined &&
      now !== entry.documentId
    ) {
      throw new CdpToolError(
        'stale_ref',
        `Ref ${ref} (${entry.role} "${entry.name}") belongs to a page that has since navigated: the page view is out of date, so nothing was done. Look again with a new snapshot.`,
      )
    }
    const { session, axParams } = this.frames.resolveFrameTarget(entry.frameId)
    const resolved = await resolveRefEntry(session, entry, axParams)
    return { ...resolved, entry, documentId: now ?? entry.documentId }
  }

  private async capture(opts: { full?: boolean } = {}): Promise<CaptureResult> {
    const pageSession = await this.page.getSession()
    for (let attempt = 0; attempt < MAX_STABLE_CAPTURE_ATTEMPTS; attempt++) {
      const before = await this.readMainFrameState(pageSession.session)
      const refs = this.refsForCapture(before)
      const windowed = windowedSnapshotMode()
      const cap: CaptureCtx = windowed ? { geometry: async () => emptyGeometry(), covered: 0 } : this.captureContext()
      const positionRead = windowed ? Promise.resolve(undefined) : readPagePosition(pageSession.session)
      // the size check of the geometry read goes out FIRST, alone: on a very large page it would otherwise wait behind the accessibility tree
      if (!windowed) void cap.geometry(pageSession.session)
      const text = windowed
        ? await captureWindowed({
            root: pageSession.session,
            frames: this.frames,
            refs,
            adListed: this.adListed,
            documentIdFor: (frameId) => this.stableDocumentIdForFrame(pageSession.session, frameId, before.frameDocuments),
            state: this.windowedState,
            mode: windowed,
            full: opts.full,
          })
        : await this.captureFrame(
            undefined,
            refs,
            0,
            new Set(),
            pageSession.session,
            before.frameDocuments,
            cap,
          )
      const position = await positionRead
      const after = await this.readMainFrameState(pageSession.session)
      if (!knownMainFrameChanged(before, after)) {
        return { text, refs, url: after.url, scope: refScopeFrom(after), ...(position ? { position } : {}), ...(cap.covered > 0 ? { coveredControls: cap.covered } : {}), ...(cap.withheld?.length ? { withheldText: cap.withheld.join('\n').slice(0, 8000) } : {}) }
      }
    }
    throw new Error('Page document changed during snapshot capture; retry.')
  }

  /** Render a frame, then splice each child iframe's rendered tree under its `- iframe` line. */
  private async captureFrame(
    frameId: FrameId | undefined,
    refs: RefMap,
    baseDepth: number,
    visited: Set<FrameId>,
    rootSession: ProtocolApi,
    frameDocuments: Map<FrameId | undefined, DocumentId>,
    cap: CaptureCtx,
  ): Promise<string> {
    if (frameId !== undefined) {
      if (visited.has(frameId)) return ''
      visited.add(frameId)
    }

    const { session, axParams } = this.frames.resolveFrameTarget(frameId)
    // Independent reads, issued together (each is a round trip; on a background tab they are not free).
    const [nodes, cursorHits, documentId, overlayIds, adIds, invisibleIds, fieldFacts, geometry] = await Promise.all([
      fetchAxTree(session, axParams),
      findCursorHits(session).catch(() => new Map<number, string[]>()),
      this.stableDocumentIdForFrame(rootSession, frameId, frameDocuments),
      // Acira's own overlay is never part of the page: leave it (and its buttons) out. Only a frame's own main document is checked.
      (axParams as { frameId?: string }).frameId === undefined ? findOverlayNodeIds(session) : Promise.resolve(new Set<number>()),
      // R101 W-GAPS-A (founder ruling on ads): ad containers print one marker line and nothing below (no ref inside can be picked). Same main-document-only rule.
      (axParams as { frameId?: string }).frameId === undefined ? findAdNodeIds(session) : Promise.resolve(new Set<number>()),
      // R101 P3 (V44): text the person cannot see is marked, not shown as page content. Same main-document-only rule.
      (axParams as { frameId?: string }).frameId === undefined ? findInvisibleNodeIds(session) : Promise.resolve(new Set<number>()),
      // BU2: what each form control accepts (type, format, pattern, limits ...); secret fields carry their kind only. Same main-document-only rule.
      (axParams as { frameId?: string }).frameId === undefined ? findFieldFacts(session) : Promise.resolve(new Map<number, FieldFacts>()),
      // BU1 (R101): where the scrollable containers are scrolled to, and what is painted over what (one DOMSnapshot per session, shared by its frames).
      cap.geometry(session),
    ])
    // a scrollable container gets a line (and a ref to scroll it with) even when it carries no role and no pointer cursor
    for (const id of geometry.scrollers) if (!cursorHits.has(id)) cursorHits.set(id, ['scrollable'])
    // Password / card / one-time-code values never reach the model through the snapshot, a diff or grep.
    const hiddenValues = await findSensitiveValueNodes(session, nodes)
    const { text, iframes, coveredControls, withheldText } = renderSnapshot(nodes, {
      refs,
      frameId,
      documentId,
      baseDepth,
      cursorHits,
      hiddenValues,
      excludeBackendIds: overlayIds,
      ...(adIds.size > 0 ? { adBackendIds: adIds } : {}),
      ...(invisibleIds.size > 0 ? { invisibleBackendIds: invisibleIds } : {}),
      ...(fieldFacts.size > 0 ? { fieldFacts } : {}),
      ...(geometry.covered.size > 0 ? { coveredBackendIds: geometry.covered } : {}),
      ...(geometry.scroll.size > 0 ? { scrollFacts: geometry.scroll } : {}),
    })
    cap.covered += coveredControls
    if (withheldText) (cap.withheld ??= []).push(withheldText)
    if (iframes.length === 0 || baseDepth >= MAX_FRAME_DEPTH) return text

    const lines = text.split('\n')
    // Splice bottom-up so earlier line indices stay valid as we insert.
    for (const stitch of [...iframes].reverse()) {
      const childFrameId = await resolveChildFrameId(
        session,
        stitch.backendNodeId,
      )
      if (!childFrameId) continue
      // R101 W-GAPS-A: an iframe whose address is an ad host (or the browser's own ad engine lists) is an advertisement: one marker line, its content is never read into refs
      if (await iframeSrcIsAd(session, stitch.backendNodeId, this.adListed)) {
        lines.splice(stitch.lineIndex + 1, 0, `${'  '.repeat(stitch.depth + 1)}- ${AD_MARKER_TEXT}`)
        continue
      }
      const childText = await this.captureFrame(
        childFrameId,
        refs,
        stitch.depth + 1,
        visited,
        rootSession,
        frameDocuments,
        cap,
      ).catch(() => '')
      if (childText) lines.splice(stitch.lineIndex + 1, 0, childText)
    }
    return lines.join('\n')
  }

  /** One geometry read per session within one capture (the frames of a session share its DOMSnapshot); the numbers of the first (main) one are kept for the timing report. */
  private captureContext(): CaptureCtx {
    const reads = new Map<ProtocolApi, Promise<Geometry>>()
    const ctx: CaptureCtx = {
      covered: 0,
      geometry: (session) => {
        let read = reads.get(session)
        if (!read) {
          read = readGeometry(session)
          if (reads.size === 0) void read.then((g) => { this.geometryStats = { ms: g.ms, nodes: g.nodes, covered: g.covered.size, scrollers: g.scrollers.size, failed: g.failed === true, ...(g.reason ? { reason: g.reason } : {}) } })
          reads.set(session, read)
        }
        return read
      },
    }
    return ctx
  }

  private commitCount = 0

  /** Number of snapshots/diffs committed so far (lets paged views tell the model the page moved on). */
  get commits(): number {
    return this.commitCount
  }

  private commit(result: CaptureResult): void {
    this.commitCount++
    this.baseline = { text: result.text, url: result.url }
    this.refs = result.refs
    this.refScope = result.scope
  }

  private refsForCapture(state: MainFrameState): RefMap {
    if (shouldResetRefs(this.refScope, state)) {
      const fresh = new RefMap(this.refCounter)
      fresh.continueNumberingFrom(this.refs)
      return fresh
    }
    return this.refs.forkForSnapshot()
  }

  private async readMainFrameState(
    session: ProtocolApi,
  ): Promise<MainFrameState> {
    try {
      const result = await session.Page.getFrameTree()
      const tree = result.frameTree as FrameTreeNode
      return {
        url: frameUrl(tree.frame),
        documentId: frameDocumentId(tree.frame),
        frameDocuments: collectFrameDocuments(tree),
      }
    } catch {
      return {
        url: await this.readRegistryUrl(),
        frameDocuments: new Map(),
      }
    }
  }

  /** Reads the tab registry URL after frame-tree lookup has already failed. */
  private async readRegistryUrl(): Promise<string> {
    try {
      return (await this.page.currentUrl()) ?? 'unknown'
    } catch {
      return 'unknown'
    }
  }

  private async stableDocumentIdForFrame(
    rootSession: ProtocolApi,
    frameId: FrameId | undefined,
    frameDocuments: Map<FrameId | undefined, DocumentId>,
  ): Promise<DocumentId | undefined> {
    const beforeDocumentId = frameDocuments.get(frameId)
    // Acira addition: a cross-origin (out-of-process) iframe is invisible to the page's Page.getFrameTree, so its
    // document identity comes from its own session. Without it refs inside OOPIFs are unstable fallback refs and
    // survive navigations of the iframe.
    if (
      frameId !== undefined &&
      beforeDocumentId === undefined &&
      this.frames.isOopif?.(frameId)
    ) {
      const first = await this.oopifDocumentId(frameId)
      const second = await this.oopifDocumentId(frameId)
      return first !== undefined && first === second ? first : undefined
    }
    if (frameId === undefined || beforeDocumentId === undefined) {
      return beforeDocumentId
    }

    const latest = await this.readFrameDocuments(rootSession).catch(
      () => undefined,
    )
    const afterDocumentId = latest?.get(frameId)
    return afterDocumentId === beforeDocumentId ? beforeDocumentId : undefined
  }

  /** documentId (frameId:loaderId) of an out-of-process iframe, read from the iframe's own CDP session. */
  private async oopifDocumentId(frameId: FrameId): Promise<DocumentId | undefined> {
    try {
      const { session } = this.frames.resolveFrameTarget(frameId)
      const tree = await session.Page.getFrameTree()
      const frame = tree?.frameTree?.frame as { id?: string; loaderId?: string } | undefined
      return frame?.id && frame.loaderId ? `${frame.id}:${frame.loaderId}` : undefined
    } catch {
      return undefined
    }
  }

  private async readFrameDocuments(
    session: ProtocolApi,
  ): Promise<Map<FrameId | undefined, DocumentId>> {
    const result = await session.Page.getFrameTree()
    return collectFrameDocuments(result.frameTree as FrameTreeNode)
  }
}

function knownUrlsDiffer(beforeUrl: string, afterUrl: string): boolean {
  return (
    beforeUrl !== 'unknown' && afterUrl !== 'unknown' && beforeUrl !== afterUrl
  )
}

function knownMainFrameChanged(
  before: MainFrameState,
  after: MainFrameState,
): boolean {
  if (knownUrlsDiffer(before.url, after.url)) return true
  return (
    before.documentId !== undefined &&
    after.documentId !== undefined &&
    before.documentId !== after.documentId
  )
}

function shouldResetRefs(
  current: RefScope | undefined,
  next: MainFrameState,
): boolean {
  if (current === undefined || next.documentId === undefined) return true
  if (current.documentId !== next.documentId) return true
  return knownUrlsDiffer(current.url, next.url)
}

function refScopeFrom(state: MainFrameState): RefScope | undefined {
  if (state.documentId === undefined) return undefined
  return { documentId: state.documentId, url: state.url }
}

function collectFrameDocuments(
  tree: FrameTreeNode,
): Map<FrameId | undefined, DocumentId> {
  const documents = new Map<FrameId | undefined, DocumentId>()

  function visit(node: FrameTreeNode, isRoot: boolean): void {
    const documentId = frameDocumentId(node.frame)
    if (documentId !== undefined) {
      documents.set(isRoot ? undefined : node.frame.id, documentId)
      documents.set(node.frame.id, documentId)
    }
    for (const child of node.childFrames ?? []) visit(child, false)
  }

  visit(tree, true)
  return documents
}

function frameDocumentId(
  frame: FrameTreeNode['frame'],
): DocumentId | undefined {
  if (frame.loaderId === undefined) return undefined
  return `${frame.id}:${frame.loaderId}`
}

function frameUrl(frame: FrameTreeNode['frame']): string {
  return frame.url ? `${frame.url}${frame.urlFragment ?? ''}` : 'unknown'
}

/** Resolve an iframe element to the frameId of its embedded document. */
async function resolveChildFrameId(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<FrameId | undefined> {
  try {
    const described = await session.DOM.describeNode({
      backendNodeId,
      depth: 1,
    })
    const node = described.node as {
      contentDocument?: { frameId?: string }
      frameId?: string
    }
    return node.contentDocument?.frameId ?? node.frameId
  } catch {
    return undefined
  }
}
