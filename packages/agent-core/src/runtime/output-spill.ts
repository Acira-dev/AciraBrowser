// SPDX-License-Identifier: AGPL-3.0-only
// Large tool results spill to a per-run file; the model sees a short preview and reads the rest with `read_output` (range or search).
//
// Ported (re-implemented in TypeScript for Acira's own dispatcher, guard and run lifecycle) from:
//   - BrowserOS (AGPL-3.0-or-later) packages/browseros-agent/packages/browser-mcp/src/tools/output-file.ts: a per-agent allow-list of the
//     generated output files (`BrowserOutputFileAccess`), unique names, the path only reachable by the run that wrote it;
//   - Hermes Agent (MIT, Nous Research) tools/tool_result_storage.py: `maybe_persist_tool_result` (an oversized result is replaced by a preview
//     cut at the last newline + a pointer + the size; the reader tool itself is never persisted, so there is no persist -> read -> persist loop).
//
// Rules that are Acira's own:
//   - the file holds exactly the text the model would have been shown in the context: the guard's scrub (masking) has already run on it, the
//     preview is cut from that scrubbed text, and a later read passes the dispatcher again (scrub + untrusted envelope + scan) like any page text;
//   - one directory per run (`<dir>/<run>/o<n>.txt`, mode 0600), reachable only through the run id of the call (another run's id resolves to
//     another directory, an id is a counter, never a path), deleted when the run ends and swept at start (no run is alive then);
//   - bounded: one file at most MAX_FILE_CHARS, one run at most MAX_RUN_CHARS; when a write fails the result stays in the context, clipped.

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { ActionFacts, AciraTool } from '../contracts'
import { outputsSegment } from '../store/folders'
import { err, ok } from '../tools/common'

/** A result of a spillable tool (see SPILL_TOOLS) longer than this (characters) is spilled. The bounded page tools are protected by the list, not by this number. */
export const SPILL_THRESHOLD_CHARS = 16_000
/** What stays in the context. */
export const SPILL_PREVIEW_CHARS = 2_000
const MAX_FILE_CHARS = 4_000_000
const MAX_RUN_CHARS = 24_000_000
/** One read_output answer. */
const MAX_READ_CHARS = 8_000
const DEFAULT_READ_CHARS = 6_000
const GREP_MAX_MATCHES = 40
const GREP_LINE_CHARS = 300

/**
 * Tools whose result can be larger than any page tool and whose text is not paged by the tool itself: connector (MCP) results always, and these.
 * The bounded ones (snapshot, read, grep, diff, tabs, act, search, read_file ...) are never spilled: their refs / paging must stay in the context.
 */
export const SPILL_TOOLS: ReadonlySet<string> = new Set(['extract', 'collect_pages'])

export function isSpillable(tool: string, connector: boolean): boolean {
  return connector || SPILL_TOOLS.has(tool)
}

const ID = /^o\d{1,5}$/

/** The tail window of a preview (hermes-agent `_PREVIEW_TAIL_CHARS`) and the room kept for the elision marker (`_PREVIEW_MARKER_SLACK`). */
const PREVIEW_TAIL_CHARS = 400
const PREVIEW_MARKER_SLACK = 96

/**
 * Head AND tail of a text, with an elision marker between (EXEC5b item 6). Copied from hermes-agent `tools/tool_result_storage.py` `_head_tail_preview` (MIT, Nous Research): the end
 * of a long result (the last rows, the error line, "page 7 of 7") is what a head-only preview hid. The tail is at least 400 characters (a fifth of the room when that is more) and
 * starts at a line break; the head is cut at its last line break in its second half. The whole text stays in the file; the elision is preview-only.
 */
export function previewOf(text: string, max = SPILL_PREVIEW_CHARS): string {
  return previewParts(text, max).text
}

/** The preview and how it is made: the head and tail lengths (tail 0 = a head-only cut or the whole text), for the note that says how to read the rest. */
export function previewParts(text: string, max = SPILL_PREVIEW_CHARS): { text: string; head: number; tail: number } {
  if (text.length <= max) return { text, head: text.length, tail: 0 }
  let tail = text.slice(-Math.min(text.length, Math.max(PREVIEW_TAIL_CHARS, Math.floor(max / 5))))
  const firstBreak = tail.indexOf('\n')
  if (firstBreak >= 0 && firstBreak < tail.length - 1) tail = tail.slice(firstBreak + 1)
  const headBudget = max - tail.length - PREVIEW_MARKER_SLACK
  if (headBudget <= 0 || text.length - tail.length <= headBudget) {
    // no room for a meaningful tail: the old head-only preview
    const nl = text.lastIndexOf('\n', max)
    const cut = text.slice(0, nl > max / 2 ? nl + 1 : max)
    return { text: cut, head: cut.length, tail: 0 }
  }
  let head = text.slice(0, headBudget)
  const lastBreak = head.lastIndexOf('\n')
  if (lastBreak > Math.floor(headBudget / 2)) head = head.slice(0, lastBreak + 1)
  const hidden = text.length - head.length - tail.length
  return { text: `${head}\n[... ${hidden.toLocaleString('en-US')} characters elided ...]\n${tail}`, head: head.length, tail: tail.length }
}

