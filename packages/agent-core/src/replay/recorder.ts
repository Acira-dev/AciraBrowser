// SPDX-License-Identifier: AGPL-3.0-only
// Flight recorder capture (F18). Frames: pre-action (with the target box) on every Ask/quarantine, post-action after
// each write, ~1 fps per owned tab of a running run, and a final frame per tab. Frames are masked JPEGs from
// host.captureTab (password/card/OTP fields masked by the host) stored through the Store (disk) plus a `frames` row.
// When to capture follows the idea in BrowserOS neo-trace screenshot_rule.rs (ideas only; Rust not ported).
// Never captured: while V says capture is withheld (vault fill), during takeover, or when recording is off
// (except an ephemeral pre-action frame, which the approval card needs and which is deleted afterwards).

import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserHost, CapturePaint, ProfileRef, Rect, Store, TabId } from '../contracts'
import { withTimeout } from '../runtime/util'
import type { FrameProtection, FrameSealer } from './protected'

export type FrameKind = 'pre' | 'post' | 'tick' | 'final' | 'act'

/** How a capture relates to the page it shows (the host fills it when asked with `meta: true`). */
export interface CaptureMeta {
  /** Size of the stored picture (after any downscale to the frame width cap). */
  imageW: number
  imageH: number
  /** The CSS viewport the picture shows (window.innerWidth/innerHeight): the space getBoundingClientRect is measured in. */
  cssW: number
  cssH: number
  dpr: number
  scrollX: number
  scrollY: number
  /** False when the page resized, scrolled or was pinch-zoomed while the picture was taken: no box is drawn then (never a guessed one). */
  stable: boolean
  /** AP-4: how many boxes the host painted over the picture (set only by a host that honoured `paint`); a masked frame is stored only when this equals the boxes asked for. */
  painted?: number
}

/**
 * Maps a target rect measured in CSS viewport pixels onto the stored picture and clamps it to the picture. The picture may be larger than the CSS viewport
 * (device pixel ratio 1.5, 2, browser zoom) or smaller (downscaled to 1280 px wide); the box always lands on the same element. Undefined when the box cannot be
 * placed honestly: unknown or unstable capture, or the element is not inside the visible viewport.
 */
export function boxToImage(box: Rect | undefined, meta: CaptureMeta | undefined): Rect | undefined {
  if (!box || !meta || !meta.stable) return undefined
  const { imageW, imageH, cssW, cssH } = meta
  if (![imageW, imageH, cssW, cssH].every((n) => Number.isFinite(n) && n > 0)) return undefined
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) return undefined
  const sx = imageW / cssW
  const sy = imageH / cssH
  // HL1: one scale per axis for everything that is drawn on the picture; a picture whose two scales disagree by more than rounding (a crop, a stretched capture) is not one this mapping can place a box on
  if (Math.abs(sx - sy) / Math.max(sx, sy) > 0.02) return undefined
  const x0 = Math.max(0, box.x * sx)
  const y0 = Math.max(0, box.y * sy)
  const x1 = Math.min(imageW, (box.x + box.width) * sx)
  const y1 = Math.min(imageH, (box.y + box.height) * sy)
  if (x1 - x0 < 1 || y1 - y0 < 1) return undefined
  const round = (n: number) => Math.round(n * 10) / 10
  return { x: round(x0), y: round(y0), width: round(x1 - x0), height: round(y1 - y0) }
}

/** HL1: true when two rects of the same element (CSS viewport pixels) are the same place within `tolerance` CSS pixels on every edge. */
export function rectsAgree(a: Rect | undefined, b: Rect | undefined, tolerance = 2): boolean {
  if (!a || !b) return false
  const all = [a.x, a.y, a.width, a.height, b.x, b.y, b.width, b.height]
  if (!all.every(Number.isFinite)) return false
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance && Math.abs(a.x + a.width - (b.x + b.width)) <= tolerance && Math.abs(a.y + a.height - (b.y + b.height)) <= tolerance
}

/**
 * HL1: the box was measured BEFORE the picture was taken; a sticky header that moved, a menu that opened or a late layout shift in between would put it in the wrong place.
 * `verify` measures the same element again AFTER the capture (bounded); the box is kept only when both measurements agree. Anything else (no answer, another place) = no box.
 */
