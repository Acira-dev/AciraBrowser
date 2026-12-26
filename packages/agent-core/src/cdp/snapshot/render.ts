// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/snapshot/render.ts, AGPL-3.0-or-later; modified for Acira.
import type { AXNode } from './ax-types'
import { formatFieldFacts, type FieldFacts } from '../observer/field-facts'
import type { DocumentId, FrameId, RefMap } from './refs'
import { INTERACTIVE_ROLES, ROOT_ROLES, SKIP_ROLES, VALUE_ROLES } from './roles'

const IFRAME_ROLES: ReadonlySet<string> = new Set(['Iframe', 'iframe'])

export interface IframeStitch {
  /** The iframe element, used to resolve its child frameId for stitching. */
  backendNodeId: number
  /** Index of the `- iframe` line within this render's output, for splicing child content. */
  lineIndex: number
  /** Absolute indent depth of the iframe line. */
  depth: number
}

export interface RenderResult {
  text: string
  iframes: IframeStitch[]
  /** BU1: how many controls (things that would have had a ref) were left out because something is painted over them. */
  coveredControls: number
  /**
   * LEFT1 (item 7a, 13 Dec 2026): the text the person cannot see that this render LEFT OUT (the marker line stands for it). It is never printed to the model: the runtime only SCANS it, so a page that hides an
   * instruction for the agent still gets its mark and notice (the model never reads it). Capped; undefined when nothing was withheld.
   */
  withheldText?: string
}

export interface RenderOptions {
  /** Shared across all frames of a page so refs form one global namespace. */
  refs: RefMap
  frameId?: FrameId
  documentId?: DocumentId
  /** backendNodeId → reasons, from the DOM cursor-augmentation pass. */
  cursorHits?: Map<number, string[]>
  /** Extra indent levels to prepend (used when splicing a child frame under its iframe line). */
  baseDepth?: number
  /**
   * Acira addition: backendNodeIds of password / card / one-time-code fields. Their current value is printed as "[hidden]" so
   * a snapshot, a diff or a grep over them can never expose (or act as a search oracle for) a secret the agent did not type.
   */
  hiddenValues?: ReadonlySet<number>
  /**
   * Acira addition: backendNodeIds whose AX nodes (and everything below them) are left out: Acira's own in-page overlay (cdp/overlay-exclude.ts).
   * No ref is ever minted for them.
   */
  excludeBackendIds?: ReadonlySet<number>
  /**
   * R101 W-GAPS-A (founder ruling on ads): backendNodeIds of advertisement containers and ad iframes (policy/ads.ts). Each prints ONE marker line and nothing below it: no ref is minted
   * for anything inside, so the model cannot pick an ad's "Download" or "Close" button, and it knows an ad sits there.
   */
  adBackendIds?: ReadonlySet<number>
  /**
   * R101 P3 (V44): backendNodeIds of elements whose text (or which themselves) the person cannot see (opacity 0, 1 px font, clipped, far off the page, same colour as the background; found by
   * observer/invisible-nodes.ts). Text is not printed: one marker line stands for it. A control keeps its line and its ref (a file input behind a styled button is real) with a marker.
   */
  invisibleBackendIds?: ReadonlySet<number>
  /**
   * BU2 (R101): what each form control accepts (type, format hint, pattern, min / max / step, length limits, accept ...), from observer/field-facts.ts. Printed after the ref as one
   * "(...)" group. A secret field carries its kind only.
   */
  fieldFacts?: ReadonlyMap<number, FieldFacts>
  /**
   * BU1 (R101): backendNodeIds painted over by something else (a custom modal, a cookie wall, a drawer; observer/page-geometry.ts). Such a node prints no line and mints no ref: it is not
   * offered as usable while the cover is there (its children are looked at one by one, each covered or not on its own). The next snapshot lists it again once the cover is gone.
   */
  coveredBackendIds?: ReadonlySet<number>
  /** BU1 (R101): backendNodeId -> "scroll: 1.2 pages above, 3.4 below" of a scrollable container (or of an iframe's own document); printed in parentheses on its line. */
  scrollFacts?: ReadonlyMap<number, string>
}

