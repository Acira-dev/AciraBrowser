// SPDX-License-Identifier: AGPL-3.0-only
// The windowed outline of a tab, built by the vendored page-perception code (vendor/nanobrowser-perception) and handed to this product in its own forms:
//   * capture: the vendored capture reads the accessibility tree of every frame and the DOMSnapshot layout, through windowed/cdp-port.ts;
//   * masking: BEFORE the vendored code builds anything, this product's own rules run on the captured tree: password / card / one-time-code values are replaced (findSensitiveValueNodes),
//     and the nodes of the browser's own overlay, ad containers and text the person cannot see are taken out. The vendored masking runs on top;
//   * refs: every element reference that is shown is minted into THIS product's RefMap, so a ref resolves, is revalidated and acts through the same observer, trusted-input path and
//     policy gate as before. A ref that is not shown (outside the window or cut) is not in the table: for the model it does not exist;
//   * text: the vendored lines are re-printed as `- role "name" ... [ref=eN]` (the outline format the rest of the product reads), brackets in page text are neutralised, and the position
//     header and every omission the vendored code states come first.
// Nothing here clicks, types, scrolls or navigates: the vendored code reads, and the adapter lets only read methods through.

import { buildObservation, DEFAULT_BUDGET } from '../../../vendor/nanobrowser-perception/src/browser-control/core/perception/observe'
import type { Capture, FrameCapture } from '../../../vendor/nanobrowser-perception/src/browser-control/core/perception/capture'
import { captureTier1 } from '../../../vendor/nanobrowser-perception/src/browser-control/core/perception/capture'
import type { AXNode } from '../../../vendor/nanobrowser-perception/src/browser-control/core/perception/ax'
import { RefRegistry } from '../../../vendor/nanobrowser-perception/src/browser-control/core/refs'
import { redactCardNumbers } from '../../runtime/secret-inputs'
import { findSensitiveValueNodes } from '../field-redact'
import { findAdNodeIds } from '../observer/ad-nodes'
import { findFieldFacts, formatFieldFacts, type FieldFacts } from '../observer/field-facts'
import type { FrameRegistry } from '../observer/frames'
import { findInvisibleNodeIds } from '../observer/invisible-nodes'
import { findOverlayNodeIds } from '../overlay-exclude'
import type { ProtocolApi } from '../protocol'
import type { DocumentId, RefMap } from '../snapshot/refs'
import { windowedPorts, WINDOWED_TAB_ID } from './cdp-port'
import type { WindowedMode } from './switch'

/** Per page state the capture keeps between snapshots (which sessions already have their domains enabled). */
export interface WindowedState {
  enabledSessions: Set<string>
  /** The numbers of the last snapshot, for measurement and tests. */
  last?: WindowedStats
}

export interface WindowedStats {
  captureMs: number
  buildMs: number
  /** elements with a ref in the whole page / shown */
  refsTotal: number
  refsShown: number
  omittedNotices: string[]
  chars: number
}

export const newWindowedState = (): WindowedState => ({ enabledSessions: new Set() })

export interface WindowedInput {
  root: ProtocolApi
  frames: FrameRegistry
  /** the working ref table of this capture (the observer's fork) */
  refs: RefMap
  adListed?: (url: string) => boolean
  /** the document id the observer uses for a frame (undefined: the main frame) */
  documentIdFor(frameId: string | undefined): Promise<DocumentId | undefined>
  state: WindowedState
  mode: WindowedMode
  /** every element, no window and no character cut (a search over the whole page): refs of the whole page are minted */
  full?: boolean
}

const HIDDEN = '[hidden]'
const clean = (s: string): string => s.replace(/\[/g, '(').replace(/\]/g, ')')
const cleanHeader = (s: string): string => clean(s).replace(/\s+/g, ' ')

/** Marks every node of the given backend ids and everything below them as ignored (the vendored code skips ignored nodes). */
function ignoreSubtrees(nodes: AXNode[], ids: Set<number>): void {
  if (ids.size === 0) return
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const seen = new Set<string>()
  const mark = (n: AXNode): void => {
    if (seen.has(n.nodeId)) return
    seen.add(n.nodeId)
    n.ignored = true
    n.name = undefined
    n.value = undefined
    for (const c of n.childIds ?? []) {
      const child = byId.get(c)
      if (child) mark(child)
    }
  }
  for (const n of nodes) if (n.backendDOMNodeId !== undefined && ids.has(n.backendDOMNodeId)) mark(n)
}

/** The quoted name on a vendored outline line (`textbox "Phone" ...`), for the placeholder-equals-name rule. */
const shownName = (rest: string): string => /^\S+ "((?:[^"\\]|\\.)*)"/.exec(rest)?.[1] ?? ''

