// SPDX-License-Identifier: AGPL-3.0-only
// AC-10b: a helper's result is STRUCTURED and token-budgeted, not char-clipped. The helper ends with its answer in plain words and, when it collected
// values or a table, ONE final fenced json block {"fields":{...},"tables":[{"name","columns","rows"}]}. The runtime parses and validates that block
// (a block that does not validate is left in the answer as written), keeps the FULL result on the run, and hands the lead what fits a token budget:
// the answer, then the data, with whole table rows (never half a row). When something was left out, the lead is told exactly what and how to read it
// (the `read_worker_result` tool). Everything the lead sees is page-derived, so Workers wraps it in the usual UNTRUSTED envelope.

import { z } from 'zod'

const cell = z.union([z.string().max(500), z.number(), z.boolean(), z.null()])
export type Cell = string | number | boolean | null

const dataSchema = z.object({
  fields: z.record(z.string().max(80), cell).optional(),
  tables: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        columns: z.array(z.string().max(80)).max(30),
        rows: z.array(z.array(cell).max(30)).max(2000),
        /** Set by the runtime when only the first rows are shown. */
        totalRows: z.number().int().optional(),
      }),
    )
    .max(6)
    .optional(),
})

export type WorkerData = z.infer<typeof dataSchema>

export interface ParsedWorkerOutput {
  /** The helper's words, without the data block. */
  answer: string
  data?: WorkerData
}

/** What the run keeps of a helper's result so the lead can read the rest. */
export interface StoredWorkerOutput {
  label: string
  answer: string
  data?: WorkerData
}

/** A rough token count that errs high for JSON and numbers (about 3.5 characters per token). */
export const approxTokens = (text: string): number => Math.ceil(text.length / 3.5)
const charsFor = (tokens: number): number => Math.max(0, Math.floor(tokens * 3.5))

/** Total tokens of helper results one run_parallel call may hand the lead (split between its helpers). */
export const WORKER_RESULT_TOKENS_TOTAL = 6000
export const MIN_WORKER_RESULT_TOKENS = 800
const MAX_ANSWER_CHARS = 200_000

const FENCE = /```(?:json|JSON)?[ \t]*\r?\n([\s\S]*?)```/g

/** Finds the LAST fenced block that is valid helper data. Never throws. */
export function parseWorkerOutput(text: string): ParsedWorkerOutput {
  const raw = String(text ?? '')
  let found: { data: WorkerData; start: number; end: number } | undefined
  for (const m of raw.matchAll(FENCE)) {
    try {
      const parsed = dataSchema.safeParse(JSON.parse(m[1] ?? ''))
      if (parsed.success && (parsed.data.fields || parsed.data.tables)) found = { data: parsed.data, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }
    } catch {
      // not JSON: an ordinary code block stays in the answer
    }
  }
  const answer = (found ? `${raw.slice(0, found.start)}${raw.slice(found.end)}` : raw).trim().slice(0, MAX_ANSWER_CHARS)
  return { answer, ...(found ? { data: found.data } : {}) }
}

/** Cuts at a paragraph or sentence end before `maxChars` when there is one reasonably near, else at the limit. */
function cutText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = text.slice(0, maxChars)
  const para = head.lastIndexOf('\n\n')
  if (para > maxChars * 0.6) return head.slice(0, para).trimEnd()
  const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('.\n'))
  if (sentence > maxChars * 0.6) return head.slice(0, sentence + 1).trimEnd()
  return head.trimEnd()
}

interface TrimmedData {
  data: WorkerData
  hiddenRows: number
  hiddenFields: number
}

/** Fits the data into `tokens`: fields first (a third of the budget at most), then whole rows, shared out between the tables. */
function trimData(data: WorkerData, tokens: number): TrimmedData {
  let left = Math.max(0, tokens)
  const out: WorkerData = {}
  let hiddenFields = 0
  let hiddenRows = 0
  if (data.fields) {
    const fields: Record<string, Cell> = {}
    let used = 0
    const cap = Math.floor(left / 3)
    for (const [k, v] of Object.entries(data.fields)) {
      const t = approxTokens(JSON.stringify([k, v]))
      if (used + t > cap && Object.keys(fields).length > 0) {
        hiddenFields++
        continue
      }
      fields[k] = v
      used += t
    }
    out.fields = fields
    left -= used
  }
  if (data.tables?.length) {
    const share = Math.floor(left / data.tables.length)
    out.tables = data.tables.map((t) => {
      let used = approxTokens(JSON.stringify(t.columns)) + 12
      const rows: Cell[][] = []
      for (const row of t.rows) {
        const rt = approxTokens(JSON.stringify(row))
        if (used + rt > share) break
        rows.push(row)
        used += rt
      }
      hiddenRows += t.rows.length - rows.length
      return { name: t.name, columns: t.columns, rows, ...(rows.length < t.rows.length ? { totalRows: t.rows.length } : {}) }
    })
  }
  return { data: out, hiddenRows, hiddenFields }
}