/** The one line text the person cannot see leaves in the snapshot (the text itself is not shown: it is not page content). */
export const HIDDEN_TEXT_MARKER = 'text hidden from the person (not part of the page: not shown)'
/** Added to the line of a control the person cannot see. */
export const HIDDEN_CONTROL_MARKER = '[not visible to the person]'

/** The one line an advertisement leaves in the snapshot. */
export const AD_MARKER_TEXT = 'advertisement (not part of the page: nothing in it can be used)'

/** Renders a CDP accessibility tree into the canonical agent-facing snapshot. */
export function renderSnapshot(
  nodes: AXNode[],
  opts: RenderOptions,
): RenderResult {
  const byId = new Map<string, AXNode>()
  for (const node of nodes) byId.set(node.nodeId, node)

  const base = opts.baseDepth ?? 0
  const lines: string[] = []
  const iframes: IframeStitch[] = []
  let coveredControls = 0
  const withheld: string[] = []
  let withheldLen = 0

  const visit = (nodeId: string, depth: number): void => {
    const node = byId.get(nodeId)
    if (!node) return
    if (node.backendDOMNodeId !== undefined && opts.excludeBackendIds?.has(node.backendDOMNodeId)) return
    // BU1: painted over by something else: no line, no ref (browser-use serializer.py 666: "ignored by paint order" gets no index; 1169: covered text is not printed)
    if (node.backendDOMNodeId !== undefined && opts.coveredBackendIds?.has(node.backendDOMNodeId)) {
      if (!node.ignored && (INTERACTIVE_ROLES.has(strVal(node.role)) || (opts.cursorHits?.has(node.backendDOMNodeId) ?? false))) coveredControls++
      for (const childId of node.childIds ?? []) visit(childId, depth)
      return
    }
    if (node.backendDOMNodeId !== undefined && opts.adBackendIds?.has(node.backendDOMNodeId)) {
      lines.push(`${'  '.repeat(base + depth)}- ${AD_MARKER_TEXT}`)
      return
    }

    const unseen = !node.ignored && node.backendDOMNodeId !== undefined && !!opts.invisibleBackendIds?.has(node.backendDOMNodeId)
    if (unseen && !INTERACTIVE_ROLES.has(strVal(node.role))) {
      lines.push(`${'  '.repeat(base + depth)}- ${HIDDEN_TEXT_MARKER}`)
      // LEFT1: keep what was left out, for the runtime's scan only (names of the node and everything below it)
      const take = (id: string, d: number): void => {
        const n = byId.get(id)
        if (!n || d > 12 || withheldLen > 6000) return
        const t = (typeof n.name?.value === 'string' ? n.name.value : '').trim()
        if (t && !withheld.includes(t)) { withheld.push(t); withheldLen += t.length + 1 }
        for (const c of n.childIds ?? []) take(c, d + 1)
      }
      take(nodeId, 0)
      // Controls inside it are real controls (their own lines, flattened below the marker); everything else in it is the same hidden text.
      const controls: string[] = []
      const collect = (id: string): void => {
        const below = byId.get(id)
        if (!below) return
        if (!below.ignored && INTERACTIVE_ROLES.has(strVal(below.role))) controls.push(id)
        else for (const childId of below.childIds ?? []) collect(childId)
      }
      for (const childId of node.childIds ?? []) collect(childId)
      for (const id of controls) visit(id, depth + 1)
      return
    }

    const role = node.ignored ? undefined : strVal(node.role)
    const isCursorHit =
      node.backendDOMNodeId !== undefined &&
      (opts.cursorHits?.has(node.backendDOMNodeId) ?? false)
    const name =
      strVal(node.name) || fallbackText(node, role, isCursorHit, byId)

    if (isDropped(role, name, isCursorHit)) {
      for (const childId of node.childIds ?? []) visit(childId, depth)
      return
    }

    if (role && IFRAME_ROLES.has(role)) {
      let line = `${'  '.repeat(base + depth)}- iframe`
      if (name) line += ` ${JSON.stringify(name)}`
      const frameScroll = node.backendDOMNodeId !== undefined ? opts.scrollFacts?.get(node.backendDOMNodeId) : undefined
      if (frameScroll) line += ` (${frameScroll})`
      lines.push(line)
      if (node.backendDOMNodeId !== undefined) {
        iframes.push({
          backendNodeId: node.backendDOMNodeId,
          lineIndex: lines.length - 1,
          depth: base + depth,
        })
      }
      return
    }

    lines.push(formatLine(node, role as string, name, base + depth, opts) + (unseen ? ` ${HIDDEN_CONTROL_MARKER}` : ''))
    for (const childId of node.childIds ?? []) visit(childId, depth + 1)
  }

  for (const rootId of entryNodeIds(nodes)) visit(rootId, 0)

  return { text: lines.join('\n'), iframes, coveredControls, ...(withheld.length > 0 ? { withheldText: withheld.join('\n').slice(0, 6000) } : {}) }
}

