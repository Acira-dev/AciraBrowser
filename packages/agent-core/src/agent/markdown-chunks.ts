// SPDX-License-Identifier: AGPL-3.0-only
// BU6: structure-aware chunking of page text for the engine's extraction call.
//
// PORTED line by line from browser-use 0.13.14 (https://github.com/browser-use/browser-use, MIT, Copyright 2024 Gregor Zunic):
//   browser_use/dom/markdown_extractor.py  lines 146-191  (`_preprocess_markdown_content`: JSON / SPA-state blob removal, blank-line squeeze)
//   browser_use/dom/markdown_extractor.py  lines 194-548  (`_BlockType`, `_AtomicBlock`, `_parse_atomic_blocks`, `_get_table_header`, `chunk_markdown_by_structure`)
// The original algorithm is unchanged: atomic blocks (header, code fence, table header + separator, ONE table row per block, list item with its continuation lines, paragraph),
// greedy assembly up to a soft character limit (a single bigger block is allowed), header-preferred splitting (split right before the last header when that leaves at least half a
// chunk), an overlap prefix of the last `overlapLines` lines of the previous chunk, and the table header + separator carried into EVERY continuation chunk of a table.
// Acira additions (marked ACIRA): `maxChunkBlocks` (an optional cap on blocks per chunk, so one answer never has to hold more rows than the extraction answer allows); a table header is carried only into a chunk that starts
// inside that table (the original also put the previous table's header in front of a chunk that starts at a NEW table), and text between two tables ends the carry; everything else is the original.
// License text: THIRD_PARTY_NOTICES.md (browser-use, MIT).

export interface MarkdownChunk {
  content: string
  chunkIndex: number
  totalChunks: number
  charOffsetStart: number
  charOffsetEnd: number
  overlapPrefix: string
  hasMore: boolean
}

// ---------------------------------------------------------------------------
// _preprocess_markdown_content (markdown_extractor.py 146-191)
// ---------------------------------------------------------------------------

/** Light preprocessing of page markdown: embedded JSON / SPA state blobs go, runs of blank lines are squeezed, whitespace-only lines go. Returns the text and how many characters were removed. */
export function preprocessMarkdown(content: string, maxNewlines = 3, keepBlankLines = false): { content: string; charsFiltered: number } {
  const originalLength = content.length
  // JSON blobs (common in SPAs): in inline code, with a $type field, or nested objects of 100+ characters
  let out = content.replace(/`\{["\w].*?\}`/gs, '')
  out = out.replace(/\{"\$type":[^}]{100,}\}/g, '')
  out = out.replace(/\{"[^"]{5,}":\{[^}]{100,}\}/g, '')
  out = out.replace(/\n{4,}/g, '\n'.repeat(maxNewlines))
  const kept: string[] = []
  for (const line of out.split('\n')) {
    const stripped = line.trim()
    if (!stripped) {
      // lines that are only whitespace go (ACIRA: with keepBlankLines one empty line stays between two blocks, so a paragraph ends where the page's own structure ends)
      if (keepBlankLines && kept.length > 0 && kept[kept.length - 1] !== '') kept.push('')
      continue
    }
    // a long line that really parses as JSON is an SPA state blob; a prefix check alone is not enough (markdown links and images also start with '[')
    if (stripped.length > 100 && (stripped[0] === '{' || stripped[0] === '[')) {
      try {
        JSON.parse(stripped)
        continue
      } catch {
        /* not JSON: keep */
      }
    }
    kept.push(line)
  }
  out = kept.join('\n').trim()
  return { content: out, charsFiltered: originalLength - out.length }
}

// ---------------------------------------------------------------------------
// Phase 1: atomic blocks (markdown_extractor.py 199-391)
// ---------------------------------------------------------------------------

type BlockType = 'header' | 'code_fence' | 'table' | 'list_item' | 'paragraph' | 'blank' | 'line'

interface AtomicBlock {
  type: BlockType
  lines: string[]
  charStart: number
  charEnd: number
  /** ACIRA: the header line of delimited records (a CSV export), carried into the later parts like a table header */
  carry?: string
}

const TABLE_ROW_RE = /^\s*\|.*\|\s*$/
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)]) /
const LIST_CONTINUATION_RE = /^(\s{2,}|\t)/

