// SPDX-License-Identifier: AGPL-3.0-only
// Compact presentation of a rendered snapshot (the text produced by render.ts). BrowserOS prints every node; on a page like a
// Wikipedia article that is ~30k tokens, mostly long runs of links/list items/table rows and wrapper lines with no
// content. This pure text-to-text pass shrinks it WITHOUT changing refs: the RefMap still holds every ref minted for the
// full tree, and `grep over ax` searches the full tree, so anything collapsed here stays addressable.
//
//  1. Runs of more than RUN_LIMIT same-role siblings of a repeating kind (listitem, row, link, option, ...) keep the
//     first RUN_KEEP and collapse the rest into one marker line with a handle (c1, c2, ...). The collapsed lines are
//     kept so `snapshot expand=cN` can show them later.
//  2. Wrapper lines that carry nothing (unnamed generic/group/paragraph/LabelText/listitem/list/..., no ref, no cursor
//     hint) are dropped and their children hoisted one level; decorative nodes (ListMarker, unnamed images,
//     separators) are dropped.

export interface CompactResult {
  /** Compacted lines, in order. */
  lines: string[]
  /** Handle -> the collapsed nodes' lines (wrappers hoisted, not run-collapsed), for `expand`. */
  collapsed: Map<string, string[]>
  stats: { inputLines: number; outputLines: number; collapsedRuns: number; droppedWrappers: number }
}

export interface CompactOptions {
  /** A run longer than this is collapsed. Default 10. */
  runLimit?: number
  /** How many of a collapsed run's first nodes stay visible. Default 5. */
  runKeep?: number
}

interface Node {
  line: string
  role: string
  depth: number
  children: Node[]
}

/** Roles that repeat in long runs and can be summarised as a count. */
const COLLAPSIBLE_ROLES: ReadonlySet<string> = new Set([
  'listitem',
  'row',
  'option',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
  'cell',
  'gridcell',
  'article',
  'DescriptionListTerm',
  'DescriptionListDetail',
])

/** Dropped when they have no name, no ref and no cursor hint; their children move up a level. */
const WRAPPER_ROLES: ReadonlySet<string> = new Set([
  'generic',
  'group',
  'paragraph',
  'LabelText',
  'Legend',
  'list',
  'listitem',
  'table',
  'rowgroup',
  'row',
  'cell',
  'gridcell',
  'section',
  'blockquote',
  'figure',
  'Section',
  'DescriptionList',
  'term',
  'definition',
  'superscript',
  'subscript',
])

/** Always dropped (no information for an agent). */
const DECORATIVE_ROLES: ReadonlySet<string> = new Set(['ListMarker', 'separator', 'Abbr'])

const INDENT = 2

function parse(text: string): Node[] {
  const roots: Node[] = []
  const stack: Node[] = []
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    const lead = raw.length - raw.trimStart().length
    const depth = Math.floor(lead / INDENT)
    const body = raw.trimStart()
    const role = /^- ([^\s"[:]+)/.exec(body)?.[1] ?? ''
    const node: Node = { line: body, role, depth, children: [] }
    while (stack.length > 0 && (stack[stack.length - 1] as Node).depth >= depth) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) parent.children.push(node)
    else roots.push(node)
    stack.push(node)
  }
  return roots
}