/** This product's own scrub, applied to the captured trees before the vendored code builds the outline. */
async function maskCapture(capture: Capture, root: ProtocolApi, frames: FrameRegistry): Promise<Map<number, FieldFacts>> {
  // BU2: what each control of the MAIN document accepts (the same read as the default outline: observer/field-facts.ts); secret fields carry their kind only
  let fieldFacts = new Map<number, FieldFacts>()
  await Promise.all(
    capture.frames.map(async (frame: FrameCapture, i: number) => {
      if (frame.status !== 'captured') return
      const isMain = i === 0
      const { session } = frames.resolveFrameTarget(isMain ? undefined : frame.frameId)
      const [hidden, overlay, ads, invisible, facts] = await Promise.all([
        findSensitiveValueNodes(session, frame.nodes as never),
        isMain ? findOverlayNodeIds(session) : Promise.resolve(new Set<number>()),
        isMain ? findAdNodeIds(session) : Promise.resolve(new Set<number>()),
        isMain ? findInvisibleNodeIds(session) : Promise.resolve(new Set<number>()),
        isMain ? findFieldFacts(session) : Promise.resolve(new Map<number, FieldFacts>()),
      ])
      if (isMain) fieldFacts = facts
      for (const n of frame.nodes) {
        if (n.backendDOMNodeId !== undefined && hidden.has(n.backendDOMNodeId) && n.value && String(n.value.value ?? '') !== '') {
          n.value = { type: 'string', value: HIDDEN }
        }
      }
      ignoreSubtrees(frame.nodes, overlay)
      ignoreSubtrees(frame.nodes, ads)
      ignoreSubtrees(frame.nodes, invisible)
    }),
  )
  void root
  return fieldFacts
}

/** Builds the windowed outline text and mints the shown refs into `input.refs`. */
export async function captureWindowed(input: WindowedInput): Promise<string> {
  const { cdp, topology } = windowedPorts(input.root, input.frames, input.adListed)
  const t0 = performance.now()
  const capture = await captureTier1(WINDOWED_TAB_ID, cdp, topology, { enabledSessions: input.state.enabledSessions })
  const captureMs = performance.now() - t0
  const fieldFacts = await maskCapture(capture, input.root, input.frames)
  const t1 = performance.now()
  const registry = new RefRegistry('w')
  const obs = buildObservation(capture, registry, input.full ? { mode: 'all', window: 'page', budget: Number.MAX_SAFE_INTEGER } : { mode: 'all', window: input.mode, budget: DEFAULT_BUDGET })

  // refs: mint in document order for all (so "the nth element of this role and name" counts the same as in the full outline), keep only the shown ones in the table
  const mainFrameId = capture.frames[0]?.frameId
  const shownSet = new Set(obs.refs)
  const documentIds = new Map<string | undefined, Promise<DocumentId | undefined>>()
  const documentOf = (frameId: string | undefined): Promise<DocumentId | undefined> => {
    let p = documentIds.get(frameId)
    if (!p) documentIds.set(frameId, (p = input.documentIdFor(frameId)))
    return p
  }
  const ours = new Map<string, string>()
  for (const [theirs, shown] of obs.shown) {
    const rec = registry.get(theirs)
    if (!rec) continue
    const frameId = rec.frameId === mainFrameId ? undefined : rec.frameId
    const ref = input.refs.mint({
      backendNodeId: rec.backendNodeId,
      role: shown.print.role,
      name: shown.print.name,
      documentId: await documentOf(frameId),
      frameId,
    })
    if (shownSet.has(theirs)) ours.set(theirs, ref)
    else input.refs.byRef.delete(ref)
  }

  // text: the position header and the omissions, then the outline lines in this product's format
  const lines: string[] = [`# ${cleanHeader(obs.header)}`, ...obs.notices.map((n) => `# ${cleanHeader(n)}`)]
  for (const raw of obs.body.split('\n')) {
    const m = /^(\s*)(?:\[([^\]]+)\] )?([\s\S]*)$/.exec(raw)
    if (!m) continue
    const [, indent, theirs, rest] = m as unknown as [string, string, string | undefined, string]
    const ref = theirs !== undefined ? ours.get(theirs) : undefined
    // BU2: the facts of a main-document control go on its line, after the ref (as in the default outline)
    const rec = theirs !== undefined ? registry.get(theirs) : undefined
    const facts = rec && rec.frameId === mainFrameId ? formatFieldFacts(fieldFacts.get(rec.backendNodeId), shownName(rest)) : ''
    lines.push(`${indent}- ${clean(rest)}${ref ? ` [ref=${ref}]` : ''}${facts}`)
  }
  let text = lines.join('\n')
  // values the vendored masking took out of the page are never printed; if one still shows up in a name or a note it is replaced here too
  for (const secret of obs.secrets) if (secret.length >= 3) text = text.split(secret).join(HIDDEN)
  // a card number printed as plain page text (not in a field) is hidden the way the host scrubber hides it
  text = redactCardNumbers(text)

  input.state.last = {
    captureMs: Math.round(captureMs),
    buildMs: Math.round(performance.now() - t1),
    refsTotal: obs.shown.size,
    refsShown: ours.size,
    omittedNotices: obs.notices.filter((n) => /more actionable elements|outline cut|not captured|Layout was not captured/.test(n)),
    chars: text.length,
  }
  return text
}
