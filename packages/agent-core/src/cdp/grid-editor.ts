// SPDX-License-Identifier: AGPL-3.0-only
// SHEETS1: grid editors (a spreadsheet drawn on a canvas, or any grid that has a cell-reference box and a formula bar). Their cells are not in the page's elements, so snapshot / act see nothing and a
// model that types cell by cell burns a model turn per cell (6 of 6 real Sheets runs left the sheet empty or unfinished). What the editors DO expose, and what this module uses, is decided by facts of the
// page, never by a vendor name:
//   - a text box whose value is a cell reference ("A1", "B2:C4") = the cell-reference box (Name box / go-to box); the active cell is its value;
//   - a text box / editable region next to it, or labelled formula / cell content = the formula bar: what the active cell holds, formula text included;
//   - role=tab elements = the sheet tabs, a button named "Add sheet" = adding one, a title box = the file name;
//   - the clipboard: Ctrl+C on a selected range puts it on the clipboard as tab-separated text; Ctrl+V of tab-separated text fills a block from the active cell. The agent's use of the person's clipboard
//     is the guarded one (BrowserHost.clipboardSession: everything the person had on it is put back, verified; a clipboard that cannot be put back is never touched).
// Everything is trusted input through the same dispatch as the other tools (keys, the write gate before every effect); the page-side probes below are fixed, read-only code of ours. The text that goes
// in is "typed text" for every rule above this layer: the tool's facts carry all of it (tools/grid.ts).

import type { BrowserHost } from '../contracts'
import { CdpToolError, type WriteGate } from './errors'
import { focusElement } from './input/geometry'
import { pressCombo, typeText } from './input/keyboard'
import type { ProtocolApi } from './protocol'

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// A1 references, ranges, delimited text
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface Cell {
  col: number
  row: number
}
export interface CellRange {
  from: Cell
  to: Cell
}