export async function boxStillThere(measured: Rect | undefined, verify: () => Promise<Rect | undefined>, tolerance = 2): Promise<boolean> {
  if (!measured) return false
  try {
    return rectsAgree(measured, await withTimeout(verify(), 1000, undefined), tolerance)
  } catch {
    return false
  }
}

/**
 * REPLAY1: maps the point an action was aimed at (CSS viewport pixels) onto the stored picture. Same honesty as boxToImage: undefined when the capture is unknown or
 * unstable, or the point is not inside the visible viewport (never a guessed or clamped place).
 */
export function pointToImage(point: { x: number; y: number } | undefined, meta: CaptureMeta | undefined): { x: number; y: number } | undefined {
  if (!point || !meta || !meta.stable) return undefined
  const { imageW, imageH, cssW, cssH } = meta
  if (![imageW, imageH, cssW, cssH].every((n) => Number.isFinite(n) && n > 0)) return undefined
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x > cssW || point.y > cssH) return undefined
  const round = (n: number) => Math.round(n * 10) / 10
  return { x: round((point.x * imageW) / cssW), y: round((point.y * imageH) / cssH) }
}

/** RP-2: what the host saw of the page around one capture (attached to the returned bytes, like captureMeta). */
export interface CaptureUrls {
  /** The page's URL before the mask went on, and after the picture was taken. */
  before?: string
  after?: string
  /** True when a document committed in the tab during the capture (the host normally drops such a picture). */
  navigated?: boolean
}

/** The site of a URL (protocol + host), '' when it has none. */
function siteOf(url: string | undefined): string {
  try {
    const u = new URL(String(url ?? ''))
    return `${u.protocol}//${u.hostname}`
  } catch {
    return ''
  }
}

export interface FrameRow {
  id: string
  runId: string
  chatId: string
  seq: number
  tabId: TabId
  at: number
  kind: FrameKind
  /** The target box in PICTURE pixels (what the panel draws on the screenshot). */
  box?: Rect
  /** The same box as measured on the page (CSS pixels) and the capture it was mapped through, kept for audit. */
  boxCss?: Rect
  /** REPLAY1: where the action of this step was aimed (the centre of its target), in PICTURE pixels: the replay draws the pointer there. Coordinates only, no text. */
  point?: { x: number; y: number }
  capture?: CaptureMeta
  profile?: ProfileRef
  /** The helper whose step took this frame (parallel workers), so the replay can say who did what. */
  workerId?: string
  /** Store path of the JPEG (returned by Store.saveFrame). */
  path: string
  bytes: number
  /** Kept only until the run ends (recording is off; the frame existed for an approval card). */
  ephemeral?: boolean
  /** AP-4: taken while a vault fill was on screen, with solid boxes painted over the filled fields. Approval card only, always dropped when the run ends. */
  masked?: boolean
  /** RP-2: a page of a sensitive site (or one on the person's list): the stored file is SEALED (replay/protected.ts) and opens only after the person verifies. */
  protected?: FrameProtection
}

/** What the recorder needs to know about a run (the runtime's Run satisfies this structurally). */
export interface RecorderRun {
  id: string
  chatId: string
  home: ProfileRef
  isLive(): boolean
  takeoverFor(tabId: TabId): unknown
  /** True while the run waits for the person to decide (approval, safety ask, task card, account / lease consent): the ~1 fps loop pauses. */
  waitingOnPerson?(): boolean
}

/** A frame older than this when a wait starts is refreshed once (what the person is deciding on), then the loop pauses. */
export const WAIT_STALE_MS = 2000

