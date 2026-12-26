// SPDX-License-Identifier: AGPL-3.0-only
// D2: a forgiving reader for the create_file arguments a small model writes. Campaign FIL-1 (an 8B local model): it invented slide layouts ("title_and_content",
// "title"), wrote a slide's text as "content": "...", put "slides" next to "spec", gave a column the type "weight", and then repeated the same rejected call for
// twenty steps without ever reading the list of valid values. Every one of those has exactly one sensible reading, so the call is mended instead of refused:
// a pure, deterministic function from the model's JSON to the JSON the closed schema accepts (nothing is invented: only renamed, moved or wrapped).
// Used twice: as the tool's `repairInput` (a call the model-facing schema rejected is repaired and validated again) and at the start of parseFileSpec.

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

/** Layout names models invent -> the real layout. */
const LAYOUT_ALIASES: Record<string, string> = {
  title_and_content: 'bullets',
  title_content: 'bullets',
  title_and_bullets: 'bullets',
  title_bullets: 'bullets',
  content: 'bullets',
  text: 'bullets',
  default: 'bullets',
  bullet: 'bullets',
  bullet_points: 'bullets',
  bullet_list: 'bullets',
  list: 'bullets',
  summary: 'bullets',
  overview: 'bullets',
  agenda: 'bullets',
  conclusion: 'closing',
  thank_you: 'closing',
  thanks: 'closing',
  end: 'closing',
  closing_slide: 'closing',
  title: 'section',
  title_slide: 'section',
  cover: 'section',
  section_header: 'section',
  section_title: 'section',
  divider: 'section',
  two_columns: 'two_column',
  two_content: 'two_column',
  comparison: 'two_column',
  side_by_side: 'two_column',
  table_slide: 'table',
  data_table: 'table',
  chart_slide: 'chart',
  graph: 'chart',
  bar_chart: 'chart',
  numbers: 'big_numbers',
  stats: 'big_numbers',
  statistics: 'big_numbers',
  kpis: 'big_numbers',
  picture: 'image',
  photo: 'image',
  screenshot: 'image',
}

/** Column type names models invent -> the real type (xlsx). */
const COLUMN_TYPE_ALIASES: Record<string, string> = {
  string: 'text',
  str: 'text',
  label: 'text',
  category: 'text',
  name: 'text',
  int: 'integer',
  count: 'integer',
  float: 'number',
  decimal: 'number',
  double: 'number',
  numeric: 'number',
  weight: 'number',
  hours: 'number',
  rating: 'number',
  score: 'number',
  size: 'number',
  money: 'currency',
  price: 'currency',
  usd: 'currency',
  dollars: 'currency',
  percentage: 'percent',
  pct: 'percent',
  link: 'url',
  timestamp: 'datetime',
}

const VALID_LAYOUTS = new Set(['bullets', 'two_column', 'chart', 'table', 'big_numbers', 'cards', 'image', 'section', 'closing'])
const AGGREGATES = new Set(['sum', 'average', 'min', 'max', 'count'])
const AGGREGATE_ALIASES: Record<string, string> = { avg: 'average', mean: 'average', total: 'sum', add: 'sum', minimum: 'min', maximum: 'max' }
const VALID_COLUMN_TYPES = new Set(['text', 'number', 'integer', 'currency', 'percent', 'date', 'datetime', 'url'])

const norm = (s: string): string => s.trim().toLowerCase().replace(/[\s-]+/g, '_')

const BODY_KEYS = ['content', 'text', 'body', 'description', 'details', 'points', 'items']

function asBullets(v: unknown): string[] | undefined {
  if (Array.isArray(v)) {
    const out = v.map((x) => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : isObj(x) && typeof x.text === 'string' ? x.text : '')).filter((x) => x.trim())
    return out.length > 0 ? out : undefined
  }
  if (typeof v === 'string' && v.trim()) {
    const parts = v
      .split(/\r?\n|(?<=[.!?])\s+(?=[A-Z0-9])/)
      .map((s) => s.replace(/^\s*[-*•]\s*/, '').trim())
      .filter(Boolean)
    return parts.length > 0 ? parts.slice(0, 8) : undefined
  }
  return undefined
}

function mendSlide(s: unknown): unknown {
  if (!isObj(s)) return s
  const out: Obj = { ...s }
  if (typeof out.layout === 'string') {
    const key = norm(out.layout)
    out.layout = LAYOUT_ALIASES[key] ?? key
  }
  // a layout that is still not one of ours ("agenda_with_icons"): read from what the slide holds, like a slide with no layout at all
  if (typeof out.layout !== 'string' || !VALID_LAYOUTS.has(out.layout)) delete out.layout
  if (out.layout === undefined) out.layout = out.table ? 'table' : out.chart ? 'chart' : out.stats ? 'big_numbers' : out.cards ? 'cards' : out.left || out.right ? 'two_column' : 'bullets'
  if (out.layout === 'bullets' || out.layout === 'closing') {
    if (out.bullets === undefined || typeof out.bullets === 'string') {
      const own = asBullets(out.bullets)
      const body = BODY_KEYS.map((k) => asBullets(out[k])).find((b) => b !== undefined)
      const merged = own ?? body
      if (merged) out.bullets = merged
      else if (out.layout === 'bullets') out.layout = 'section' // a slide with only a title is a divider
    }
  }
  for (const k of BODY_KEYS) delete out[k]
  if (isObj(out.table) && Array.isArray(out.table.rows)) out.table = { ...out.table, rows: (out.table.rows as unknown[]).map((r) => (Array.isArray(r) ? r : [String(r)])) }
  return out
}