export function colLetters(index: number): string {
  let s = ''
  let n = index + 1
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

export function colIndex(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

const CELL_RE = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/

export function parseCell(ref: string): Cell | undefined {
  const m = CELL_RE.exec(String(ref ?? '').trim())
  if (!m) return undefined
  const row = Number(m[2]) - 1
  if (row < 0) return undefined
  return { col: colIndex(m[1]!), row }
}

export function cellRef(c: Cell): string {
  return `${colLetters(c.col)}${c.row + 1}`
}

/** "B2", "A1:C7", "Sheet1!A1:C7" (the sheet part is dropped: the active sheet is always the one acted on). Undefined when it is not a range. */
export function parseRange(text: string): CellRange | undefined {
  const t = String(text ?? '').trim().replace(/^.*!/, '')
  const parts = t.split(':')
  if (parts.length < 1 || parts.length > 2) return undefined
  const a = parseCell(parts[0]!)
  const b = parts.length === 2 ? parseCell(parts[1]!) : a
  if (!a || !b) return undefined
  return { from: { col: Math.min(a.col, b.col), row: Math.min(a.row, b.row) }, to: { col: Math.max(a.col, b.col), row: Math.max(a.row, b.row) } }
}

export function rangeRef(r: CellRange): string {
  const a = cellRef(r.from)
  const b = cellRef(r.to)
  return a === b ? a : `${a}:${b}`
}

/** The range a block of `rows` fills when its top-left cell is `at` (ragged rows count as their longest). */
export function blockRange(at: Cell, rows: string[][]): CellRange {
  const width = Math.max(1, ...rows.map((r) => r.length))
  return { from: at, to: { col: at.col + width - 1, row: at.row + Math.max(1, rows.length) - 1 } }
}

const NEEDS_QUOTE = /[\t\n\r"]/

/** Tab-separated text as spreadsheets paste it: a cell holding a tab, a line break or a quote is wrapped in quotes (quotes doubled). */
export function encodeTsv(rows: string[][]): string {
  return rows.map((r) => r.map((v) => (NEEDS_QUOTE.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join('\t')).join('\n')
}

/** Quote-aware delimited text -> rows. CRLF / LF / CR end a row; one trailing line break does not make an empty row. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let any = false
  const src = String(text ?? '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += ch
      continue
    }
    if (ch === '"' && cell === '') {
      quoted = true
      any = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
      any = true
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      any = false
    } else {
      cell += ch
      any = true
    }
  }
  if (any || cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

export const parseTsv = (text: string): string[][] => parseDelimited(text, '\t')
export const parseCsv = (text: string): string[][] => parseDelimited(text, ',')

/** Drops trailing empty cells and rows (what a copy of "everything" carries beyond the data). */
export function trimGrid(rows: string[][]): string[][] {
  const out = rows.map((r) => {
    const copy = r.slice()
    while (copy.length > 0 && copy[copy.length - 1]!.trim() === '') copy.pop()
    return copy
  })
  while (out.length > 0 && out[out.length - 1]!.length === 0) out.pop()
  return out
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// comparing what was meant with what the grid shows
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const ERROR_VALUE = /^(#(REF|NAME|VALUE|DIV\/0|N\/A|NUM|NULL|ERROR|SPILL|CALC)[!?]?|Err:\d+)/i

function num(s: string): number | undefined {
  const t = s.trim().replace(/[\s $€£¥,%]/g, '')
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

/** Every y-m-d a date text can mean (an ISO date is one; 11/2/2026 is Nov 2 or Feb 11). */
function dateKeys(s: string): Set<string> {
  const keys = new Set<string>()
  const t = s.trim()
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(t)
  if (m) keys.add(`${Number(m[1])}-${Number(m[2])}-${Number(m[3])}`)
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(t)
  if (m) {
    keys.add(`${Number(m[3])}-${Number(m[1])}-${Number(m[2])}`)
    keys.add(`${Number(m[3])}-${Number(m[2])}-${Number(m[1])}`)
  }
  if (keys.size === 0 && /[A-Za-z]{3}/.test(t)) {
    const d = new Date(`${t} UTC`)
    if (!Number.isNaN(d.getTime())) keys.add(`${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`)
  }
  return keys
}

export type CellVerdict = 'same' | 'formula_ok' | 'formula_as_text' | 'formula_error' | 'differs'

/** One cell: what was meant (`expected`, a formula when it starts with "=") against what the grid shows (`actual`: the value a copy gives). */
export function compareCell(expected: string, actual: string): CellVerdict {
  const e = expected.replace(/ /g, ' ').trim()
  const a = actual.replace(/ /g, ' ').trim()
  if (e.startsWith('=')) {
    if (a === e) return 'formula_as_text' // the editor kept the text of the formula: it is not a formula (a text-formatted cell)
    if (a === '') return 'differs'
    if (ERROR_VALUE.test(a)) return 'formula_error'
    return 'formula_ok'
  }
  if (e === a) return 'same'
  const en = num(e)
  const an = num(a)
  if (en !== undefined && an !== undefined && Math.abs(en - an) <= 1e-9 * Math.max(1, Math.abs(en))) return 'same'
  const ek = dateKeys(e)
  if (ek.size > 0) for (const k of dateKeys(a)) if (ek.has(k)) return 'same'
  return 'differs'
}

export interface CellDiff {
  cell: string
  expected: string
  actual: string
  why: 'differs' | 'formula_as_text' | 'formula_error'
}

/**
 * What a read of the grid contains: 'values' = what the cells SHOW (a copy of a range: formulas are evaluated), 'formulas' = what the formula bar holds for each cell (the cell-by-cell walk: a formula
 * cell comes back as its formula text, whether it evaluates or not).
 */
export type ReadShows = 'values' | 'formulas'

/** One cell read through the formula bar: a formula must be there as the formula it was typed as. A leading apostrophe is the editors' mark for text that only looks like a formula (kept as text). */
export function compareFormulaBar(expected: string, barText: string): CellVerdict {
  const e = expected.replace(/ /g, ' ').trim()
  const a = barText.replace(/ /g, ' ').trim()
  if (!e.startsWith('=')) return compareCell(expected, barText)
  if (a.startsWith("'") && a.slice(1).replace(/\s+/g, '').toUpperCase() === e.replace(/\s+/g, '').toUpperCase()) return 'formula_as_text'
  if (a.replace(/\s+/g, '').toUpperCase() === e.replace(/\s+/g, '').toUpperCase()) return 'formula_ok'
  if (a === '') return 'differs'
  return 'differs'
}

/** The cells of `expected` (a block whose top-left cell is `origin`) that the grid does not show as meant, and which of them hold formulas. `only` limits the check to some cells ("row,col"), `shows` says what `actual` holds. */
export function diffGrid(origin: Cell, expected: string[][], actual: string[][], shows: ReadShows = 'values', only?: ReadonlySet<string>): { differs: CellDiff[]; formulas: string[]; same: number; checked: number } {
  const differs: CellDiff[] = []
  const formulas: string[] = []
  let same = 0
  let checked = 0
  expected.forEach((row, r) => {
    row.forEach((value, c) => {
      const ref = cellRef({ col: origin.col + c, row: origin.row + r })
      if (value.trim().startsWith('=')) formulas.push(ref)
      if (only && !only.has(`${r},${c}`)) return
      const shown = actual[r]?.[c] ?? ''
      checked++
      if (value.trim() === '' && shown.trim() === '') {
        same++
        return
      }
      const v = shows === 'formulas' ? compareFormulaBar(value, shown) : compareCell(value, shown)
      if (v === 'same' || v === 'formula_ok') same++
      else differs.push({ cell: ref, expected: value, actual: shown, why: v })
    })
  })
  return { differs, formulas, same, checked }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// the page-side probe: fixed, read-only code
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * `what`: 'info' = JSON (what the grid shows about itself), 'nameBox' / 'formulaBar' / 'title' / 'addSheet' = the element itself (or null), 'sheetTab:<n>' = the n-th sheet tab.
 * Nothing here writes to the page, focuses anything or reads a cell: it only looks at the elements that are there.
 */
export const GRID_PROBE = String.raw`function(what){
  try {
    var CELL = /^\$?[A-Za-z]{1,3}\$?\d{1,7}(:\$?[A-Za-z]{1,3}\$?\d{1,7})?$/;
    var vis = function(e){ var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
    var label = function(e){ return ((e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('title') || '') + ' ' + (e.getAttribute('placeholder') || '') + ' ' + (e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : '')).toLowerCase(); };
    var valueOf = function(e){ return (typeof e.value === 'string' && e.tagName !== 'BUTTON') ? e.value : (e.textContent || ''); };
    var isInput = function(e){
      var t = (e.tagName || '').toLowerCase(), ty = (e.getAttribute('type') || '').toLowerCase(), ro = e.getAttribute('role');
      return (t === 'input' && (ty === '' || ty === 'text' || ty === 'search')) || t === 'textarea' || e.isContentEditable === true || ro === 'textbox' || ro === 'combobox' || ro === 'searchbox';
    };
    var nodes = [].slice.call(document.querySelectorAll('input,textarea,[contenteditable],[role=textbox],[role=combobox],[role=searchbox]')).filter(vis).slice(0, 300);
    var nameBox = null, best = 0;
    nodes.forEach(function(e){
      if (!isInput(e)) return;
      var r = e.getBoundingClientRect();
      if (r.width > 260 || r.top > 320) return;
      var v = valueOf(e).trim(), l = label(e);
      var score = (/name box|cell reference|cell-reference|go to|goto|address/.test(l) ? 2 : 0) + (CELL.test(v) ? 2 : 0);
      if (!CELL.test(v) || score < 2) return;
      if (score > best) { best = score; nameBox = e; }
    });
    var formula = null;
    nodes.forEach(function(e){ if (formula || e === nameBox || !isInput(e)) return; if (/formula|\bfx\b|cell content|cell editor/.test(label(e))) formula = e; });
    if (!formula && nameBox) {
      var nb = nameBox.getBoundingClientRect();
      nodes.forEach(function(e){
        if (formula || e === nameBox || !isInput(e)) return;
        var r = e.getBoundingClientRect();
        if (Math.abs((r.top + r.bottom) / 2 - (nb.top + nb.bottom) / 2) < 40 && r.left >= nb.right - 2 && r.width > nb.width) formula = e;
      });
    }
    var title = null;
    nodes.forEach(function(e){ if (title || !isInput(e) || e === nameBox || e === formula) return; if (/rename|document title|file name|doc title/.test(label(e))) title = e; });
    var buttons = [].slice.call(document.querySelectorAll('button,[role=button]')).filter(vis);
    var addSheet = null;
    buttons.forEach(function(b){ if (!addSheet && /^(add|new|insert)( a| new)? (sheet|worksheet|tab)$/i.test((b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').trim())) addSheet = b; });
    var tabs = [].slice.call(document.querySelectorAll('[role=tab]')).filter(vis).slice(0, 60);
    if (what === 'nameBox') return nameBox;
    if (what === 'formulaBar') return formula;
    if (what === 'title') return title;
    if (what === 'addSheet') return addSheet;
    if (what.indexOf('sheetTab:') === 0) return tabs[Number(what.slice(9))] || null;
    var act = document.activeElement;
    var live = [].slice.call(document.querySelectorAll('[aria-live]:not([aria-live=off])')).map(function(e){ return (e.textContent || '').trim(); }).filter(Boolean).slice(0, 3).map(function(s){ return s.slice(0, 160); });
    var domGrid = null;
    var grid = document.querySelector('[role=grid],[role=treegrid]');
    if (grid) {
      var rows = [].slice.call(grid.querySelectorAll('[role=row]')).slice(0, 200).map(function(r){
        return [].slice.call(r.querySelectorAll('[role=gridcell],[role=cell],[role=columnheader],[role=rowheader]')).slice(0, 60).map(function(c){ return (c.textContent || '').trim(); });
      }).filter(function(r){ return r.length > 0; });
      if (rows.length) domGrid = rows;
    }
    return JSON.stringify({
      nameBox: nameBox ? { value: valueOf(nameBox).trim().slice(0, 40) } : null,
      formula: formula ? { text: valueOf(formula).slice(0, 4000) } : null,
      title: title ? valueOf(title).trim().slice(0, 160) : null,
      canAddSheet: !!addSheet,
      sheets: tabs.map(function(t){ return { name: (t.getAttribute('aria-label') || t.textContent || '').trim().slice(0, 80), active: t.getAttribute('aria-selected') === 'true' }; }),
      canvases: document.querySelectorAll('canvas').length,
      live: live,
      domGrid: domGrid,
      focusInBar: !!act && (act === nameBox || act === formula || act === title),
      inputs: nodes.length,
      dialog: [].slice.call(document.querySelectorAll('[role=dialog],[role=alertdialog]')).some(vis)
    });
  } catch (e) { return what === 'info' ? JSON.stringify({ error: String(e && e.message || e) }) : null; }
}`

export interface GridInfo {
  nameBox: { value: string } | null
  formula: { text: string } | null
  title: string | null
  canAddSheet: boolean
  sheets: Array<{ name: string; active: boolean }>
  canvases: number
  live: string[]
  domGrid: string[][] | null
  focusInBar: boolean
  /** How many visible text boxes the probe looked at, and whether a dialog is open: only to say WHY no grid was found. */
  inputs?: number
  dialog?: boolean
  error?: string
}

/** The sentence for "this is not a grid I can drive", saying what was and was not found (a dialog over the editor, a box that shows no cell reference) so the model can act on it. */
export function noGridReason(info: GridInfo): string {
  const found: string[] = []
  if (info.error) found.push(`the page probe failed (${info.error})`)
  else {
    found.push(info.nameBox ? `a cell-reference box (shows "${info.nameBox.value}") was found` : `no cell-reference box was found among ${info.inputs ?? 0} visible text boxes (it is a text box whose value is a cell like A1)`)
    if (info.nameBox && !info.formula && info.canvases === 0 && !info.domGrid) found.push('but no formula bar, canvas or grid cells next to it')
    if (info.dialog) found.push('a dialog is open on the page: close it (act) and try again')
  }
  return `This page has no spreadsheet grid I can drive: ${found.join('; ')}. Take a snapshot; use act for ordinary pages.`
}

const GROUP = 'acira-grid'

export async function probeGrid(api: ProtocolApi): Promise<GridInfo> {
  const r = await api.Runtime.evaluate({ expression: `(${GRID_PROBE})("info")`, returnByValue: true })
  const value = r?.result?.value
  if (typeof value !== 'string') return { nameBox: null, formula: null, title: null, canAddSheet: false, sheets: [], canvases: 0, live: [], domGrid: null, focusInBar: false, error: 'no answer from the page' }
  try {
    return JSON.parse(value) as GridInfo
  } catch {
    return { nameBox: null, formula: null, title: null, canAddSheet: false, sheets: [], canvases: 0, live: [], domGrid: null, focusInBar: false, error: 'unreadable answer' }
  }
}

/** True when the page looks like a grid editor by facts: a cell-reference box, and a formula bar or a canvas or grid cells. */
export function looksLikeGrid(info: GridInfo): boolean {
  return !!info.nameBox && (!!info.formula || info.canvases > 0 || !!info.domGrid)
}

export interface NodeHandle {
  objectId: string
  backendNodeId: number
}

export async function gridNode(api: ProtocolApi, what: 'nameBox' | 'formulaBar' | 'title' | 'addSheet' | `sheetTab:${number}`): Promise<NodeHandle | undefined> {
  const r = await api.Runtime.evaluate({ expression: `(${GRID_PROBE})(${JSON.stringify(what)})`, returnByValue: false, objectGroup: GROUP })
  const objectId = r?.result?.objectId as string | undefined
  if (!objectId || r?.result?.subtype === 'null') return undefined
  const d = await api.DOM.describeNode({ objectId })
  const backendNodeId = d?.node?.backendNodeId as number | undefined
  return typeof backendNodeId === 'number' ? { objectId, backendNodeId } : undefined
}

export function releaseGridNodes(api: ProtocolApi): void {
  void Promise.resolve(api.Runtime.releaseObjectGroup({ objectGroup: GROUP })).catch(() => undefined)
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// operations
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface GridPort {
  api: ProtocolApi
  /** The write gate: consulted before every effect, so Stop takes effect between two keys. */
  gate: WriteGate
  /** BrowserHost.clipboardSession of the shell. Absent = no clipboard route (paste is typed, ranges are read cell by cell). */
  clipboard?: BrowserHost['clipboardSession']
  sleep?: (ms: number) => Promise<void>
}

const PLATFORM_MODIFIER = process.platform === 'darwin' ? 4 : 2
const CHORDS = {
  a: { key: 'a', code: 'KeyA', vk: 65, command: 'selectAll' },
  c: { key: 'c', code: 'KeyC', vk: 67, command: 'copy' },
  v: { key: 'v', code: 'KeyV', vk: 86, command: 'paste' },
} as const

/** Ctrl+A / Ctrl+C / Ctrl+V (Cmd on a Mac) as trusted key events carrying the editing command (the same dispatch as the other tools' select-all). */
export async function chord(api: ProtocolApi, which: keyof typeof CHORDS, gate?: WriteGate): Promise<void> {
  const c = CHORDS[which]
  gate?.()
  await api.Input.dispatchKeyEvent({ type: 'keyDown', key: c.key, code: c.code, modifiers: PLATFORM_MODIFIER, windowsVirtualKeyCode: c.vk, commands: [c.command] })
  await api.Input.dispatchKeyEvent({ type: 'keyUp', key: c.key, code: c.code, modifiers: PLATFORM_MODIFIER, windowsVirtualKeyCode: c.vk })
}

const sleepOf = (port: GridPort) => port.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

const normRef = (s: string): string => s.replace(/\$/g, '').trim().toUpperCase()

/** Goes to a cell or a range through the cell-reference box: focus it, select its text, type the address, Enter. Verified: the box shows that address and the focus is back in the grid. */
export async function gotoRange(port: GridPort, text: string): Promise<{ ok: true } | { ok: false; why: string }> {
  const range = parseRange(text)
  if (!range) return { ok: false, why: `"${text}" is not a cell or range (use B2 or A1:C7)` }
  const box = await gridNode(port.api, 'nameBox')
  if (!box) return { ok: false, why: 'no cell-reference box (Name box) found on this page' }
  port.gate()
  await focusElement(port.api, box.backendNodeId)
  await chord(port.api, 'a', port.gate)
  await typeText(port.api, rangeRef(range), port.gate)
  await pressCombo(port.api, 'Enter', port.gate)
  // a real editor takes a moment to move: poll the box (at most ~1 s) instead of judging the first look
  const wanted = normRef(rangeRef(range))
  let info = await probeGrid(port.api)
  for (let i = 0; i < 8 && (normRef(info.nameBox?.value ?? '') !== wanted || info.focusInBar); i++) {
    await sleepOf(port)(i === 0 ? 120 : 130)
    info = await probeGrid(port.api)
  }
  const shown = normRef(info.nameBox?.value ?? '')
  if (shown !== wanted) return { ok: false, why: `the cell-reference box shows "${shown}" after going to ${wanted}` }
  if (info.focusInBar) return { ok: false, why: 'the focus did not return to the grid after the cell-reference box (nothing was entered)' }
  return { ok: true }
}

export type ReadMethod = 'dom' | 'copy' | 'walk'

export interface ReadResult {
  ok: true
  method: ReadMethod
  /** values = what the cells show (copy / the page's own cells); formulas = the formula bar's text per cell (the walk: a formula is its own text there). */
  shows: ReadShows
  rows: string[][]
  restored?: boolean
  note?: string
}

/** What is in the formula bar for the active cell (the formula itself when the cell holds one), or undefined when the page has none. */
export async function readFormulaBar(port: GridPort): Promise<string | undefined> {
  const info = await probeGrid(port.api)
  return info.formula ? info.formula.text : undefined
}

const WALK_CAP = 60

/** Reads a range cell by cell through the cell-reference box and the formula bar (slow: the fallback when the clipboard is not available). Formulas come back as their formula text. */
async function walkRange(port: GridPort, range: CellRange): Promise<ReadResult | { ok: false; why: string }> {
  const rows: string[][] = []
  const cells = (range.to.row - range.from.row + 1) * (range.to.col - range.from.col + 1)
  if (cells > WALK_CAP) return { ok: false, why: `${cells} cells is too many to read one by one (at most ${WALK_CAP}); the clipboard route is not available here` }
  for (let r = range.from.row; r <= range.to.row; r++) {
    const row: string[] = []
    for (let c = range.from.col; c <= range.to.col; c++) {
      const g = await gotoRange(port, cellRef({ col: c, row: r }))
      if (!g.ok) return g
      row.push((await readFormulaBar(port)) ?? '')
    }
    rows.push(row)
  }
  return { ok: true, method: 'walk', shows: 'formulas', rows, note: 'read one cell at a time through the formula bar: formulas show as formula text' }
}

/** The used range when the clipboard cannot be lent: the width is the first row up to its first empty cell (at most 8 columns), the height the rows whose first or last cell is not empty (at most 60 cells). */
async function usedByWalk(port: GridPort): Promise<CellRange | undefined> {
  const at = async (col: number, row: number): Promise<string | undefined> => {
    const g = await gotoRange(port, cellRef({ col, row }))
    return g.ok ? ((await readFormulaBar(port)) ?? '') : undefined
  }
  let cols = 0
  for (let c = 0; c < 8; c++) {
    const v = await at(c, 0)
    if (v === undefined) return undefined
    if (v.trim() === '') break
    cols = c + 1
  }
  if (cols === 0) return { from: { col: 0, row: 0 }, to: { col: 0, row: 0 } }
  const maxRows = Math.max(1, Math.min(30, Math.floor(WALK_CAP / cols)))
  let rows = 1
  for (let r = 1; r < maxRows; r++) {
    const first = await at(0, r)
    if (first === undefined) return undefined
    const last = cols > 1 && first.trim() === '' ? await at(cols - 1, r) : first
    if (last === undefined) return undefined
    if (first.trim() === '' && last.trim() === '') break
    rows = r + 1
  }
  return { from: { col: 0, row: 0 }, to: { col: cols - 1, row: rows - 1 } }
}

/**
 * The values of a range (or of the whole used range when `range` is 'used'). The route: the grid's own cells when the page has them as elements; the clipboard (select, Ctrl+C: the shell keeps the
 * person's clipboard and puts it back); the cell-by-cell walk as the slow fallback.
 */
export async function readGrid(port: GridPort, range: string | 'used'): Promise<ReadResult | { ok: false; why: string }> {
  const info0 = await probeGrid(port.api)
  if (range !== 'used') {
    const r = parseRange(range)
    if (!r) return { ok: false, why: `"${range}" is not a cell or range (use B2 or A1:C7)` }
  } else if (info0.domGrid && info0.canvases === 0) {
    return { ok: true, method: 'dom', shows: 'values', rows: trimGrid(info0.domGrid) }
  }
  const before = info0.nameBox?.value
  if (port.clipboard) {
    const g = range === 'used' ? await gotoRange(port, 'A1') : await gotoRange(port, range)
    if (!g.ok) return g
    if (range === 'used') await chord(port.api, 'a', port.gate)
    const session = await port.clipboard({ read: true }, async () => {
      await chord(port.api, 'c', port.gate)
      await sleepOf(port)(250)
    })
    if (session.ok && session.text.trim() !== '') {
      if (before && parseCell(before)) await gotoRange(port, before).catch(() => undefined)
      const rows = parseTsv(session.text)
      return { ok: true, method: 'copy', shows: 'values', rows: range === 'used' ? trimGrid(rows) : rows, restored: session.restored }
    }
  }
  let target = range === 'used' ? undefined : parseRange(range)
  let guessed = false
  if (!target && range === 'used') {
    target = await usedByWalk(port)
    guessed = !!target
  }
  if (!target) return { ok: false, why: 'the grid could not be read through the clipboard here (no clipboard route, or the copy gave nothing, and its first row could not be walked); name a range of at most 60 cells to read it cell by cell' }
  const walked = await walkRange(port, target)
  if (walked.ok && before && parseCell(before)) await gotoRange(port, before).catch(() => undefined)
  if (walked.ok && guessed) return { ...walked, note: `the used range was taken from the first row (at most 8 columns) and the first rows of the first and last column (at most ${WALK_CAP} cells): name a range to read more` }
  return walked
}

export type WriteMethod = 'paste' | 'type'

export interface WriteReport {
  method: WriteMethod
  range: string
  cells: number
  verified: boolean
  differs: CellDiff[]
  formulas: string[]
  /** Formula cells whose formula text was read back from the formula bar and matched / did not. */
  formulaBar: Array<{ cell: string; formula: string; ok: boolean }>
  /**
   * How the formula cells were checked. 'value' = a copy of the range: the cell shows a result (evaluated) and the formula bar holds the formula; 'bar' = the formula bar holds the formula as a formula
   * (not as text), but the result it shows could not be read on this route (no clipboard); 'none' = the block has no formula.
   */
  formulaCheck: 'value' | 'bar' | 'none'
  /** How many cells of the block were compared with what the grid shows (all of them, unless `sampled`). */
  checked: number
  /** Only some cells were read back (a big block typed where there is no clipboard route: corners, last row, every formula). */
  sampled: boolean
  clipboardRestored?: boolean
  note?: string
}

const FORMULA_BAR_CHECKS = 6
const SAMPLE_CAP = 20
const norm = (s: string): string => s.replace(/\s+/g, '').toUpperCase()

/** Is the active cell `want` (the cell-reference box shows it, the focus is in the grid)? A short poll: a real editor updates the box a moment after the key. */
async function activeCellIs(port: GridPort, want: Cell): Promise<boolean> {
  const wanted = normRef(cellRef(want))
  for (let i = 0; i < 4; i++) {
    const info = await probeGrid(port.api)
    if (normRef(info.nameBox?.value ?? '') === wanted && !info.focusInBar) return true
    if (i < 3) await sleepOf(port)(35)
  }
  return false
}

/**
 * Typed route, ONE engine step for the whole block: go to the first cell once, then cell + Tab ... and Enter after the last of each row. The next row's first cell is CHECKED (a cheap look at the
 * cell-reference box), not navigated to: an editor that returns to the row's first column after Enter has nothing more to do; one that does not gets the box (as before). A cell holding a tab or a
 * line break cannot be typed (checked for the whole block before the first key).
 */
async function typeBlock(port: GridPort, at: Cell, rows: string[][]): Promise<{ ok: true } | { ok: false; why: string }> {
  for (const row of rows) for (const v of row) if (/[\t\n\r]/.test(v)) return { ok: false, why: 'a cell holds a tab or a line break: only the paste route can write that' }
  let prevTyped = false
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!
    if (row.length === 0) {
      prevTyped = false
      continue
    }
    const first = { col: at.col, row: at.row + r }
    if (!prevTyped || !(await activeCellIs(port, first))) {
      const g = await gotoRange(port, cellRef(first))
      if (!g.ok) return g
    }
    for (let c = 0; c < row.length; c++) {
      const v = row[c]!
      if (v !== '') await typeText(port.api, v, port.gate)
      await pressCombo(port.api, c === row.length - 1 ? 'Enter' : 'Tab', port.gate)
    }
    prevTyped = true
  }
  return { ok: true }
}

/** Which cells of a block are read back when it is too big to read cell by cell: the first row, the last row, the last cell, a middle row's first cell and every formula (at most SAMPLE_CAP). */
export function sampleOf(rows: string[][]): Set<string> {
  const out = new Set<string>()
  const add = (r: number, c: number): void => {
    if (out.size < SAMPLE_CAP && rows[r] && c < rows[r]!.length) out.add(`${r},${c}`)
  }
  const last = rows.length - 1
  for (let c = 0; c < (rows[0]?.length ?? 0) && c < 5; c++) add(0, c)
  for (let c = 0; c < (rows[last]?.length ?? 0) && c < 5; c++) add(last, c)
  add(last, (rows[last]?.length ?? 1) - 1)
  add(Math.floor(last / 2), 0)
  rows.forEach((row, r) => row.forEach((v, c) => v.trim().startsWith('=') && add(r, c)))
  return out
}

/** The cells in `only`, read one by one through the cell-reference box and the formula bar. */
async function readCells(port: GridPort, at: Cell, rows: string[][], only: ReadonlySet<string>): Promise<string[][] | undefined> {
  const out: string[][] = rows.map((r) => r.map(() => ''))
  for (const key of only) {
    const [r, c] = key.split(',').map(Number) as [number, number]
    const g = await gotoRange(port, cellRef({ col: at.col + c, row: at.row + r }))
    if (!g.ok) return undefined
    out[r]![c] = (await readFormulaBar(port)) ?? ''
  }
  return out
}

/**
 * Writes a block of cell texts with its top-left cell at `at`, then reads the range back and reports exactly which cells differ. method 'auto' = paste (one step) when the shell lends the clipboard,
 * typed (one step, whole block) when it does not or when the paste put nothing in. A value starting with "=" is a formula: through a copy it must show as a result (not its own text); through the
 * formula bar (no clipboard) it must be there as a formula (not text marked with an apostrophe) and the report says that its result was not read.
 */
export async function writeGrid(port: GridPort, atRef: string, rows: string[][], method: 'auto' | 'paste' | 'type' = 'auto'): Promise<WriteReport | { ok: false; why: string }> {
  const at = parseCell(atRef)
  if (!at) return { ok: false, why: `"${atRef}" is not a cell (use B2)` }
  if (rows.length === 0 || rows.every((r) => r.length === 0)) return { ok: false, why: 'there is nothing to write' }
  const block = blockRange(at, rows)
  const range = rangeRef(block)
  let used: WriteMethod = 'type'
  let clipboardRestored: boolean | undefined
  let note: string | undefined
  const readBack = async (): Promise<ReadResult | undefined> => {
    const r = await readGrid(port, range)
    return r.ok ? r : undefined
  }
  const tryPaste = method !== 'type' && !!port.clipboard
  if (method === 'paste' && !port.clipboard) return { ok: false, why: 'the shell does not lend the clipboard here: use method "type" or "auto"' }
  let shown: ReadResult | undefined
  let sample: ReadonlySet<string> | undefined
  if (tryPaste) {
    const g = await gotoRange(port, cellRef(at))
    if (!g.ok) return g
    const session = await port.clipboard!({ write: encodeTsv(rows) }, async () => {
      await chord(port.api, 'v', port.gate)
      await sleepOf(port)(300)
    })
    if (!session.ok) note = `paste not used: the clipboard could not be lent (${session.refused}${session.detail ? `: it holds ${session.detail}` : ''}); typed instead`
    else {
      used = 'paste'
      clipboardRestored = session.restored
      shown = await readBack()
      const anything = (shown?.rows ?? []).some((r) => r.some((v) => v.trim() !== ''))
      if (!anything && method === 'auto') {
        note = 'the paste put nothing in: typed instead'
        used = 'type'
        shown = undefined
      }
    }
  }
  if (used === 'type') {
    const typed = await typeBlock(port, at, rows)
    if (!typed.ok) return typed
    shown = await readBack()
    if (!shown) {
      // a block too big to walk cell by cell and no copy route: a sample is read back (the corners, the last row, every formula), and the report says so
      const cells = rows.reduce((n, r) => n + r.length, 0)
      if (cells > WALK_CAP) {
        sample = sampleOf(rows)
        const rowsRead = await readCells(port, at, rows, sample)
        if (rowsRead) shown = { ok: true, method: 'walk', shows: 'formulas', rows: rowsRead }
      }
    }
  }
  if (!shown) return { ok: false, why: 'the block was entered but could not be read back to check it' }
  const compare = (r: ReadResult) => diffGrid(at, rows, r.rows, r.shows, sample)
  let checked = compare(shown)
  if (checked.differs.length > 0) {
    // a real editor may still be applying the paste: one more look after a pause before anything is reported as different
    await sleepOf(port)(700)
    const again = sample ? await readCells(port, at, rows, sample).then((rr) => (rr ? ({ ok: true, method: 'walk', shows: 'formulas', rows: rr } as ReadResult) : undefined)) : await readBack()
    if (again) {
      const second = compare(again)
      if (second.differs.length <= checked.differs.length) {
        checked = second
        shown = again
      }
    }
  }
  const { differs, formulas, same } = checked
  const formulaBar: WriteReport['formulaBar'] = []
  if (shown.shows === 'formulas') {
    // the read-back WAS the formula bar of every cell: it is the formula check (each formula cell holds the formula it was given, as a formula)
    for (const ref of formulas) {
      const cell = parseCell(ref)!
      const r = cell.row - at.row
      const c = cell.col - at.col
      if (sample && !sample.has(`${r},${c}`)) continue
      const want = rows[r]?.[c] ?? ''
      const got = shown.rows[r]?.[c] ?? ''
      formulaBar.push({ cell: ref, formula: got.slice(0, 200), ok: compareFormulaBar(want, got) === 'formula_ok' })
    }
  } else {
    for (const ref of formulas.slice(0, FORMULA_BAR_CHECKS)) {
      const g = await gotoRange(port, ref)
      if (!g.ok) break
      const cell = parseCell(ref)!
      const want = rows[cell.row - at.row]?.[cell.col - at.col] ?? ''
      const got = (await readFormulaBar(port)) ?? ''
      formulaBar.push({ cell: ref, formula: got.slice(0, 200), ok: compareFormulaBar(want, got) === 'formula_ok' })
    }
    for (const f of formulaBar) if (!f.ok && !differs.some((d) => d.cell === f.cell)) differs.push({ cell: f.cell, expected: rows[parseCell(f.cell)!.row - at.row]?.[parseCell(f.cell)!.col - at.col] ?? '', actual: `formula bar shows ${f.formula}`, why: 'differs' })
  }
  const total = rows.reduce((n, r) => n + r.length, 0)
  const formulaCheck: WriteReport['formulaCheck'] = formulas.length === 0 ? 'none' : shown.shows === 'values' ? 'value' : 'bar'
  return {
    method: used,
    range,
    cells: total,
    verified: differs.length === 0 && same > 0,
    differs,
    formulas,
    formulaBar,
    formulaCheck,
    checked: checked.checked,
    sampled: !!sample,
    ...(clipboardRestored === undefined ? {} : { clipboardRestored }),
    ...(note ? { note } : {}),
  }
}

export function isWriteReport(x: WriteReport | { ok: false; why: string }): x is WriteReport {
  return (x as { ok?: boolean }).ok !== false
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// sheet operations
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Renames the file through its title box (focus, select, type, Enter) and reads the box back. */
export async function renameFile(port: GridPort, name: string): Promise<{ ok: true; title: string } | { ok: false; why: string }> {
  const t = await gridNode(port.api, 'title')
  if (!t) return { ok: false, why: 'no title box (Rename) found on this page' }
  port.gate()
  await focusElement(port.api, t.backendNodeId)
  await chord(port.api, 'a', port.gate)
  await typeText(port.api, name, port.gate)
  await pressCombo(port.api, 'Enter', port.gate)
  await sleepOf(port)(300)
  const info = await probeGrid(port.api)
  if ((info.title ?? '').trim() !== name.trim()) return { ok: false, why: `the title box shows "${info.title ?? ''}" instead of "${name}"` }
  return { ok: true, title: info.title ?? name }
}

/** Sorts the rows of a range by one column of it: read, sort, write back, verify (the values only: it refuses a range that holds formulas it can see, and a big one without `valuesOnly`). */
export async function sortGrid(
  port: GridPort,
  range: string,
  by: string,
  order: 'asc' | 'desc',
  header: boolean,
  valuesOnly: boolean,
): Promise<{ ok: true; report: WriteReport; sorted: string[][] } | { ok: false; why: string }> {
  const r = parseRange(range)
  if (!r) return { ok: false, why: `"${range}" is not a range (use A2:C7)` }
  const col = colIndex(by.replace(/[^A-Za-z]/g, '')) - r.from.col
  if (col < 0 || col > r.to.col - r.from.col) return { ok: false, why: `column ${by} is not inside ${range}` }
  const cells = (r.to.row - r.from.row + 1) * (r.to.col - r.from.col + 1)
  if (cells > WALK_CAP && !valuesOnly) return { ok: false, why: `${cells} cells: sorting a big range rewrites its values; pass valuesOnly:true to say that is fine (formulas in it would become values)` }
  if (cells <= WALK_CAP) {
    const walked = await walkRange(port, r)
    if (!walked.ok) return walked
    if (walked.rows.some((row) => row.some((v) => v.trim().startsWith('=')))) return { ok: false, why: 'the range holds formulas: sorting it by rewriting values would destroy them; sort it through the editor\'s own Data menu (Sort range) instead' }
  }
  const read = await readGrid(port, rangeRef(r))
  if (!read.ok) return read
  const rows = read.rows.map((row) => row.slice())
  const head = header ? rows.shift() : undefined
  const key = (row: string[]): { n?: number; s: string } => {
    const v = (row[col] ?? '').trim()
    const n = num(v)
    return { ...(n === undefined ? {} : { n }), s: v.toLowerCase() }
  }
  const sign = order === 'desc' ? -1 : 1
  const body = rows
    .map((row, i) => ({ row, i, k: key(row) }))
    .sort((a, b) => {
      if (a.k.n !== undefined && b.k.n !== undefined && a.k.n !== b.k.n) return (a.k.n - b.k.n) * sign
      if ((a.k.n === undefined) !== (b.k.n === undefined)) return a.k.n === undefined ? 1 : -1
      if (a.k.s !== b.k.s) return (a.k.s < b.k.s ? -1 : 1) * sign
      return a.i - b.i
    })
    .map((x) => x.row)
  const sorted = head ? [head, ...body] : body
  const written = await writeGrid(port, cellRef(r.from), sorted, 'auto')
  if (!isWriteReport(written)) return written
  return { ok: true, report: written, sorted }
}

/** Adds a sheet through the "Add sheet" button (trusted click by the caller's click function) and reports the sheet names after. */
export async function sheetNames(api: ProtocolApi): Promise<Array<{ name: string; active: boolean }>> {
  return (await probeGrid(api)).sheets
}

export function refuse(code: 'invalid_args' | 'element_not_found' | 'blocked_by_policy' | 'internal', message: string): never {
  throw new CdpToolError(code, message)
}