export interface RecorderDeps {
  host: Pick<BrowserHost, 'captureTab' | 'describesCaptures'>
  store: Store
  now?: () => number
  recordingEnabled?: () => boolean
  /**
   * RP-2: how this tab's page is recorded. undefined = ordinary; a FrameProtection = a sensitive site or one on the person's list, recorded as a
   * protected (sealed) frame through `protect`. A check that fails counts as protected.
   */
  protectionFor?: (tabId: TabId) => FrameProtection | undefined | Promise<FrameProtection | undefined>
  /** RP-2: the same answer for a URL (the host reports the page's URL before and after each capture). */
  protectionForUrl?: (url: string) => FrameProtection | undefined
  /** RP-2: seals protected frames (replay/protected.ts). Absent or unavailable (no OS key protection): protected pages are not recorded at all. */
  protect?: FrameSealer
  /** Older form of protectionFor (true = protected site). Used only when protectionFor is not given. */
  isRecordingExcluded?: (tabId: TabId) => boolean | Promise<boolean>
  /** RP-1: how many days a recorded frame is kept (the person's setting); default 14. */
  retentionDays?: () => number
  /** V: a card/password was filled in this document; frames stay withheld until the document changes. */
  isCaptureWithheld?: (tabId: TabId) => boolean
  /** VAULT3: true when the page of this tab SHOWS a copy of a value the vault typed (a later document that paints it). Such a page is not recorded; a probe that cannot answer withholds. */
  showsFilledValue?: (tabId: TabId) => Promise<boolean>
  onError?: (where: string, error: unknown) => void
  /** 1 fps loop period. */
  tickMs?: number
  /** A tick is skipped when the tab already has a frame younger than this. */
  minGapMs?: number
  captureTimeoutMs?: number
  /** Which profile a tab belongs to (for the badge on every frame). */
  profileOf?: (run: RecorderRun, tabId: TabId) => ProfileRef | undefined
  jpegQuality?: number
}

export interface FrameRequest {
  tabId: TabId
  kind: FrameKind
  /** The helper (parallel worker) whose step this frame belongs to; absent for the lead's own steps and for the ~1 fps loop. */
  workerId?: string
  box?: Rect
  /** REPLAY1: the point the action is aimed at (CSS viewport pixels of the page): mapped onto the picture like `box`, dropped when it cannot be placed honestly. */
  point?: { x: number; y: number }
  profile?: ProfileRef
  /** Approval cards need a screenshot even when recording is off; it is stored ephemerally. */
  forApproval?: boolean
  /**
   * AP-4: the only way to take a picture of a tab whose capture is withheld (a saved card or login was just filled): the host paints solid boxes over these
   * viewport rects before the picture leaves it. Honoured for approval frames only; nothing else is ever captured from a withheld tab.
   */
  paint?: CapturePaint
  /** HL1: measures the target's box again after the capture (same element, CSS viewport pixels); the box is dropped when it moved or cannot be measured. */
  verifyBox?: () => Promise<Rect | undefined>
}

export const FRAME_RETENTION_MS = 14 * 24 * 60 * 60 * 1000

/** What F's AgentStore offers beyond contracts.Store (duck-typed: absent on the in-memory test store). */
interface FrameStoreExt {
  deleteFrames?(filter?: { runId?: string; before?: number }): number
  paths?: { framesDir?: string }
}

/** list(filter) with a defensive JS filter, in case a Repo implementation ignores unknown filter keys. */
export function listWhere<T extends { id: string }>(store: Store, table: string, filter: Record<string, unknown>): T[] {
  const rows = store.repo<T>(table).list(filter)
  return rows.filter((row) => Object.entries(filter).every(([k, v]) => (row as unknown as Record<string, unknown>)[k] === v))
}

interface Watch {
  run: RecorderRun
  tabId: TabId
  timer: ReturnType<typeof setInterval>
  busy: boolean
  /** The run is waiting for the person: no ticks until the decision arrives. */
  paused: boolean
}

export class FlightRecorder {
  private readonly nextSeqByRun = new Map<string, number>()
  private readonly lastAtByTab = new Map<TabId, number>()
  private readonly lastSeqByTab = new Map<TabId, { runId: string; seq: number }>()
  private readonly watches = new Map<TabId, Watch>()
  private readonly now: () => number