function mendSheet(sh: unknown): unknown {
  if (!isObj(sh)) return sh
  const out: Obj = { ...sh }
  if (Array.isArray(out.columns)) {
    out.columns = out.columns.map((c) => {
      if (typeof c === 'string') return { header: c }
      if (!isObj(c)) return c
      const col: Obj = { ...c }
      if (typeof col.type === 'string') {
        const key = norm(col.type)
        const real = COLUMN_TYPE_ALIASES[key] ?? key
        // a type that is still unknown ("duration") is dropped: the column's type is then read from its values
        if (VALID_COLUMN_TYPES.has(real)) col.type = real
        else delete col.type
      }
      // a currency that is not a 3-letter code ("kg", "$", "hours") and a total that is not one of the five are dropped, not refused (run 12: the same rejected call three times)
      if (col.currency !== undefined && !(typeof col.currency === 'string' && /^[A-Za-z]{3}$/.test(col.currency))) {
        delete col.currency
        // "type":"currency","currency":"kg" is a unit, not money (run 15: a weight column that would have shown as $1.24): the column is read from its values instead
        if (col.type === 'currency') delete col.type
      }
      if (col.total !== undefined) {
        const key = typeof col.total === 'string' ? norm(col.total) : ''
        const real = AGGREGATE_ALIASES[key] ?? key
        if (AGGREGATES.has(real)) col.total = real
        else delete col.total
      }
      if (col.decimals !== undefined && !(typeof col.decimals === 'number' && Number.isInteger(col.decimals) && col.decimals >= 0 && col.decimals <= 6)) delete col.decimals
      if (col.header === undefined && typeof col.name === 'string') col.header = col.name
      if (col.header === undefined && typeof col.title === 'string') col.header = col.title
      delete col.name
      delete col.title
      return col
    })
  }
  return out
}

const SPEC_KEYS = ['markdown', 'blocks', 'slides', 'sheets', 'columns', 'rows', 'sources', 'subtitle', 'theme', 'page', 'cover']

/**
 * The same call, mended; the same object when nothing needed mending (so a caller can tell). Never throws, never touches values: it renames, moves and wraps.
 */
export function mendFileInput(input: unknown): unknown {
  if (!isObj(input)) return input
  let changed = false
  const out: Obj = { ...input }
  // the spec's keys written next to "spec" ({"format":"pptx","title":"x","slides":[...]}) are moved into it
  if (out.spec === undefined || !isObj(out.spec)) {
    const spec: Obj = isObj(out.spec) ? { ...out.spec } : {}
    for (const k of SPEC_KEYS) {
      if (out[k] !== undefined) {
        spec[k] = out[k]
        delete out[k]
        changed = true
      }
    }
    if (typeof out.spec === 'string') {
      // a spec written as a JSON string
      try {
        const parsed: unknown = JSON.parse(out.spec)
        if (isObj(parsed)) Object.assign(spec, parsed)
      } catch {
        /* leave it: the closed schema reports it */
      }
    }
    if (Object.keys(spec).length > 0) {
      out.spec = spec
      changed = true
    }
  }
  if (typeof out.format === 'string') {
    const f = norm(out.format).replace(/^\./, '')
    const alias: Record<string, string> = { word: 'docx', doc: 'docx', powerpoint: 'pptx', ppt: 'pptx', slides: 'pptx', deck: 'pptx', presentation: 'pptx', excel: 'xlsx', xls: 'xlsx', spreadsheet: 'xlsx', markdown: 'md', text: 'md' }
    const real = alias[f] ?? f
    if (real !== out.format) {
      out.format = real
      changed = true
    }
  }
  if (isObj(out.spec)) {
    const spec: Obj = { ...out.spec }
    if (Array.isArray(spec.slides)) {
      const mended = spec.slides.map(mendSlide)
      if (JSON.stringify(mended) !== JSON.stringify(spec.slides)) {
        spec.slides = mended
        changed = true
      }
    }
    if (Array.isArray(spec.sheets)) {
      const mended = spec.sheets.map(mendSheet)
      if (JSON.stringify(mended) !== JSON.stringify(spec.sheets)) {
        spec.sheets = mended
        changed = true
      }
    }
    // a title written inside spec stays there (the schema allows it); a top-level one wins in parseFileSpec
    if (changed) out.spec = spec
  }
  return changed ? out : input
}