function parseAtomicBlocks(content: string, longPara?: { chars: number; blocks: number | undefined }): AtomicBlock[] {
  const lines = content.split('\n')
  const blocks: AtomicBlock[] = []
  let i = 0
  let offset = 0
  while (i < lines.length) {
    const line = lines[i] as string
    const lineLen = line.length + 1 // +1 for the newline we split on

    // BLANK
    if (!line.trim()) {
      blocks.push({ type: 'blank', lines: [line], charStart: offset, charEnd: offset + lineLen })
      offset += lineLen
      i++
      continue
    }

    // CODE FENCE: consumed to the closing fence or the end
    if (line.trim().startsWith('```')) {
      const fence = [line]
      let fenceEnd = offset + lineLen
      i++
      while (i < lines.length) {
        const fl = lines[i] as string
        fence.push(fl)
        fenceEnd += fl.length + 1
        i++
        if (fl.trim().startsWith('```') && fence.length > 1) break
      }
      blocks.push({ type: 'code_fence', lines: fence, charStart: offset, charEnd: fenceEnd })
      offset = fenceEnd
      continue
    }

    // HEADER
    if (line.trimStart().startsWith('#')) {
      blocks.push({ type: 'header', lines: [line], charStart: offset, charEnd: offset + lineLen })
      offset += lineLen
      i++
      continue
    }

    // TABLE: the header line and its separator row stay together; every data row is its own block (splittable between rows, never inside one)
    if (TABLE_ROW_RE.test(line)) {
      const head = [line]
      let headEnd = offset + lineLen
      i++
      if (i < lines.length && TABLE_ROW_RE.test(lines[i] as string) && (lines[i] as string).includes('---')) {
        const sep = lines[i] as string
        head.push(sep)
        headEnd += sep.length + 1
        i++
      }
      blocks.push({ type: 'table', lines: head, charStart: offset, charEnd: headEnd })
      offset = headEnd
      while (i < lines.length && TABLE_ROW_RE.test(lines[i] as string)) {
        const row = lines[i] as string
        blocks.push({ type: 'table', lines: [row], charStart: offset, charEnd: offset + row.length + 1 })
        offset += row.length + 1
        i++
      }
      continue
    }

    // LIST ITEM with its indented continuations
    if (LIST_ITEM_RE.test(line)) {
      const list = [line]
      let listEnd = offset + lineLen
      i++
      while (i < lines.length) {
        const next = lines[i] as string
        if (LIST_ITEM_RE.test(next) || (next.trim() && LIST_CONTINUATION_RE.test(next))) {
          list.push(next)
          listEnd += next.length + 1
          i++
          continue
        }
        break
      }
      blocks.push({ type: 'list_item', lines: list, charStart: offset, charEnd: listEnd })
      offset = listEnd
      continue
    }

    // PARAGRAPH: everything else, up to the next blank line or the start of another block type
    const para = [line]
    let paraEnd = offset + lineLen
    i++
    while (i < lines.length && (lines[i] as string).trim()) {
      const nl = lines[i] as string
      if (nl.trimStart().startsWith('#') || nl.trim().startsWith('```') || TABLE_ROW_RE.test(nl) || LIST_ITEM_RE.test(nl)) break
      para.push(nl)
      paraEnd += nl.length + 1
      i++
    }
    if (longPara && (paraEnd - offset > longPara.chars || (longPara.blocks !== undefined && para.length > longPara.blocks))) {
      // ACIRA: a paragraph bigger than a whole part (the page text came as lines: a CSV export, records one per line) is split between its lines; the original keeps such a block whole
      let at = offset
      const delimited = para.length >= 3 && delimiterCount(para[0] as string) >= 1 && delimiterCount(para[0] as string) === delimiterCount(para[1] as string) && delimiterCount(para[1] as string) === delimiterCount(para[2] as string)
      para.forEach((pl, k) => {
        blocks.push({ type: 'line', lines: [pl], charStart: at, charEnd: at + pl.length + 1, ...(k === 0 && delimited ? { carry: pl } : {}) })
        at += pl.length + 1
      })
    } else blocks.push({ type: 'paragraph', lines: para, charStart: offset, charEnd: paraEnd })
    offset = paraEnd
  }
  // the parser counts +1 per line for the newline it split on, so content ending in a newline overshoots: the last offset is the real length (it feeds the continuation offset)
  const last = blocks[blocks.length - 1]
  if (last && content && last.charEnd > content.length) last.charEnd = content.length
  return blocks
}

const delimiterCount = (l: string): number => (l.match(/[,;	|]/g) ?? []).length
const blockText = (b: AtomicBlock): string => b.lines.join('\n')
const blockSize = (b: AtomicBlock): number => b.charEnd - b.charStart

/** The header row and the separator row of a table block (a block of one line has none). */
function tableHeaderOf(block: AtomicBlock): string | undefined {
  if (block.lines.length < 2) return undefined
  const sep = block.lines[1] as string
  if (sep.includes('---') || sep.includes('- -')) return `${block.lines[0]}\n${block.lines[1]}`
  return undefined
}

export interface ChunkOptions {
  /** target maximum characters per chunk; a single bigger block is allowed (soft limit). Original default 100000. */
  maxChunkChars?: number
  /** how many trailing lines of the previous chunk are carried in front of the next one. Original default 5. */
  overlapLines?: number
  /** return the chunks starting from the one that contains this offset */
  startFromChar?: number
  /** ACIRA: at most this many non-blank blocks (table rows, list items, paragraphs, headers) in one chunk. Not in the original. */
  maxChunkBlocks?: number
  /** ACIRA: split a paragraph that is bigger than one part between its lines (default true; false = the original, which keeps it whole) */
  splitLongParagraphs?: boolean
}

