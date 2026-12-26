// SPDX-License-Identifier: AGPL-3.0-only
// What the approval screenshot shows (AP-1). The card must show the exact element the action would touch, so before the pre-action frame is captured the
// target is scrolled into view. This is a read-only scroll of the agent's own tab: it dispatches no input, so it can neither click nor submit anything; the
// tool would scroll to the same place before acting anyway. The rect is then read again from the live element (CSS pixels), and the recorder maps it onto the
// stored picture (replay/recorder.ts boxToImage).

import { collectMaskRects } from '../cdp/annotate'
import { scrollIntoView } from '../cdp/input/geometry'
import type { PageSession } from '../cdp/page-sessions'
import { describeResolvedRef } from '../cdp/target-facts'
import type { ActionFacts, CapturePaint, ProfileRef, Rect, ToolContext } from '../contracts'
import type { FrameRequest, FrameRow } from '../replay/recorder'
import { requirePage } from '../tools/common'
import { withheldFields, type WithheldField } from '../vault/withhold'

/**
 * Scrolls the target of `facts` into view and returns its current rect (CSS viewport pixels), or undefined when that cannot be done honestly
 * (no ref, the ref now points at another node, the page is busy). Never throws.
 */
export async function revealTargetRect(ctx: ToolContext, facts: ActionFacts): Promise<Rect | undefined> {
  const target = facts.target
  if (!facts.tabId || !target?.ref || typeof target.backendNodeId !== 'number') return undefined
  try {
    const { page } = await requirePage(ctx, facts.tabId)
    const resolved = await page.observer.resolveRef(target.ref)
    // Never scroll (or box) a different element than the one that was approved against.
    if (resolved.backendNodeId !== target.backendNodeId) return undefined
    await scrollIntoView(resolved.session, resolved.backendNodeId)
    const live = await describeResolvedRef(resolved, target.ref, page.observer.currentScope?.documentId, (frameId) => page.frames.contentOffset(frameId))
    return live.rect
  } catch {
    return undefined
  }
}

/**
 * HL1: the target's rect NOW (CSS viewport pixels of the main frame), read from the live element without scrolling or touching the page. The recorder calls it after a
 * picture was taken to prove the box measured before is still where the element is (a sticky header, a menu or a late layout shift in between would move it).
 * Undefined when the element cannot be found with certainty (no ref, the ref now points at another node, the page is busy).
 */
export async function measureTargetRect(ctx: ToolContext, facts: ActionFacts): Promise<Rect | undefined> {
  const target = facts.target
  if (!facts.tabId || !target?.ref || typeof target.backendNodeId !== 'number') return undefined
  try {
    const { page } = await requirePage(ctx, facts.tabId)
    const resolved = await page.observer.resolveRef(target.ref)
    if (resolved.backendNodeId !== target.backendNodeId) return undefined
    const live = await describeResolvedRef(resolved, target.ref, page.observer.currentScope?.documentId, (frameId) => page.frames.contentOffset(frameId))
    return live.rect
  } catch {
    return undefined
  }
}

/**
 * HL1: the picture of a trial card ("Type text?" raised before a guarded input, a held click) that has none of its own: taken NOW, with the element's rect as the page gave it
 * (CSS viewport pixels) and measured again right after the capture. The recorder maps the rect through boxToImage with THIS capture's scale and cap, and keeps the box only when the
 * element did not move and the scales agree; otherwise the card has the picture and no box. Undefined when there is nothing to box (no rect, no ref to find the element by).
 */
export async function trialCardFrame<R>(
  recorder: { frame(run: R, req: FrameRequest): Promise<FrameRow | undefined> },
  run: R,
  profile: ProfileRef | undefined,
  ctx: ToolContext,
  facts: ActionFacts,
  rect: Rect | undefined,
  measure: (ctx: ToolContext, facts: ActionFacts) => Promise<Rect | undefined> = measureTargetRect,
): Promise<FrameRow | undefined> {
  if (!facts.tabId || !rect || !facts.target?.ref) return undefined
  return recorder
    .frame(run, { tabId: facts.tabId, kind: 'pre', box: rect, verifyBox: () => measure(ctx, facts), ...(profile ? { profile } : {}), forApproval: true })
    .catch(() => undefined)
}

