// SPDX-License-Identifier: AGPL-3.0-only
// SHEETS1: grid_read / grid_write, the two tools for a spreadsheet-like grid editor (Google Sheets and any page with a cell-reference box and a formula bar, see cdp/grid-editor.ts).
//   grid_read   the sheet as DATA: the used range (or a named range) as rows of cell values, the active cell, the formula bar, the sheet names. Page data like any read: enveloped, masked, taint-labelled.
//   grid_write  a block of cells in ONE step (top-left cell + rows of values; "=..." is a formula), entered by the editor's own bulk path (paste of tab-separated text through the guarded clipboard, typed
//               row by row when the clipboard is not lent), then READ BACK: the result says exactly which cells differ. Also the file name, a new / renamed sheet tab and a sort of a range, each read back.
// Two-phase like every tool: facts() reads the page and describes the step (ALL the text that will be entered is in `text`, so the rules about typed text, named flows, private / public labels and secrets
// see it); run() does it through trusted input and the write gate. No page script is run for the model: the probes are fixed code (cdp/grid-editor.ts).

import { z } from 'zod'
import { canvasEditorFromUrl, googleExportUrl, readGoogleExport } from '../cdp/canvas-editor'
import { CdpToolError } from '../cdp/errors'
import {
  type GridInfo,
  type GridPort,
  type WriteReport,
  cellRef,
  chord,
  gotoRange,
  gridNode,
  isWriteReport,
  looksLikeGrid,
  noGridReason,
  parseCell,
  parseCsv,
  parseRange,
  probeGrid,
  readFormulaBar,
  readGrid,
  releaseGridNodes,
  renameFile,
  sheetNames,
  sortGrid,
  trimGrid,
  writeGrid,
  colLetters,
} from '../cdp/grid-editor'
import { pressCombo, typeText } from '../cdp/input/keyboard'
import { collectEffectFacts } from '../cdp/effect-facts'
import { GRID_EDITOR_REASON } from '../quarantine/effect-guard'
import { describeElement } from '../cdp/target-facts'
import type { ActionFacts, AciraTool, TargetFacts, ToolContext, ToolResult } from '../contracts'
import { baseFacts, err, makeGate, ok, requirePage, toToolErr } from './common'
import { budgetsFor } from './budgets'
import { hasTextScrubber, scrubFor } from './secrets'

const tabArg = z.string().optional().describe('Tab id (default: the current tab).')

const readSchema = z.object({
  tab: tabArg,
  range: z.string().max(40).optional().describe('A1:C7 or B2; default: the whole used range.'),
  source: z.enum(['live', 'saved']).optional().describe('live (default): what the editor shows now. saved: the Google file as saved on the server (CSV export), for a check after the editor has synced.'),
}).strict()
type ReadArgs = z.infer<typeof readSchema>

const writeSchema = z.object({
  tab: tabArg,
  op: z.enum(['cells', 'rename_file', 'add_sheet', 'rename_sheet', 'sort']).default('cells').describe('cells (default): write a block. rename_file / add_sheet / rename_sheet / sort: the sheet operations.'),
  at: z.string().max(40).optional().describe('cells: the top-left cell, e.g. A1.'),
  rows: z.array(z.array(z.string().max(4000)).max(200)).max(2000).optional().describe('cells: rows of values (strings; "=SUM(C2:C7)" is a formula).'),
  csv: z.string().max(400_000).optional().describe('cells: comma-separated text (e.g. a CSV read with read_file) instead of rows.'),
  method: z.enum(['auto', 'paste', 'type']).default('auto').describe('cells: auto (paste, typed if it did not take), paste or type.'),
  name: z.string().max(120).optional().describe('rename_file / add_sheet / rename_sheet: the new name.'),
  sheet: z.string().max(80).optional().describe('rename_sheet: the current name of the sheet tab.'),
  range: z.string().max(40).optional().describe('sort: the rows to sort, e.g. A2:C7 (without a header or total row).'),
  by: z.string().max(4).optional().describe('sort: the column letter to sort by, e.g. C.'),
  order: z.enum(['asc', 'desc']).optional().describe('sort: asc (default) or desc.'),
  header: z.boolean().optional().describe('sort: the first row of the range is a header that stays on top.'),
  valuesOnly: z.boolean().optional().describe('sort: allow rewriting a range of more than 60 cells as values.'),
}).strict()
type WriteArgs = z.infer<typeof writeSchema>