export interface Spilled {
  id: string
  /** Characters in the file (after the per-file cap). */
  total: number
  /** The text could not be kept whole (per-file cap). */
  cut: boolean
}

/** R101 ENGINE8c: what the read that was spilled was: its confidentiality label and the source origin; read back under exactly that (public stays public, private stays private; no record = private). */
export interface SpillMeta {
  label: 'public' | 'private'
  origin: string
  /** every other source site of the spilled text (R101 ENGINE8f: a result from several sources keeps ALL of them) */
  origins?: string[]
}

export class OutputSpill {
  private readonly metas = new Map<string, SpillMeta>()
  private readonly seq = new Map<string, number>()
  private readonly used = new Map<string, number>()

  constructor(private readonly dir: string) {}

  /** Store the (already masked) text of one result. Undefined when it could not be kept: the caller then keeps the text in the context. */
  spill(runId: string, scrubbedText: string, meta?: SpillMeta): Spilled | undefined {
    try {
      const cut = scrubbedText.length > MAX_FILE_CHARS
      const text = cut ? scrubbedText.slice(0, MAX_FILE_CHARS) : scrubbedText
      const used = this.used.get(runId) ?? 0
      if (used + text.length > MAX_RUN_CHARS) return undefined
      const n = (this.seq.get(runId) ?? 0) + 1
      const folder = join(this.dir, outputsSegment(runId))
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeFileSync(join(folder, `o${n}.txt`), text, { encoding: 'utf8', mode: 0o600 })
      this.seq.set(runId, n)
      this.used.set(runId, used + text.length)
      this.metas.set(`${runId}|o${n}`, meta && meta.label === 'public' && meta.origin ? { label: 'public', origin: meta.origin, ...(meta.origins?.length ? { origins: meta.origins.slice(0, 50) } : {}) } : { label: 'private', origin: meta?.origin ?? '', ...(meta?.origins?.length ? { origins: meta.origins.slice(0, 50) } : {}) }) // unknown = private
      return { id: `o${n}`, total: text.length, cut }
    } catch {
      return undefined
    }
  }

  /** The whole text of an output of THIS run, or undefined (unknown id, another run's, deleted). */
  load(runId: string, id: string): string | undefined {
    if (!ID.test(id) || !this.seq.has(runId)) return undefined
    try {
      return readFileSync(join(this.dir, outputsSegment(runId), `${id}.txt`), 'utf8')
    } catch {
      return undefined
    }
  }

  /** What the spilled read was (label + source), or undefined (unknown id, another run's). */
  metaOf(runId: string, id: string): SpillMeta | undefined {
    return ID.test(id) ? this.metas.get(`${runId}|${id}`) : undefined
  }

  /** The run is over: its outputs go with it. */
  dropRun(runId: string): void {
    for (const k of [...this.metas.keys()]) if (k.startsWith(`${runId}|`)) this.metas.delete(k)
    this.seq.delete(runId)
    this.used.delete(runId)
    try {
      rmSync(join(this.dir, outputsSegment(runId)), { recursive: true, force: true })
    } catch {
      /* in use or gone */
    }
  }

  /** At start no run is alive: whatever a crash left behind is removed. */
  sweepAll(): number {
    let n = 0
    try {
      for (const name of readdirSync(this.dir)) {
        rmSync(join(this.dir, name), { recursive: true, force: true })
        n++
      }
    } catch {
      /* no directory yet */
    }
    return n
  }
}

/** The note after a preview: how much was left out and how to read more. Model-facing (English, like every tool text). */
export function spillNote(s: Spilled, shown: number, tail = 0): string {
  const left = s.total - shown + (tail > 0 ? 0 : 0)
  const what = tail > 0 ? `The first ${shown.toLocaleString('en-US')} and the last ${tail.toLocaleString('en-US')} characters are shown; the middle ${(s.total - shown - tail).toLocaleString('en-US')} were left out` : `The first ${shown.toLocaleString('en-US')} are shown; ${left.toLocaleString('en-US')} were left out`
  return `\n[Output too long for the conversation: ${s.total.toLocaleString('en-US')} characters${s.cut ? ' (the rest was cut off at the storage limit)' : ''}. ${what}. Read more with read_output {"id":"${s.id}","from":${shown}} (up to ${MAX_READ_CHARS.toLocaleString('en-US')} characters a call), or search it with read_output {"id":"${s.id}","grep":"word"}.]`
}