const hasRef = (line: string): boolean => line.includes('[ref=')
const hasName = (line: string): boolean => /^- [^\s"[:]+ "/.test(line)
const hasCursor = (line: string): boolean => line.includes('[cursor=pointer]') || line.includes('[scrollable]') || line.includes('[click toggles a hidden checkbox]')

function isWrapper(node: Node): boolean {
  return (
    WRAPPER_ROLES.has(node.role) &&
    !hasRef(node.line) &&
    !hasName(node.line) &&
    !hasCursor(node.line)
  )
}

/** Footnote/citation markers such as [12] or [a]: hundreds per article, never what a task is about (grep still finds them). */
const CITATION_LINK = /^- link "\[[^\]]{1,16}\]"/

function isDecorative(node: Node): boolean {
  if (DECORATIVE_ROLES.has(node.role)) return true
  if (node.role === 'link' && CITATION_LINK.test(node.line)) return true
  // Unnamed images carry no information.
  return (node.role === 'image' || node.role === 'img') && !hasName(node.line) && !hasRef(node.line)
}

function countNodes(node: Node): number {
  let n = 1
  for (const child of node.children) n += countNodes(child)
  return n
}

/** Flattens `nodes` to lines at `depth`, hoisting wrappers and dropping decoration. No run collapsing. */
function flatten(nodes: Node[], depth: number, out: string[], stats?: { dropped: number }): void {
  for (const node of nodes) {
    if (isDecorative(node)) {
      if (stats) stats.dropped++
      continue
    }
    if (isWrapper(node)) {
      if (stats) stats.dropped++
      flatten(node.children, depth, out, stats)
      continue
    }
    out.push(`${' '.repeat(depth * INDENT)}${node.line}`)
    flatten(node.children, depth + 1, out, stats)
  }
}

/**
 * `ord` = "3 of 20": the item's position in a long run that was collapsed. Campaign RS-2 (books.toscrape.com, qwen3:8b): asked for the FIRST book,
 * the model opened the collapsed rest of the list and named its first item, the 6th book. Every item of a collapsed run (the visible first ones and,
 * when opened, the hidden ones) now carries its position, so "first / second / last" is read from the true order by any model. Table rows and
 * cells are left alone (a table row is not one entity: Hacker News uses 3 rows per story).
 */
type Item = { kind: 'node'; node: Node; ord?: string } | { kind: 'marker'; text: string }

// Entities only: runs of links in prose (a Wikipedia page has hundreds) would only add tokens; a 16k-context local model then lost the thread (RS-4).
const ORDINAL_ROLES: ReadonlySet<string> = new Set(['listitem', 'article', 'option', 'treeitem'])
const withOrd = (line: string, ord: string | undefined): string => (ord ? `${line} (item ${ord})` : line)

export function compactSnapshotText(text: string, opts: CompactOptions = {}): CompactResult {
  const runLimit = opts.runLimit ?? 10
  const runKeep = opts.runKeep ?? 5
  const roots = parse(text)
  const collapsed = new Map<string, string[]>()
  const stats = { dropped: 0 }
  let nextHandle = 1
  let runs = 0
  const out: string[] = []

  /**
   * Collapses runs of more than runLimit consecutive same-role nodes of a repeating kind into the first runKeep plus
   * one marker. `markerDepth` is only used to indent the marker line when it is finally printed.
   */
  const collapseRuns = (items: Item[]): Item[] => {
    const result: Item[] = []
    let i = 0
    while (i < items.length) {
      const item = items[i] as Item
      if (item.kind === 'marker' || !COLLAPSIBLE_ROLES.has(item.node.role)) {
        result.push(item)
        i++
        continue
      }
      let j = i + 1
      while (j < items.length) {
        const next = items[j] as Item
        if (next.kind !== 'node' || next.node.role !== item.node.role) break
        j++
      }
      if (j - i <= runLimit) {
        result.push(...items.slice(i, j))
        i = j
        continue
      }
      const total = j - i
      const ordinal = ORDINAL_ROLES.has(item.node.role)
      for (const [k, kept] of (items.slice(i, i + runKeep) as Array<{ kind: 'node'; node: Node; ord?: string }>).entries()) {
        result.push(ordinal ? { ...kept, ord: `${k + 1} of ${total}` } : kept)
      }
      const hidden = (items.slice(i + runKeep, j) as Array<{ kind: 'node'; node: Node }>).map((it) => it.node)
      const handle = `c${nextHandle++}`
      const lines: string[] = []
      for (const [k, node] of hidden.entries()) {
        const at = lines.length
        flatten([node], 0, lines)
        if (ordinal && lines.length > at) lines[at] = withOrd(lines[at] as string, `${runKeep + k + 1} of ${total}`)
      }
      collapsed.set(handle, lines)
      runs++
      const refs = lines.filter(hasRef).length
      const nodesHidden = hidden.reduce((sum, n) => sum + countNodes(n), 0)
      result.push({
        kind: 'marker',
        text: `- ... ${hidden.length} more ${item.node.role} collapsed (${ordinal ? `items ${runKeep + 1}-${total} of ${total}, ` : ''}${nodesHidden} nodes${refs ? `, ${refs} with refs` : ''}) [expand=${handle}]`,
      })
      i = j
    }
    return result
  }

  /**
   * Siblings as the model should see them: structural runs collapsed first (list items, table rows), then empty
   * wrappers replaced by their children so that, say, the links of consecutive paragraphs form ONE run.
   */
  const hoist = (nodes: Node[]): Item[] => {
    const direct = collapseRuns(nodes.map((node): Item => ({ kind: 'node', node })))
    const result: Item[] = []
    for (const item of direct) {
      if (item.kind === 'marker') {
        result.push(item)
        continue
      }
      if (isDecorative(item.node)) {
        stats.dropped++
        continue
      }
      if (isWrapper(item.node)) {
        stats.dropped++
        const kids = hoist(item.node.children)
        // a numbered list item that is only a wrapper hands its position to its first shown child (the link "Travel" of `- listitem`)
        const first = kids.findIndex((k) => k.kind === 'node')
        if (item.ord && first >= 0) kids[first] = { ...(kids[first] as { kind: 'node'; node: Node }), ord: item.ord }
        result.push(...kids)
        continue
      }
      result.push(item)
    }
    return result
  }

  const emit = (nodes: Node[], depth: number): void => {
    for (const item of collapseRuns(hoist(nodes))) {
      if (item.kind === 'marker') {
        out.push(`${' '.repeat(depth * INDENT)}${item.text}`)
        continue
      }
      out.push(`${' '.repeat(depth * INDENT)}${withOrd(item.node.line, item.ord)}`)
      emit(item.node.children, depth + 1)
    }
  }

  emit(roots, 0)
  return {
    lines: out,
    collapsed,
    stats: {
      inputLines: text ? text.split('\n').length : 0,
      outputLines: out.length,
      collapsedRuns: runs,
      droppedWrappers: stats.dropped,
    },
  }
}