const COVER_PAD = 3
const MAX_COVER_RECTS = 80

/** The viewport rect (main frame CSS px) of a node, or undefined when it has no box (gone, or not rendered: nothing to hide). Throws when its place cannot be worked out. */
async function fieldRect(page: PageSession, field: WithheldField): Promise<Rect | undefined> {
  if (typeof field.backendNodeId !== 'number') throw new Error('field without a node')
  const oopif = field.frameId !== undefined && page.frames.isOopif(field.frameId)
  const session = oopif ? page.frames.resolveFrameTarget(field.frameId).session : (await page.getSession()).session
  let quads: number[][]
  try {
    quads = ((await session.DOM.getContentQuads({ backendNodeId: field.backendNodeId }))?.quads as number[][] | undefined) ?? []
  } catch {
    return undefined // removed or not rendered: no pixels to cover
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const quad of quads) {
    for (let i = 0; i + 1 < quad.length; i += 2) {
      minX = Math.min(minX, quad[i] as number)
      maxX = Math.max(maxX, quad[i] as number)
      minY = Math.min(minY, quad[i + 1] as number)
      maxY = Math.max(maxY, quad[i + 1] as number)
    }
  }
  if (!Number.isFinite(minX) || maxX - minX <= 0 || maxY - minY <= 0) return undefined
  let x = minX
  let y = minY
  if (oopif) {
    const offset = await page.frames.contentOffset(field.frameId as string)
    if (!offset) throw new Error('frame offset unknown')
    x += offset.x
    y += offset.y
  }
  return { x, y, width: maxX - minX, height: maxY - minY }
}

/**
 * AP-4: what to paint over the approval screenshot of a tab whose capture is withheld because a saved card or login was just filled. The boxes are
 * (1) every field the vault filled (their live rects, read now, in the main frame's viewport) and (2) every password / card / one-time-code field and every
 * frame that cannot be inspected (the same scan the model's screenshots use). The host paints them into the pixels in the main process; the picture is
 * refused there if the page no longer shows the viewport they were measured in. Undefined (the card stays text-only) when no filled field is known or any
 * rect cannot be resolved: a box in the wrong place is a leak.
 */
export async function coverFilledFields(ctx: ToolContext, tabId: string): Promise<CapturePaint | undefined> {
  try {
    const fields = withheldFields(tabId)
    if (fields.length === 0) return undefined
    const { page } = await requirePage(ctx, tabId)
    const { session } = await page.getSession()
    const rects: Rect[] = []
    for (const field of fields) {
      const rect = await fieldRect(page, field)
      if (rect) rects.push({ x: rect.x - COVER_PAD, y: rect.y - COVER_PAD, width: rect.width + 2 * COVER_PAD, height: rect.height + 2 * COVER_PAD })
    }
    for (const mask of await collectMaskRects(page)) rects.push(mask)
    const measured = (await session.Runtime.evaluate({
      expression: '({ w: window.innerWidth, h: window.innerHeight, sx: window.scrollX, sy: window.scrollY })',
      returnByValue: true,
    })) as { result?: { value?: { w?: number; h?: number; sx?: number; sy?: number } } }
    const v = measured.result?.value
    if (!v || !(Number(v.w) > 0) || !(Number(v.h) > 0) || !Number.isFinite(Number(v.sx)) || !Number.isFinite(Number(v.sy))) return undefined
    const viewport = { w: Number(v.w), h: Number(v.h), sx: Number(v.sx), sy: Number(v.sy) }
    const visible = rects.filter((r) => r.x + r.width > 0 && r.y + r.height > 0 && r.x < viewport.w && r.y < viewport.h)
    // Every filled field being off screen is a valid answer (the host attests it painted 0 boxes); too many boxes is not: the page is doing something odd.
    if (visible.length > MAX_COVER_RECTS) return undefined
    return { rects: visible, viewport }
  } catch {
    return undefined
  }
}