const schema = z
  .object({
    id: z.string().regex(ID).describe('The id from an "Output too long" note, for example o1.'),
    from: z.number().int().min(0).optional().describe('Character offset to start reading at (default 0).'),
    length: z.number().int().min(1).max(MAX_READ_CHARS).optional().describe(`How many characters (default ${DEFAULT_READ_CHARS}, max ${MAX_READ_CHARS}).`),
    grep: z.string().min(1).max(120).optional().describe('Instead of a range: list the lines that contain this text (not case sensitive), with their character offsets.'),
    context: z.number().int().min(0).max(3).optional().describe('With grep: lines of context before and after each match (default 0).'),
  })
  .strict()

const GONE = 'That output is not available: it belongs to an earlier task, or the id is wrong. Run the step again if you still need it.'

export function createReadOutputTool(spill: OutputSpill): AciraTool<z.infer<typeof schema>> {
  return {
    name: 'read_output',
    description:
      'Look inside a long tool result that was left out of the conversation (the note said "Output too long"). Pass its id and either a character offset ("from", "length") to read a part, or "grep" to list the lines that contain a word. Nothing on any page changes. Use grep first when you look for something specific.',
    inputSchema: schema,
    effect: 'read',
    async facts(ctx, args): Promise<ActionFacts> {
      // The stored text came from a page or a connector: it is untrusted again when it is read back (scan, envelope, masking in the dispatcher), and it is read back under the label and the
      // source of the read that was spilled (R101 ENGINE8c). An id with no record (gone, another run's) gets none: it stays 'acira:output' = private.
      const meta = spill.metaOf(ctx.runId ?? '', args.id)
      return { tool: 'read_output', kind: 'meta', effect: 'read', origin: 'acira:output', untrusted: true, ...(meta && meta.origin ? { spillRef: { label: meta.label, origin: meta.origin, ...(meta.origins?.length ? { origins: meta.origins } : {}) } } : {}) }
    },
    async run(ctx, args) {
      const runId = ctx.runId ?? ''
      const text = spill.load(runId, args.id)
      if (text === undefined) return err('invalid_args', GONE)
      if (args.grep !== undefined) {
        const needle = args.grep.toLowerCase()
        const lines = text.split('\n')
        const ctxN = args.context ?? 0
        const out: string[] = []
        const shownLines = new Set<number>()
        let offset = 0
        let hits = 0
        let more = false
        for (let i = 0; i < lines.length; i++) {
          const lineStart = offset
          offset += lines[i].length + 1
          if (!lines[i].toLowerCase().includes(needle)) continue
          if (hits >= GREP_MAX_MATCHES) {
            more = true
            break
          }
          hits++
          for (let j = Math.max(0, i - ctxN); j <= Math.min(lines.length - 1, i + ctxN); j++) {
            if (shownLines.has(j)) continue
            shownLines.add(j)
            const clipped = lines[j].length > GREP_LINE_CHARS ? `${lines[j].slice(0, GREP_LINE_CHARS - 1)}…` : lines[j]
            out.push(`${j === i ? `@${lineStart}` : '  '} ${clipped}`)
          }
        }
        if (hits === 0) return ok({ text: `Output ${args.id} (${text.length.toLocaleString('en-US')} characters): no line contains "${args.grep}".`, matches: 0 }, 'done')
        return ok(
          { text: `Output ${args.id}: ${hits}${more ? '+' : ''} matching lines (@ = character offset of the line; read around it with from).\n${out.join('\n')}${more ? `\n(more lines match; use a more specific word)` : ''}`, matches: hits },
          'done',
        )
      }
      const from = args.from ?? 0
      if (from >= text.length) return err('invalid_args', `read_output: from ${from} is past the end (${text.length} characters).`)
      let end = Math.min(text.length, from + (args.length ?? DEFAULT_READ_CHARS))
      if (end < text.length) {
        const nl = text.lastIndexOf('\n', end)
        if (nl > from + Math.floor((end - from) * 0.6)) end = nl + 1
      }
      const more = end < text.length
      return ok(
        { text: `Output ${args.id}: characters ${from}-${end} of ${text.length}.${more ? ` Continue with from: ${end}.` : ' End of output.'}\n\n${text.slice(from, end)}`, from, ...(more ? { next: end } : {}), total: text.length },
        'done',
      )
    },
  }
}