/**
 * Splits markdown into structure-aware chunks (markdown_extractor.py 410-548).
 * Phase 1 atomic blocks; Phase 2 greedy assembly with header-preferred splitting; Phase 3 overlap prefixes, with the table header + separator in the prefix of every chunk that continues a table.
 * Empty content gives one empty chunk; a start offset past the end gives none.
 */
export function chunkMarkdownByStructure(content: string, opts: ChunkOptions = {}): MarkdownChunk[] {
  const maxChunkChars = opts.maxChunkChars ?? 100_000
  const overlapLines = opts.overlapLines ?? 5
  const startFromChar = opts.startFromChar ?? 0
  const maxBlocks = opts.maxChunkBlocks && opts.maxChunkBlocks > 0 ? opts.maxChunkBlocks : undefined
  if (!content) return [{ content: '', chunkIndex: 0, totalChunks: 1, charOffsetStart: 0, charOffsetEnd: 0, overlapPrefix: '', hasMore: false }]
  if (startFromChar >= content.length) return []

  const blocks = parseAtomicBlocks(content, opts.splitLongParagraphs === false ? undefined : { chars: maxChunkChars, blocks: maxBlocks })
  if (blocks.length === 0) return []

  // Phase 2: greedy chunk assembly with header-preferred splitting
  const rawChunks: AtomicBlock[][] = []
  let current: AtomicBlock[] = []
  let currentSize = 0
  let currentBlocks = 0
  for (const block of blocks) {
    const size = blockSize(block)
    const full = currentSize + size > maxChunkChars || (maxBlocks !== undefined && currentBlocks >= maxBlocks && block.type !== 'blank')
    if (full && current.length > 0) {
      // prefer a split right before the last header of the chunk when that does not leave a tiny (under half a chunk) first part
      let bestSplit = current.length
      for (let j = current.length - 1; j > 0; j--) {
        if ((current[j] as AtomicBlock).type === 'header') {
          const prefix = current.slice(0, j).reduce((s, b) => s + blockSize(b), 0)
          if (prefix >= maxChunkChars * 0.5) {
            bestSplit = j
            break
          }
        }
      }
      rawChunks.push(current.slice(0, bestSplit))
      current = current.slice(bestSplit)
      currentSize = current.reduce((s, b) => s + blockSize(b), 0)
      currentBlocks = current.filter((b) => b.type !== 'blank').length
    }
    current.push(block)
    currentSize += size
    if (block.type !== 'blank') currentBlocks++
  }
  if (current.length > 0) rawChunks.push(current)

  const total = rawChunks.length
  // Phase 3: chunk objects with overlap prefixes; the header of the last table seen is kept for every later chunk (a table of 3+ chunks keeps it in all of them)
  const chunks: MarkdownChunk[] = []
  let lastTableHeader: string | undefined
  rawChunks.forEach((chunkBlocks, idx) => {
    const text = chunkBlocks.map(blockText).join('\n')
    const first = chunkBlocks[0] as AtomicBlock
    const last = chunkBlocks[chunkBlocks.length - 1] as AtomicBlock
    let overlap = ''
    if (idx > 0) {
      const prevLines = (rawChunks[idx - 1] as AtomicBlock[]).map(blockText).join('\n').split('\n')
      // ACIRA: only a chunk that starts INSIDE a table (its first block is a data row, not the table's own header block) continues the previous table
      if (((first.type === 'table' && tableHeaderOf(first) === undefined) || (first.type === 'line' && first.carry === undefined)) && lastTableHeader) {
        // always put the table header in front of a continuation, without repeating a header line that is already among the trailing lines
        const trailing = overlapLines > 0 ? prevLines.slice(-overlapLines) : []
        const combined = lastTableHeader.split('\n')
        for (const tl of trailing) if (!combined.includes(tl)) combined.push(tl)
        overlap = combined.join('\n')
      } else if (overlapLines > 0) {
        overlap = prevLines.slice(-overlapLines).join('\n')
      }
    }
    for (const b of chunkBlocks) {
      if (b.type === 'table') {
        const hdr = tableHeaderOf(b)
        if (hdr !== undefined) lastTableHeader = hdr
      } else if (b.type === 'line') {
        if (b.carry !== undefined) lastTableHeader = b.carry
      } else if (b.type !== 'blank') lastTableHeader = undefined // ACIRA: text between two tables ends the first one: its header is not carried into the next table's rows
    }
    chunks.push({ content: text, chunkIndex: idx, totalChunks: total, charOffsetStart: first.charStart, charOffsetEnd: last.charEnd, overlapPrefix: overlap, hasMore: idx < total - 1 })
  })

  if (startFromChar > 0) {
    for (let i = 0; i < chunks.length; i++) if ((chunks[i] as MarkdownChunk).charOffsetEnd > startFromChar) return chunks.slice(i)
    return []
  }
  return chunks
}