const LIVE_REGION_ROLES = new Set(['status', 'alert', 'log', 'alertdialog', 'marquee', 'timer'])
const MAX_FALLBACK_TEXT_CHARS = 200
/**
 * Roles whose words live in child text nodes the renderer drops, so they printed as a bare "- paragraph" and a model (small ones
 * especially) read "no price on this page" for <p>Price: 12.50</p>. They get a short text snippet instead.
 */
const TEXT_ROLES: ReadonlySet<string> = new Set(['paragraph', 'blockquote', 'caption', 'figcaption', 'term', 'definition', 'DescriptionListTerm', 'DescriptionListDetail'])
/** Containers that get a snippet only when everything inside them is plain text (otherwise their children print themselves). */
const TEXT_IF_PLAIN_ROLES: ReadonlySet<string> = new Set(['listitem', 'cell', 'gridcell'])
const PLAIN_INSIDE_ROLES: ReadonlySet<string> = new Set([
  'StaticText', 'text', 'InlineTextBox', 'LineBreak', 'none', 'presentation', 'generic', 'strong', 'emphasis', 'mark', 'time', 'code', 'Abbr', 'superscript', 'subscript',
])
export const MAX_OUTLINE_TEXT_CHARS = 80

/**
 * Acira addition, cases where the renderer would otherwise print an unnamed (useless) line because the
 * text lives in child text nodes it drops:
 *  - live regions ("Added to cart", "Invalid email", toasts): without their text an action's diff never shows the
 *    page's feedback;
 *  - cursor:pointer / onclick generics ("Pointer div"): the agent could not tell what the clickable thing is;
 *  - paragraphs, quotes, captions, definitions and (text-only) list items / table cells: the first ~80 characters of their text.
 */
function fallbackText(
  node: AXNode,
  role: string | undefined,
  isCursorHit: boolean,
  byId: Map<string, AXNode>,
): string {
  if (!role) return ''
  const live = LIVE_REGION_ROLES.has(role)
  const clickableGeneric = isCursorHit && (role === 'generic' || role === 'group')
  const textRole = TEXT_ROLES.has(role)
  const plainRole = TEXT_IF_PLAIN_ROLES.has(role)
  if (!live && !clickableGeneric && !textRole && !plainRole) return ''
  const parts: string[] = []
  let plain = true
  const walk = (id: string): void => {
    const child = byId.get(id)
    if (!child) return
    const childRole = strVal(child.role)
    const childName = strVal(child.name)
    if (child.ignored) {
      // Hidden from the accessibility tree (aria-hidden, display:none text): contributes nothing, its children are still looked at.
    } else if ((childRole === 'StaticText' || childRole === 'text') && childName) {
      parts.push(childName)
    } else if (!PLAIN_INSIDE_ROLES.has(childRole)) {
      plain = false
    }
    for (const grandchild of child.childIds ?? []) walk(grandchild)
  }
  for (const childId of node.childIds ?? []) walk(childId)
  if (plainRole && !plain) return ''
  const text = parts.join(' ').replace(/\s+/g, ' ').trim()
  if (live || clickableGeneric) {
    return text.length > MAX_FALLBACK_TEXT_CHARS ? `${text.slice(0, MAX_FALLBACK_TEXT_CHARS)}...` : text
  }
  // Page text sits between quotes on an outline line that also carries "[ref=eN]" markers: brackets are neutralised so a page
  // cannot print a fake marker.
  const snippet = text.replace(/\[/g, '(').replace(/\]/g, ')')
  return snippet.length > MAX_OUTLINE_TEXT_CHARS ? `${snippet.slice(0, MAX_OUTLINE_TEXT_CHARS)}...` : snippet
}