  constructor(private readonly deps: RecorderDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Recording is opt-in: with no setting hook (tests) it is on, with one the answer is the person's; a hook that fails means off. */
  get enabled(): boolean {
    try {
      return this.deps.recordingEnabled?.() ?? true
    } catch {
      return false
    }
  }

  /** RP-2: is this tab's page protected? When in doubt (the check failed) it is. */
  private async protection(tabId: TabId): Promise<FrameProtection | undefined> {
    try {
      if (this.deps.protectionFor) return (await this.deps.protectionFor(tabId)) ?? undefined
      return (await this.deps.isRecordingExcluded?.(tabId)) ? { why: 'sensitive', label: 'sensitive site' } : undefined
    } catch {
      return { why: 'sensitive', label: 'sensitive site' }
    }
  }

  /** RP-2: protection of a URL the host reported for a capture (before / after it). A failing check counts as protected. */
  private protectionOfUrl(url: string | undefined): FrameProtection | undefined {
    if (!url || !this.deps.protectionForUrl) return undefined
    try {
      return this.deps.protectionForUrl(url) ?? undefined
    } catch {
      return { why: 'sensitive', label: 'sensitive site' }
    }
  }

  /** The sealer, when protected frames can be written now. */
  private sealer(): FrameSealer | undefined {
    try {
      return this.deps.protect?.available() ? this.deps.protect : undefined
    } catch {
      return undefined
    }
  }

  private seqFor(runId: string): number {
    let n = this.nextSeqByRun.get(runId)
    if (n === undefined) {
      const existing = listWhere<FrameRow>(this.deps.store, 'frames', { runId })
      n = existing.reduce((m, r) => Math.max(m, r.seq), 0) + 1
    }
    this.nextSeqByRun.set(runId, n + 1)
    return n
  }

  private async showsFilled(tabId: TabId): Promise<boolean> {
    const probe = this.deps.showsFilledValue
    if (!probe) return false
    try {
      return (await withTimeout(probe(tabId), 2000, true)) !== false
    } catch {
      return true
    }
  }

  /** Captures one frame. Resolves to the stored row, or undefined when nothing was recorded (withheld, off, failed). */
  async frame(run: RecorderRun, req: FrameRequest): Promise<FrameRow | undefined> {
    let recording = this.enabled
    // RP-2 (17 Nov 2026): a sensitive site or one on the person's list is recorded as a PROTECTED frame: sealed at rest, viewable only after the person
    // verifies at this PC. When nothing can be sealed (no OS key protection) such a page is not recorded at all; its approval screenshot, which the card
    // needs, is then kept only until the run ends (as before).
    const before = recording || req.forApproval ? await this.protection(req.tabId) : undefined
    if (before && !this.sealer()) recording = false
    if (!recording && !req.forApproval) return undefined
    // A withheld tab (a vault fill is on screen) is only ever captured for an approval card AND with the filled fields painted over; never for a tick or a record.
    const masked = this.deps.isCaptureWithheld?.(req.tabId) === true
    if (masked && !(req.forApproval && req.paint)) return undefined
    if (run.takeoverFor(req.tabId)) return undefined
    // VAULT3: the same rule as the screenshot tool: a page that paints a copy of a filled value is never recorded (not even for an approval card); zero cost while the vault typed nothing
    if (await this.showsFilled(req.tabId)) return undefined
    try {
      const capture = this.deps.host.captureTab(req.tabId, { quality: this.deps.jpegQuality ?? 60, mask: true, ...(req.box || req.point || masked ? { meta: true } : {}), ...(masked ? { paint: req.paint } : {}) })
      const bytes = await withTimeout(capture, this.deps.captureTimeoutMs ?? 3000, undefined)
      if (!bytes || bytes.length === 0) return undefined
      const meta = (bytes as { captureMeta?: CaptureMeta }).captureMeta
      // The box handed in is in CSS pixels of the page; the stored picture has its own size. A box that cannot be mapped is dropped, never guessed.
      // A host that does not describe its captures (test doubles) hands the box through unchanged; the Acira browser host always describes them.
      // HL1: a host that DESCRIBES its captures (the Acira browser) and sent no description gives no box: a CSS-pixel box on a picture of another size is the wrong place
      const strict = this.deps.host.describesCaptures === true
      let box = req.box ? (meta ? boxToImage(req.box, meta) : strict ? undefined : req.box) : undefined
      // (test doubles that do not describe their captures keep the pass-through above and are not asked to measure again: the fake page has no live layout to read)
      if (strict && box && req.verifyBox && !(await boxStillThere(req.box, req.verifyBox))) box = undefined
      const point = req.point ? (meta ? pointToImage(req.point, meta) : strict ? undefined : req.point) : undefined
      // Re-check after the await: the user may have taken over or a vault fill started meanwhile.
      if ((!masked && this.deps.isCaptureWithheld?.(req.tabId)) || run.takeoverFor(req.tabId)) return undefined
      // VAULT3: the page may have moved to one that paints a copy while the picture was taken
      if (await this.showsFilled(req.tabId)) return undefined
      // A masked picture is only believable when the HOST says it painted every box (a host that ignored `paint` would hand back an unmasked page).
      if (masked && !(meta && meta.stable && meta.painted === req.paint?.rects.length)) return undefined
      // RP-2 (board #2): decide "protected" from what the picture can show, not only from the page before the capture. The page may have moved to a bank
      // while the mask, the wait and the capture queue ran: protected when the page before OR after the capture is sensitive (or the check fails), when
      // the host saw either URL as sensitive, or when the host says the page changed site during the capture.
      const after = await this.protection(req.tabId)
      const urls = (bytes as { captureUrls?: CaptureUrls }).captureUrls
      const moved = !!urls && (urls.navigated === true || siteOf(urls.before) !== siteOf(urls.after))
      const protection = before ?? after ?? (urls ? this.protectionOfUrl(urls.before) ?? this.protectionOfUrl(urls.after) : undefined) ?? (moved ? { why: 'sensitive' as const, label: 'sensitive site' } : undefined)
      const sealer = protection ? this.sealer() : undefined
      if (protection && !sealer) {
        if (!req.forApproval) return undefined // it cannot be protected, so it is not recorded (fail closed)
        recording = false // the approval card's picture only, dropped when the run ends (as before)
      }
      const seq = this.seqFor(run.id)
      const at = this.now()
      // RP-2: a protected page is stored sealed (the masked picture: password / card / code fields were blurred by the host before it left the page).
      // The approval card's own picture is also held in memory while that approval waits: the person is at the screen deciding.
      let stored: Uint8Array = bytes
      if (protection && sealer) {
        stored = sealer.seal(run.id, seq, bytes)
        if (req.forApproval) sealer.holdForApproval?.(run.id, seq, bytes)
      }
      const path = this.deps.store.saveFrame(run.id, seq, stored)
      const profile = req.profile ?? this.deps.profileOf?.(run, req.tabId) ?? run.home
      const row: FrameRow = {
        id: `${run.id}:${seq}`,
        runId: run.id,
        chatId: run.chatId,
        seq,
        tabId: req.tabId,
        at,
        kind: req.kind,
        ...(req.workerId && req.workerId !== 'root' ? { workerId: req.workerId } : {}),
        ...(box ? { box } : {}),
        ...(req.box ? { boxCss: req.box } : {}),
        ...(point ? { point } : {}),
        ...(meta ? { capture: meta } : {}),
        profile,
        path,
        bytes: stored.length,
        ...(recording && !masked ? {} : { ephemeral: true }),
        ...(masked ? { masked: true } : {}),
        ...(protection && sealer ? { protected: protection } : {}),
      }
      this.deps.store.repo<FrameRow>('frames').put(row)
      this.lastAtByTab.set(req.tabId, at)
      if (recording && !masked) this.lastSeqByTab.set(req.tabId, { runId: run.id, seq })
      return row
    } catch (error) {
      this.deps.onError?.('recorder.frame', error)
      return undefined
    }
  }

  /** The seq of the latest recorded (not ephemeral) frame of this tab for this run; undefined while recording is off or nothing was captured. */
  latestSeq(runId: string, tabId: TabId): number | undefined {
    if (!this.enabled) return undefined
    const last = this.lastSeqByTab.get(tabId)
    return last && last.runId === runId ? last.seq : undefined
  }

  /** Starts the ~1 fps loop for an owned tab of a running run. Idempotent. */
  watchTab(run: RecorderRun, tabId: TabId): void {
    if (this.watches.has(tabId)) return
    const tickMs = this.deps.tickMs ?? 1000
    const watch: Watch = {
      run,
      tabId,
      busy: false,
      paused: false,
      timer: setInterval(() => void this.tick(watch), tickMs),
    }
    ;(watch.timer as { unref?: () => void }).unref?.()
    this.watches.set(tabId, watch)
  }

  private waiting(run: RecorderRun): boolean {
    try {
      return run.waitingOnPerson?.() === true
    } catch {
      return false // an unknown answer keeps recording (more frames, never fewer)
    }
  }

  private async tick(watch: Watch): Promise<void> {
    const { run, tabId } = watch
    if (watch.busy) return
    if (!run.isLive()) return
    if (!this.enabled) return
    if (run.takeoverFor(tabId)) return
    if (this.deps.isCaptureWithheld?.(tabId)) return
    // Waiting for the person's decision: one fresh frame when the wait starts (if the last one is stale), then nothing until the decision arrives.
    if (this.waiting(run)) return this.pause(watch)
    if (watch.paused) return this.resume(watch)
    const last = this.lastAtByTab.get(tabId)
    if (last !== undefined && this.now() - last < (this.deps.minGapMs ?? 1000)) return
    await this.capture(watch)
  }

  private async capture(watch: Watch): Promise<void> {
    if (watch.busy) return
    watch.busy = true
    try {
      await this.frame(watch.run, { tabId: watch.tabId, kind: 'tick' })
    } finally {
      watch.busy = false
    }
  }

  private async pause(watch: Watch): Promise<void> {
    if (watch.paused) return
    watch.paused = true
    const last = this.lastAtByTab.get(watch.tabId)
    if (last === undefined || this.now() - last > WAIT_STALE_MS) await this.capture(watch)
  }

  /** The decision arrived (Allow, Deny, expiry): one frame now, then the normal loop again for whatever the agent does next. */
  private async resume(watch: Watch): Promise<void> {
    if (!watch.paused) return
    watch.paused = false
    if (!watch.run.isLive() || !this.enabled || watch.run.takeoverFor(watch.tabId) || this.deps.isCaptureWithheld?.(watch.tabId)) return
    await this.capture(watch)
  }

  /**
   * Told by the runtime whenever a run starts or stops waiting for the person (its state changed, or a consent card opened / closed), so the pause
   * and the decision frame happen at once instead of at the next tick.
   */
  waitChanged(run: RecorderRun): void {
    const waiting = this.waiting(run)
    for (const watch of this.watches.values()) {
      if (watch.run.id !== run.id) continue
      if (waiting) void this.pause(watch).catch((error) => this.deps.onError?.('recorder.pause', error))
      else if (watch.paused) void this.resume(watch).catch((error) => this.deps.onError?.('recorder.resume', error))
    }
  }

  /** Test / diagnostics: is the loop of this tab paused for a decision? */
  isPaused(tabId: TabId): boolean {
    return this.watches.get(tabId)?.paused === true
  }

  /** Stops the loop for a tab; with `final` also stores the last frame of the tab. */
  async unwatchTab(run: RecorderRun, tabId: TabId, opts: { final?: boolean } = {}): Promise<void> {
    const watch = this.watches.get(tabId)
    if (watch) {
      clearInterval(watch.timer)
      this.watches.delete(tabId)
    }
    if (opts.final) await this.frame(run, { tabId, kind: 'final' })
    this.lastAtByTab.delete(tabId)
  }

  /** Stops every loop of a run (used by Stop: no more captures after this returns). */
  stopRun(runId: string): void {
    for (const [tabId, watch] of this.watches) {
      if (watch.run.id === runId) {
        clearInterval(watch.timer)
        this.watches.delete(tabId)
      }
    }
  }

  watchedTabs(): TabId[] {
    return [...this.watches.keys()]
  }

  framesOf(runId: string): FrameRow[] {
    return listWhere<FrameRow>(this.deps.store, 'frames', { runId }).sort((a, b) => a.seq - b.seq)
  }

  /** Remove ephemeral frames of a run (recording off). */
  dropEphemeral(runId: string): number {
    return this.removeRows(this.framesOf(runId).filter((r) => r.ephemeral))
  }

  /** AP-4: remove the covered approval pictures of a run (kept only while the run lives, whatever the recording setting). */
  dropMasked(runId: string): number {
    return this.removeRows(this.framesOf(runId).filter((r) => r.masked))
  }

  /** Delete one run's frames (rows and files). */
  deleteRun(runId: string): number {
    const ext = this.deps.store as unknown as FrameStoreExt
    let removed = 0
    if (typeof ext.deleteFrames === 'function') {
      try {
        removed = ext.deleteFrames({ runId })
      } catch (error) {
        this.deps.onError?.('recorder.deleteFrames', error)
      }
    }
    // Rows that survived (stores without deleteFrames, or rows F did not index) are removed one by one.
    removed += this.removeRows(this.framesOf(runId))
    this.nextSeqByRun.delete(runId)
    return removed
  }

  /** Delete every frame of every run of a chat (F30: deleting a chat deletes its frames). */
  deleteChat(chatId: string): number {
    let removed = 0
    const runIds = new Set<string>()
    for (const r of listWhere<{ id: string; chatId: string }>(this.deps.store, 'runs', { chatId })) runIds.add(r.id)
    for (const r of listWhere<FrameRow>(this.deps.store, 'frames', { chatId })) runIds.add(r.runId)
    for (const runId of runIds) removed += this.deleteRun(runId)
    return removed
  }

  /** The retention in force: the person's setting (1, 7, 14, 30 or 90 days), else 14 days. */
  retentionMs(): number {
    try {
      const days = Number(this.deps.retentionDays?.())
      if (Number.isFinite(days) && days >= 1 && days <= 365) return Math.round(days * 24 * 60 * 60 * 1000)
    } catch {
      /* the default applies */
    }
    return FRAME_RETENTION_MS
  }

  /** Retention sweep: frames older than the person's retention (default 14 days) are removed. */
  sweep(retentionMs: number = this.retentionMs()): number {
    const cutoff = this.now() - retentionMs
    const ext = this.deps.store as unknown as FrameStoreExt
    let removed = 0
    if (typeof ext.deleteFrames === 'function') {
      try {
        removed = ext.deleteFrames({ before: cutoff })
      } catch (error) {
        this.deps.onError?.('recorder.sweep', error)
      }
    }
    const old = this.deps.store.repo<FrameRow>('frames').list().filter((r) => r.at < cutoff)
    return removed + this.removeRows(old)
  }

  /**
   * XP-10: delete every frame taken in `profileId` (optionally only one run's): the screenshots of another account's pages that a run
   * recorded under its own history. Used by "Revoke, and delete what was recorded of that account".
   */
  deleteProfileFrames(profileId: string, filter: { runId?: string } = {}): number {
    const rows = this.deps.store
      .repo<FrameRow>('frames')
      .list()
      .filter((r) => r.profile?.profileId === profileId && (!filter.runId || r.runId === filter.runId))
    return this.removeRows(rows)
  }

  private removeRows(rows: FrameRow[]): number {
    const repo = this.deps.store.repo<FrameRow>('frames')
    const framesDir = (this.deps.store as unknown as FrameStoreExt).paths?.framesDir
    let n = 0
    for (const row of rows) {
      try {
        // F's store returns a frame URL (not a file path) from saveFrame, so the file is found through its frames dir.
        if (framesDir && row.runId && Number.isInteger(row.seq)) removeFile(join(framesDir, row.runId, `${row.seq}.jpg`))
        else if (row.path && !row.path.includes('://')) removeFile(row.path)
        repo.delete(row.id)
        n += 1
      } catch (error) {
        this.deps.onError?.('recorder.remove', error)
      }
    }
    return n
  }

  dispose(): void {
    for (const watch of this.watches.values()) clearInterval(watch.timer)
    this.watches.clear()
  }
}

function removeFile(path: string | undefined): void {
  if (!path) return
  try {
    rmSync(path, { force: true })
  } catch {
    // a missing or locked file must not block deleting the row
  }
}