export interface PackedWorkerResult {
  /** What the lead reads (still to be wrapped in the untrusted envelope by the caller). */
  text: string
  /** Something was left out (the full result stays on the run). */
  truncated: boolean
}

function render(answer: string, data: WorkerData | undefined): string {
  const parts: string[] = [answer ? `ANSWER:\n${answer}` : 'ANSWER:\n(no words)']
  if (data) parts.push(`DATA (JSON):\n${JSON.stringify(data)}`)
  return parts.join('\n\n')
}

/** Fits a parsed result into `budgetTokens`. A result that fits is returned whole; otherwise a summary that says what is missing and how to read it. */
export function packWorkerOutput(parsed: ParsedWorkerOutput, budgetTokens: number, helperId: string): PackedWorkerResult {
  const budget = Math.max(MIN_WORKER_RESULT_TOKENS, Math.floor(budgetTokens))
  const dataJson = parsed.data ? JSON.stringify(parsed.data) : ''
  if (approxTokens(parsed.answer) + approxTokens(dataJson) <= budget) return { text: render(parsed.answer, parsed.data), truncated: false }
  const note = (extra: string): string => `[Shortened to fit: ${extra}The full result is kept: call read_worker_result with helper "${helperId}" to read the rest.]`
  const reserve = 90
  const dataTokens = approxTokens(dataJson)
  const answerBudget = Math.min(approxTokens(parsed.answer), Math.max(Math.floor(budget * 0.5), budget - dataTokens - reserve))
  const answerShown = cutText(parsed.answer, charsFor(answerBudget))
  const missed: string[] = []
  if (answerShown.length < parsed.answer.length) missed.push(`${(parsed.answer.length - answerShown.length).toLocaleString('en-US')} more characters of the answer. `)
  let shown: WorkerData | undefined
  if (parsed.data) {
    const t = trimData(parsed.data, budget - approxTokens(answerShown) - reserve)
    shown = t.data
    if (t.hiddenRows > 0) missed.push(`${t.hiddenRows.toLocaleString('en-US')} more table rows. `)
    if (t.hiddenFields > 0) missed.push(`${t.hiddenFields} more fields. `)
  }
  return { text: `${render(answerShown, shown)}\n\n${note(missed.join(''))}`, truncated: true }
}

// ---------------------------------------------------------------------------------------------
// read_worker_result: the rest of a result that was shortened
// ---------------------------------------------------------------------------------------------

export interface ReadArgs {
  what?: 'answer' | 'fields' | 'table'
  table?: string
  offset?: number
}

/** The part of a stored result the lead asked for, within `budgetTokens`, with the offset to continue from. Plain text for the envelope. */
export function readWorkerOutput(stored: StoredWorkerOutput, args: ReadArgs, budgetTokens: number): string {
  const budget = Math.max(MIN_WORKER_RESULT_TOKENS, Math.floor(budgetTokens))
  const offset = Math.max(0, Math.floor(args.offset ?? 0))
  const tables = stored.data?.tables ?? []
  if (!args.what) {
    const lines = [`${stored.label}: the answer is ${stored.answer.length.toLocaleString('en-US')} characters.`]
    if (stored.data?.fields) lines.push(`Fields: ${Object.keys(stored.data.fields).length} (what: "fields").`)
    for (const t of tables) lines.push(`Table "${t.name}": ${t.rows.length.toLocaleString('en-US')} rows, columns ${JSON.stringify(t.columns)} (what: "table", table: "${t.name}", offset: row number).`)
    lines.push('Choose what to read: "answer" (offset = character), "fields", or "table".')
    return lines.join('\n')
  }
  if (args.what === 'answer') {
    const slice = stored.answer.slice(offset, offset + charsFor(budget))
    const end = offset + slice.length
    return `${slice}${end < stored.answer.length ? `\n[More: call again with what "answer" and offset ${end}.]` : '\n[End of the answer.]'}`
  }
  if (args.what === 'fields') {
    const fields = stored.data?.fields
    return fields ? JSON.stringify(fields) : 'This helper returned no fields.'
  }
  const t = tables.find((x) => x.name === args.table) ?? (tables.length === 1 && !args.table ? tables[0] : undefined)
  if (!t) return tables.length === 0 ? 'This helper returned no tables.' : `No such table. Tables: ${tables.map((x) => `"${x.name}"`).join(', ')}.`
  const rows: Cell[][] = []
  let used = approxTokens(JSON.stringify(t.columns))
  for (let i = offset; i < t.rows.length; i++) {
    const rt = approxTokens(JSON.stringify(t.rows[i]))
    if (used + rt > budget && rows.length > 0) break
    rows.push(t.rows[i]!)
    used += rt
  }
  const next = offset + rows.length
  return `${JSON.stringify({ name: t.name, columns: t.columns, rows, offset, totalRows: t.rows.length })}\n${next < t.rows.length ? `[More: call again with what "table", table "${t.name}" and offset ${next}.]` : '[End of the table.]'}`
}