/** Where to begin the walk: document roots if present, else the first node. */
function entryNodeIds(nodes: AXNode[]): string[] {
  const roots = nodes
    .filter((n) => ROOT_ROLES.has(strVal(n.role)))
    .map((n) => n.nodeId)
  if (roots.length > 0) return roots
  return nodes[0] ? [nodes[0].nodeId] : []
}

function isDropped(
  role: string | undefined,
  name: string,
  isCursorHit: boolean,
): boolean {
  if (!role) return true
  if (SKIP_ROLES.has(role) || ROOT_ROLES.has(role)) return true
  // Unnamed generic containers carry no meaning unless they're cursor-interactive.
  if ((role === 'generic' || role === 'group') && !name && !isCursorHit) {
    return true
  }
  return false
}

function formatLine(
  node: AXNode,
  role: string,
  name: string,
  depth: number,
  opts: RenderOptions,
): string {
  let line = `${'  '.repeat(depth)}- ${role}`
  if (name) line += ` ${JSON.stringify(name)}`

  for (const state of formatStates(node)) line += ` [${state}]`

  const backendNodeId = node.backendDOMNodeId
  const cursorReasons =
    backendNodeId !== undefined
      ? opts.cursorHits?.get(backendNodeId)
      : undefined
  const actionable =
    backendNodeId !== undefined &&
    (INTERACTIVE_ROLES.has(role) || cursorReasons !== undefined)

  if (actionable) {
    const ref = opts.refs.mint({
      backendNodeId: backendNodeId as number,
      role,
      name,
      documentId: opts.documentId,
      frameId: opts.frameId,
    })
    line += ` [ref=${ref}]`
  }
  // EXEC5a 4: what a plain generic element is for: a scrollable container is scrolled (act scroll with its ref), the label of a hidden checkbox / radio toggles it when clicked
  if (cursorReasons !== undefined) line += cursorReasons.includes('toggle label') ? ' [click toggles a hidden checkbox]' : cursorReasons.length === 1 && cursorReasons[0] === 'scrollable' ? ' [scrollable]' : ' [cursor=pointer]'

  if (backendNodeId !== undefined) line += formatFieldFacts(opts.fieldFacts?.get(backendNodeId), name)
  // BU1: how far a scrollable container is scrolled and how much is left (browser-use dom/views.py get_scroll_info_text)
  const scrollFact = backendNodeId !== undefined ? opts.scrollFacts?.get(backendNodeId) : undefined
  if (scrollFact) line += ` (${scrollFact})`

  if (VALUE_ROLES.has(role)) {
    const value = strVal(node.value)
    if (value) {
      const hidden = backendNodeId !== undefined && opts.hiddenValues?.has(backendNodeId)
      line += `: ${JSON.stringify(hidden ? '[hidden]' : value)}`
    }
  }

  return line
}

function formatStates(node: AXNode): string[] {
  const states: string[] = []
  for (const prop of node.properties ?? []) {
    const v = prop.value.value
    switch (prop.name) {
      case 'checked':
        // Chromium reports checked / pressed as a TRISTATE: the string 'true' / 'false' / 'mixed' (not a boolean). Read as a boolean only, a ticked box or a chosen radio never showed [checked]:
        // the agent could not see a box the page had ticked for the person (and a pre-selected tip or insurance was invisible to the page-choice check)
        if (v === true || v === 'true') states.push('checked')
        else if (v === 'mixed') states.push('indeterminate')
        break
      case 'pressed':
        if (v === true || v === 'true') states.push('pressed')
        else if (v === 'mixed') states.push('mixed')
        break
      case 'disabled':
        if (v === true) states.push('disabled')
        break
      case 'expanded':
        if (v === true) states.push('expanded')
        else if (v === false) states.push('collapsed')
        break
      case 'required':
        if (v === true) states.push('required')
        break
      case 'selected':
        if (v === true) states.push('selected')
        break
      case 'level':
        states.push(`level=${v}`)
        break
      default:
        break
    }
  }
  return states
}

function strVal(value: AXNode['role']): string {
  return typeof value?.value === 'string' ? value.value : ''
}