const MAX_TEXT_FOR_FACTS = 60_000
const MAX_LISTED = 12

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}...` : s)

function rowsOf(args: WriteArgs): string[][] {
  if (args.rows && args.rows.length > 0) return args.rows
  if (args.csv && args.csv.trim() !== '') return parseCsv(args.csv)
  return []
}

/** What a grid_write step enters, as ONE text (what the typed-text rules read). */
function textOf(args: WriteArgs, rows: string[][]): string {
  switch (args.op) {
    case 'cells':
      return rows.map((r) => r.join('\t')).join('\n')
    case 'rename_file':
    case 'add_sheet':
    case 'rename_sheet':
      return args.name ?? ''
    default:
      return ''
  }
}

function validate(args: WriteArgs, rows: string[][]): void {
  const need = (cond: unknown, message: string): void => {
    if (!cond) throw new CdpToolError('invalid_args', message)
  }
  switch (args.op) {
    case 'cells':
      need(args.at && parseCell(args.at), 'grid_write cells: "at" is the top-left cell, e.g. A1')
      need(rows.length > 0, 'grid_write cells: give "rows" (rows of values) or "csv"')
      break
    case 'rename_file':
      need(args.name && args.name.trim() !== '', 'grid_write rename_file: "name" is required')
      break
    case 'add_sheet':
      break
    case 'rename_sheet':
      need(args.name && args.name.trim() !== '' && args.sheet, 'grid_write rename_sheet: "sheet" (current name) and "name" are required')
      break
    case 'sort':
      need(args.range && parseRange(args.range), 'grid_write sort: "range" is the rows to sort, e.g. A2:C7')
      need(args.by && /^[A-Za-z]{1,3}$/.test(args.by), 'grid_write sort: "by" is a column letter, e.g. C')
      break
  }
}

/** A saved secret (a registered one: a vault-filled password / card) is never entered into a sheet by the model; the vault tools are the only way those values go in. */
function refuseSecrets(ctx: ToolContext, text: string): void {
  if (text !== '' && hasTextScrubber(ctx.host) && scrubFor(ctx.host, text) !== text) {
    throw new CdpToolError('blocked_by_policy', 'This text holds a saved secret (a password, card number or code kept by Acira). The model never types those into a sheet; nothing was entered.')
  }
}

function portFor(ctx: ToolContext, page: { api: GridPort['api'] }, gate: GridPort['gate']): GridPort {
  const host = ctx.host
  return {
    api: page.api,
    gate,
    ...(typeof host.clipboardSession === 'function' ? { clipboard: host.clipboardSession.bind(host) as NonNullable<GridPort['clipboard']> } : {}),
  }
}

async function requireGrid(api: GridPort['api'], wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<GridInfo> {
  let info = await probeGrid(api)
  // an editor that is re-rendering (after a rename, a sheet change, our own Name box typing) can lack its boxes for a moment: look again once before saying there is no grid
  if (!looksLikeGrid(info)) {
    await wait(350)
    info = await probeGrid(api)
  }
  if (!looksLikeGrid(info)) throw new CdpToolError('invalid_args', noGridReason(info))
  return info
}

function sheetLine(info: GridInfo): string {
  return info.sheets.length > 0 ? `Sheets: ${info.sheets.map((s) => (s.active ? `[${clip(s.name, 40)}]` : clip(s.name, 40))).join(' | ')}.` : ''
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// grid_read
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export const gridReadTool: AciraTool<ReadArgs> = {
  name: 'grid_read',
  description:
    'Read a spreadsheet grid editor (Google Sheets, or any page with a cell-reference box and a formula bar) as data: the used range or a range as rows of cell values, the active cell, the formula bar and the sheet names. Use it instead of snapshot / screenshot for a sheet, and after every grid_write. source "saved" reads the Google file as saved on the server.',
  inputSchema: readSchema,
  effect: 'read',
  async facts(ctx, args) {
    const { tab } = await requirePage(ctx, args.tab)
    return baseFacts('grid_read', 'read', 'read', tab)
  },
  async run(ctx, args): Promise<ToolResult<unknown>> {
    const { gate, writes } = makeGate(ctx.signal)
    try {
      const { tab, page } = await requirePage(ctx, args.tab)
      const budget = budgetsFor(ctx).readChars
      if (args.source === 'saved') {
        const kind = canvasEditorFromUrl(tab.url)
        const exportUrl = kind === 'google-sheets' ? googleExportUrl(tab.url, kind) : undefined
        if (!exportUrl) return err('invalid_args', 'grid_read saved: only an open Google Sheet has a saved copy to read. Use source "live".')
        const exported = await readGoogleExport(page, exportUrl)
        if (!exported.ok) return err('internal', `grid_read saved: the export was not available (${exported.reason.slice(0, 120)}).`)
        const rows = trimGrid(parseCsv(exported.text))
        const body = scrubFor(ctx.host, rows.map((r) => r.join('\t')).join('\n'))
        return ok({ text: `Saved copy of the sheet (${rows.length} rows), tab-separated:\n${clip(body, budget)}`, source: 'saved', rowCount: rows.length, tab: tab.tabId })
      }
      const info = await requireGrid(page.api)
      const port = portFor(ctx, page, gate)
      const range = args.range && args.range.trim() !== '' ? args.range.trim() : 'used'
      const read = await readGrid(port, range)
      if (!read.ok) return err('internal', `grid_read: ${read.why}`, 'not_sent')
      const after = await probeGrid(page.api)
      const active = after.nameBox?.value ?? info.nameBox?.value ?? ''
      const bar = after.formula ? scrubFor(ctx.host, after.formula.text) : ''
      const rows = read.rows.map((r) => r.map((v) => scrubFor(ctx.host, v)))
      const cols = Math.max(0, ...rows.map((r) => r.length))
      const top = range === 'used' ? parseCell('A1')! : parseRange(range)!.from
      const header = `${range === 'used' ? 'Used range' : `Range ${range}`}: ${rows.length} rows x ${cols} columns, from ${cellRef(top)} to ${cellRef({ col: top.col + Math.max(0, cols - 1), row: top.row + Math.max(0, rows.length - 1) })} (read by ${read.method}). Active cell ${active}${bar ? `, formula bar: ${clip(bar, 200)}` : ''}. ${sheetLine(after)}`.trim()
      const colHeads = cols > 0 ? `\n(columns ${colLetters(top.col)}..${colLetters(top.col + cols - 1)}, rows ${top.row + 1}..${top.row + rows.length})` : ''
      const body = rows.map((r) => r.join('\t')).join('\n')
      const text = `${header}${colHeads}\n${clip(body || '(empty)', budget)}${read.method === 'walk' && read.note?.startsWith('the used range') ? `\nNote: ${read.note}.` : ''}${read.method === 'walk' ? '\nNote: read one cell at a time through the formula bar: a formula cell shows its formula text here, not its result (a copy of the range, when the clipboard can be lent, shows results).' : ''}${read.restored === false ? '\nNote: the clipboard could not be fully put back.' : ''}`
      return ok({ text, tab: tab.tabId, source: 'live', method: read.method, range: range === 'used' ? 'used' : range, rowCount: rows.length, columnCount: cols, activeCell: active, sheets: after.sheets.map((s) => s.name) })
    } catch (error) {
      return toToolErr(error, { writes: writes(), effect: 'read' })
    }
  },
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// grid_write
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function reportText(report: WriteReport, rows: string[][], ctx: ToolContext): string {
  const head = `Wrote ${rows.length} row${rows.length === 1 ? '' : 's'} (${report.cells} cells) at ${report.range} by ${report.method === 'paste' ? 'paste (one step)' : 'typing the block in one step'}.`
  const lines = [head]
  if (report.note) lines.push(`Note: ${report.note}.`)
  if (report.verified && report.sampled) lines.push(`Read back: ${report.checked} of ${report.cells} cells checked (the first and last rows and every formula; the clipboard route that reads a whole range is not available here), all as written.`)
  else if (report.verified) lines.push(`Read back: all ${report.cells} cells show what was written.`)
  else {
    lines.push(`READ-BACK DOES NOT MATCH in ${report.differs.length} cell${report.differs.length === 1 ? '' : 's'}; the rest match.`)
    for (const d of report.differs.slice(0, MAX_LISTED)) {
      const why = d.why === 'formula_as_text' ? ' (kept as text, not a formula)' : d.why === 'formula_error' ? ' (the formula shows an error)' : ''
      lines.push(`  ${d.cell}: wrote "${clip(scrubFor(ctx.host, d.expected), 60)}", shows "${clip(scrubFor(ctx.host, d.actual), 60)}"${why}`)
    }
    if (report.differs.length > MAX_LISTED) lines.push(`  ... and ${report.differs.length - MAX_LISTED} more.`)
    lines.push('Fix those cells (write them again) or read the range with grid_read; do not report the sheet as done.')
  }
  if (report.formulas.length > 0) {
    lines.push(`Formulas: ${report.formulas.slice(0, 12).join(', ')}${report.formulaBar.length ? `; formula bar checked for ${report.formulaBar.filter((f) => f.ok).length} of ${report.formulaBar.length}` : ''}.`)
    if (report.formulaCheck === 'value') lines.push('Each formula shows a result in the cell (not its own text).')
    else if (report.formulaCheck === 'bar') lines.push('Each formula is in the cell as a formula (the formula bar holds it); the result it shows could not be read on this route: read the cell with grid_read after the editor has recalculated if the number matters.')
  }
  if (report.clipboardRestored === false) lines.push('Note: the clipboard could not be fully put back.')
  return lines.join('\n')
}

export const gridWriteTool: AciraTool<WriteArgs> = {
  name: 'grid_write',
  description:
    'Write into a spreadsheet grid editor (Google Sheets, or any page with a cell-reference box and a formula bar). op "cells" (default): put a whole block in ONE step: "at" = top-left cell, "rows" = rows of values (or "csv" text); a value starting with "=" is a formula. The block is entered by paste (typed row by row if the paste does not take) and READ BACK: the result lists exactly which cells differ; trust that, not the click. Never type cell by cell with act when a block can be written. Also op rename_file (name), add_sheet (name), rename_sheet (sheet, name) and sort (range, by, order, header).',
  inputSchema: writeSchema,
  effect: 'write',
  repairInput(input: unknown): unknown {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return input
    const o: Record<string, unknown> = { ...(input as Record<string, unknown>) }
    for (const alias of ['cells', 'values', 'data', 'table']) {
      if (o.rows === undefined && Array.isArray(o[alias])) {
        o.rows = o[alias]
        delete o[alias]
      }
    }
    for (const alias of ['cell', 'start', 'start_cell', 'startCell', 'anchor']) {
      if (o.at === undefined && typeof o[alias] === 'string') {
        o.at = o[alias]
        delete o[alias]
      }
    }
    if (Array.isArray(o.rows)) o.rows = o.rows.map((r) => (Array.isArray(r) ? r.map((v) => (v === null || v === undefined ? '' : String(v))) : [String(r ?? '')]))
    return o
  },
  async facts(ctx, rawArgs): Promise<ActionFacts> {
    const args = writeSchema.parse(rawArgs)
    const rows = rowsOf(args)
    validate(args, rows)
    const { tab, page } = await requirePage(ctx, args.tab)
    const text = textOf(args, rows)
    refuseSecrets(ctx, text)
    const info = await requireGrid(page.api)
    // the control the text goes into: the formula bar when the page has one, else the cell-reference box (read only: nothing is focused here)
    const what = args.op === 'rename_file' ? 'title' : args.op === 'add_sheet' ? 'addSheet' : info.formula ? 'formulaBar' : 'nameBox'
    const handle = await gridNode(page.api, what)
    let target: TargetFacts | undefined
    try {
      if (handle) target = await describeElement({ session: page.api, objectId: handle.objectId, backendNodeId: handle.backendNodeId, ref: '', documentId: page.observer.currentScope?.documentId })
    } finally {
      releaseGridNodes(page.api)
    }
    const kind = args.op === 'add_sheet' ? 'click' : 'type'
    const facts = baseFacts('grid_write', kind, 'write', tab)
    // what typing here may do by itself (a live editor that saves what was typed, a shortcut ...): the same read of the page as for act type, so the effect guard and the question family ("edit" in a
    // live editor) treat these cells exactly like typed text. Read-only; a page that cannot be read leaves the guard unarmed (the sentinel still judges the page's own requests).
    let effectGuard: ActionFacts['effectGuard']
    if (kind === 'type') {
      try {
        effectGuard = await collectEffectFacts(page, [], 'type')
      } catch {
        effectGuard = undefined
      }
      // The page was recognised as a grid editor by its own facts (requireGrid above: a cell-reference box and a formula bar / canvas / cells). What it saves to its own site while a block is typed is the
      // editor's own save, so the step is a "live" editor step (family edit; its later saves are not a new question) and the guard knows the saves are the typing (isEditorOwnSave). Never loosens a
      // control that proved dangerous: a hint stricter than 'live' (may_submit) is kept. The probe above reads the page body (nothing is focused here), so 'none' there says nothing about the editor: a verified grid
      // editor always saves by itself, so it is guarded as a live editor (the guard then holds its saves, judges them and releases the own-site ones).
      if (effectGuard) {
        const keep = effectGuard.hint === 'may_submit' || effectGuard.hint === 'live'
        effectGuard = { ...effectGuard, hint: keep ? effectGuard.hint : 'live', reasons: [...new Set([...effectGuard.reasons, GRID_EDITOR_REASON])].slice(0, 12) }
      }
    }
    return {
      ...facts,
      ...(target ? { target } : {}),
      ...(effectGuard ? { effectGuard } : {}),
      // R101 SECFIX3 (B1): the name of a new sheet is typed into the page as well: the step is a click in kind but it hands text over, so the runtime records the tab as written into (runtime/dispatcher.ts isDataInput)
      ...(kind === 'type' || text.length > 0 ? { text: text.length > MAX_TEXT_FOR_FACTS ? text.slice(0, MAX_TEXT_FOR_FACTS) : text } : {}),
    }
  },
  async run(ctx, rawArgs, facts): Promise<ToolResult<unknown>> {
    const { gate, writes } = makeGate(ctx.signal)
    try {
      const args = writeSchema.parse(rawArgs)
      const rows = rowsOf(args)
      validate(args, rows)
      refuseSecrets(ctx, textOf(args, rows))
      const { tab, page } = await requirePage(ctx, args.tab)
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the action.')
      if (facts.tabId && facts.tabId !== tab.tabId) return err('target_changed', 'The tab changed since the step was judged.')
      await requireGrid(page.api)
      const port = portFor(ctx, page, gate)

      if (args.op === 'cells') {
        const report = await writeGrid(port, args.at!, rows, args.method)
        if (!isWriteReport(report)) return err('internal', `grid_write: ${report.why}`, writes() > 0 ? 'unknown' : 'not_sent')
        return ok({ text: reportText(report, rows, ctx), tab: tab.tabId, verified: report.verified, method: report.method, range: report.range, differs: report.differs.slice(0, 40).map((d) => ({ cell: d.cell, why: d.why })), formulas: report.formulas }, 'done')
      }

      if (args.op === 'rename_file') {
        const r = await renameFile(port, args.name!)
        if (!r.ok) return err('internal', `grid_write rename_file: ${r.why}`, writes() > 0 ? 'unknown' : 'not_sent')
        return ok({ text: `Renamed the file. Read back: the title shows "${clip(r.title, 120)}".`, tab: tab.tabId, verified: true })
      }

      if (args.op === 'add_sheet' || args.op === 'rename_sheet') {
        const before = await sheetNames(page.api)
        if (args.op === 'add_sheet') {
          const add = await gridNode(page.api, 'addSheet')
          if (!add) return err('element_not_found', 'grid_write add_sheet: no "Add sheet" button found.')
          gate()
          await page.input.clickResolved({ session: page.api, backendNodeId: add.backendNodeId }, { gate })
          releaseGridNodes(page.api)
        }
        const afterAdd = await sheetNames(page.api)
        if (args.op === 'add_sheet' && afterAdd.length <= before.length) return err('internal', 'grid_write add_sheet: no new sheet tab appeared after the click.', 'unknown')
        const wanted = args.name!.trim()
        // a new sheet is the active tab; rename_sheet names the tab to rename
        const idx = args.op === 'add_sheet' ? afterAdd.findIndex((s) => s.active) : afterAdd.findIndex((s) => s.name.trim() === args.sheet!.trim())
        if (idx < 0) return err('element_not_found', `grid_write ${args.op}: no sheet tab named "${args.sheet ?? ''}"${afterAdd.length ? ` (sheets: ${afterAdd.map((s) => s.name).join(' | ')})` : ''}.`, writes() > 0 ? 'unknown' : 'not_sent')
        if (args.op === 'add_sheet' && args.name === undefined) return ok({ text: `Added a sheet. ${sheetLine({ ...(await probeGrid(page.api)) })}`, tab: tab.tabId, verified: true })
        const tabNode = await gridNode(page.api, `sheetTab:${idx}`)
        if (!tabNode) return err('element_not_found', 'grid_write: the sheet tab could not be reached.', writes() > 0 ? 'unknown' : 'not_sent')
        gate()
        await page.input.clickResolved({ session: page.api, backendNodeId: tabNode.backendNodeId }, { gate, clickCount: 2 })
        releaseGridNodes(page.api)
        await chord(page.api, 'a', gate)
        await typeText(page.api, wanted, gate)
        await pressCombo(page.api, 'Enter', gate)
        await new Promise((r) => setTimeout(r, 250))
        const after = await probeGrid(page.api)
        const ok2 = after.sheets.some((s) => s.name.trim() === wanted)
        if (!ok2) return err('internal', `grid_write ${args.op}: read back the sheet tabs (${after.sheets.map((s) => s.name).join(' | ')}): "${wanted}" is not among them.`, 'unknown')
        return ok({ text: `${args.op === 'add_sheet' ? 'Added a sheet and named it' : 'Renamed the sheet to'} "${clip(wanted, 80)}". Read back: ${sheetLine(after)}`, tab: tab.tabId, verified: true })
      }

      // sort
      const r = await sortGrid(port, args.range!, args.by!, args.order ?? 'asc', args.header === true, args.valuesOnly === true)
      if (!r.ok) return err('internal', `grid_write sort: ${r.why}`, writes() > 0 ? 'unknown' : 'not_sent')
      const rep = r.report
      return ok({ text: `Sorted ${args.range} by column ${args.by!.toUpperCase()} ${args.order === 'desc' ? 'descending' : 'ascending'}${args.header ? ' (header kept)' : ''}.\n${reportText(rep, r.sorted, ctx)}`, tab: tab.tabId, verified: rep.verified, range: rep.range })
    } catch (error) {
      return toToolErr(error, { writes: writes() })
    }
  },
}

export { readFormulaBar, gotoRange }
