// SPDX-License-Identifier: AGPL-3.0-only
// Tool-call repair for models that are sloppy with function calling (small local models behind Ollama /
// LM Studio: qwen3, llama3.x, mistral; also the odd cloud slip). Plugged into the AI SDK as `repairToolCall`:
// it runs ONLY when the SDK could not parse a call (unknown tool name, or arguments that are not valid JSON /
// do not match the tool's zod schema), so a well-behaved model never touches this code.
//
// What it fixes (deterministically, no extra model call):
//   name:  case/format variants ("Snapshot", "functions.snapshot", "snapshot()", "tabs-open"), and the
//          BrowserOS/OpenAI-style verbs local models were trained on ("click", "type", "navigate_to", "go_back",
//          "new_tab", "get_page_content", ...) mapped onto Acira's tools (click -> act{kind:'click'} etc.)
//   input: code fences, single quotes, trailing commas, unquoted keys, Python literals, smart quotes, text around
//          the JSON object, double-encoded JSON, a {"name","arguments"} wrapper around the real arguments
//   shape: numeric/boolean strings coerced to the schema's types, enum case, key aliases (element_id -> ref,
//          value -> text, href -> url), unknown keys dropped from strict schemas
// It never invents a required value: if a required field is missing the call is left broken and the SDK returns the
// validation error to the model, which can retry.

import type { LanguageModelV4ToolCall } from '@ai-sdk/provider'
import { inferActKind } from '../tools/batch'

export { inferActKind }

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

export interface RepairInfo {
  from: string
  to: string
  /** What was fixed: 'name' | 'json' | 'shape' | 'kind' (a missing act kind inferred from the other arguments) | 'tool' (the tool's own repairInput). */
  kinds: Array<'name' | 'json' | 'shape' | 'kind' | 'tool'>
}

// ---------------------------------------------------------------------------------------------
// Tool-name normalization
// ---------------------------------------------------------------------------------------------

interface Alias {
  tool: string
  args?: Record<string, unknown>
}

/** Verb -> Acira tool (+ forced args). Only used when the target tool is actually available. */
const ALIASES: Record<string, Alias> = {
  click: { tool: 'act', args: { kind: 'click' } },
  click_element: { tool: 'act', args: { kind: 'click' } },
  left_click: { tool: 'act', args: { kind: 'click' } },
  double_click: { tool: 'act', args: { kind: 'click', clickCount: 2 } },
  type: { tool: 'act', args: { kind: 'type' } },
  type_text: { tool: 'act', args: { kind: 'type' } },
  input_text: { tool: 'act', args: { kind: 'type' } },
  fill: { tool: 'act', args: { kind: 'fill' } },
  fill_field: { tool: 'act', args: { kind: 'fill' } },
  fill_form: { tool: 'act', args: { kind: 'fill' } },
  select: { tool: 'act', args: { kind: 'select' } },
  select_option: { tool: 'act', args: { kind: 'select' } },
  press: { tool: 'act', args: { kind: 'press' } },
  press_key: { tool: 'act', args: { kind: 'press' } },
  key_press: { tool: 'act', args: { kind: 'press' } },
  scroll: { tool: 'act', args: { kind: 'scroll' } },
  scroll_page: { tool: 'act', args: { kind: 'scroll' } },
  hover: { tool: 'act', args: { kind: 'hover' } },
  focus: { tool: 'act', args: { kind: 'focus' } },
  check: { tool: 'act', args: { kind: 'check' } },
  uncheck: { tool: 'act', args: { kind: 'uncheck' } },
  drag: { tool: 'act', args: { kind: 'drag' } },
  navigate_to: { tool: 'navigate', args: { action: 'url' } },
  go_to: { tool: 'navigate', args: { action: 'url' } },
  goto: { tool: 'navigate', args: { action: 'url' } },
  open_url: { tool: 'navigate', args: { action: 'url' } },
  visit: { tool: 'navigate', args: { action: 'url' } },
  browse: { tool: 'navigate', args: { action: 'url' } },
  go_back: { tool: 'navigate', args: { action: 'back' } },
  back: { tool: 'navigate', args: { action: 'back' } },
  go_forward: { tool: 'navigate', args: { action: 'forward' } },
  reload: { tool: 'navigate', args: { action: 'reload' } },
  new_tab: { tool: 'tabs', args: { action: 'open' } },
  open_tab: { tool: 'tabs', args: { action: 'open' } },
  list_tabs: { tool: 'tabs', args: { action: 'list' } },
  get_tabs: { tool: 'tabs', args: { action: 'list' } },
  close_tab: { tool: 'tabs', args: { action: 'close' } },
  switch_tab: { tool: 'tabs', args: { action: 'switch' } },
  take_snapshot: { tool: 'snapshot' },
  page_snapshot: { tool: 'snapshot' },
  get_snapshot: { tool: 'snapshot' },
  accessibility_snapshot: { tool: 'snapshot' },
  get_page_content: { tool: 'read' },
  get_page_text: { tool: 'read' },
  get_text: { tool: 'read' },
  read_page: { tool: 'read' },
  extract_text: { tool: 'read' },
  find: { tool: 'grep' },
  search_page: { tool: 'grep' },
  find_in_page: { tool: 'grep' },
  take_screenshot: { tool: 'screenshot' },
  screen_capture: { tool: 'screenshot' },
  wait_for: { tool: 'wait' },
  wait_for_text: { tool: 'wait', args: { for: 'text' } },
  sleep: { tool: 'wait' },
}

const PREFIX_RE = /^(?:functions?|tools?|default_api|browser|computer|mcp__[a-z0-9-]+__)[._:/]/i

function canon(name: string): string {
  return name
    .trim()
    .replace(/^[`'"<\s]+|[`'">\s]+$/g, '')
    .replace(/\(\s*\)?$/, '')
    .replace(PREFIX_RE, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s.\-:/]+/g, '_')
    .replace(/_+/g, '_')
    .toLowerCase()
}

export interface NormalizedName {
  name: string
  /** Arguments forced by an alias (click -> {kind:'click'}). */
  forcedArgs?: Record<string, unknown>
  changed: boolean
}

/** Maps what the model typed to an available tool name, or undefined if there is no reasonable match. */
export function normalizeToolName(raw: string, available: ReadonlyArray<string>): NormalizedName | undefined {
  if (available.includes(raw)) return { name: raw, changed: false }
  const c = canon(raw)
  const byCanon = new Map(available.map((n) => [canon(n), n]))
  const exact = byCanon.get(c)
  if (exact) return { name: exact, changed: exact !== raw }
  const alias = ALIASES[c]
  if (alias && available.includes(alias.tool)) return { name: alias.tool, forcedArgs: alias.args, changed: true }
  // "tabs_open", "tabs_list": a real tool name followed by an action verb.
  for (const n of available) {
    const prefix = `${canon(n)}_`
    if (c.startsWith(prefix) && c.length > prefix.length) {
      return { name: n, forcedArgs: n === 'tabs' ? { action: c.slice(prefix.length) } : undefined, changed: true }
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------
// JSON repair
// ---------------------------------------------------------------------------------------------

function stripFences(text: string): string {
  const m = text.match(/```(?:json|javascript|js)?\s*([\s\S]*?)```/i)
  return m ? m[1] : text
}

/** First balanced {...} or [...] in the text (string-aware), or the text itself. */
function extractBalanced(text: string): string {
  const start = text.search(/[{[]/)
  if (start < 0) return text
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inStr: string | undefined
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (ch === '\\') i++
      else if (ch === inStr) inStr = undefined
      continue
    }
    if (ch === '"' || ch === "'") inStr = ch
    else if (ch === open) depth++
    else if (ch === close && --depth === 0) return text.slice(start, i + 1)
  }
  // EXEC5b item 2: unbalanced = the output was cut off. It is NEVER closed for the model (a call cut between fields would run with arguments missing): the text is returned as it
  // is, so it does not parse and the call is refused (see isCutOffArguments). hermes-agent agent/turn_tool_validation.py 211-236 refuses the same way.
  return text.slice(start)
}

/**
 * EXEC5b item 2: were these tool-call arguments cut off before they ended? Same test as hermes-agent (agent/turn_tool_validation.py `_truncated`, MIT: arguments that are not valid JSON
 * and whose trimmed text does not end in } or ]), tightened: an open string or an unclosed bracket also counts. A complete object, with or without text around it, is not cut off.
 */
export function isCutOffArguments(input: unknown): boolean {
  if (typeof input !== 'string') return false
  const raw = stripFences(input.trim()).trim()
  if (!raw || isStrictJson(raw)) return false
  const start = raw.search(/[{[]/)
  if (start < 0) return false
  let depth = 0
  let inStr: string | undefined
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]
    if (inStr) {
      if (ch === '\\') i++
      else if (ch === inStr) inStr = undefined
      continue
    }
    if (ch === '"' || ch === "'") inStr = ch
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth <= 0) return false // the first object / list is complete (text may follow it)
    }
  }
  return true // the text ended with a bracket or a string still open
}

/** Thrown from the repair hook for a cut-off call: the SDK turns it into the call's error, whose text is the sentence the model reads. */
export class CutOffCallError extends Error {
  constructor(tool: string) {
    super(
      `The call to "${tool}" was cut off before it finished (its arguments end in the middle), so it was NOT run and nothing happened. Send the whole call again in full, with every argument. If it has a lot of text in it, send less text per call.`,
    )
    this.name = 'CutOffCallError'
  }
}

function lenientJson(text: string): string {
  let t = text
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    // Python/JS literals
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/\bNone\b/g, 'null')
    .replace(/\bundefined\b/g, 'null')
  // NOTE: no comment stripping: "//" appears inside URLs in tool arguments.
  // single-quoted strings -> double-quoted (only when there are no double quotes to confuse it)
  if (!t.includes('"')) t = t.replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_m, inner: string) => JSON.stringify(inner.replace(/\\'/g, "'")))
  // unquoted keys: {tab: "t1"} -> {"tab": "t1"}
  t = t.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*:)/g, '$1"$2"$3')
  // trailing commas
  t = t.replace(/,\s*([}\]])/g, '$1')
  return t
}

/** Best-effort parse of whatever a model put in a tool call's arguments. Returns undefined when hopeless. */
export function parseLooseJson(input: unknown): Json | undefined {
  if (input === undefined || input === null) return {}
  if (typeof input === 'object') return input as Json
  if (typeof input !== 'string') return undefined
  const raw = input.trim()
  if (raw === '' || raw === 'null' || raw === 'undefined') return {}
  const attempts = [raw, extractBalanced(stripFences(raw))]
  for (const a of attempts) {
    for (const candidate of [a, lenientJson(a)]) {
      try {
        let v: unknown = JSON.parse(candidate)
        // double-encoded: "{\"tab\":\"t1\"}"
        for (let i = 0; i < 2 && typeof v === 'string'; i++) {
          try {
            v = JSON.parse(v)
          } catch {
            break
          }
        }
        return v as Json
      } catch {
        // try the next strategy
      }
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------
// Shape repair against a zod (v3/v4) schema
// ---------------------------------------------------------------------------------------------

interface ZodLike {
  safeParse(v: unknown): { success: true; data: unknown } | { success: false; error: { issues: Array<Record<string, any>> } }
  shape?: Record<string, unknown>
  _zod?: { def?: { shape?: Record<string, unknown> } }
}

function isZodLike(s: unknown): s is ZodLike {
  return !!s && typeof (s as ZodLike).safeParse === 'function'
}

function schemaKeys(s: ZodLike): string[] | undefined {
  const shape = s.shape ?? s._zod?.def?.shape
  return shape ? Object.keys(shape) : undefined
}

const KEY_ALIASES: Record<string, string[]> = {
  ref: ['element', 'element_id', 'elementId', 'elementRef', 'element_ref', 'id', 'selector', 'target', 'node', 'node_id'],
  text: ['value', 'content', 'input', 'input_text', 'string', 'query_text'],
  key: ['keys', 'key_name', 'keyName', 'keyboard_key'],
  url: ['href', 'link', 'page', 'address', 'uri', 'website', 'site'],
  pattern: ['query', 'regex', 'search', 'term'],
  tab: ['tab_id', 'tabId', 'page_id', 'pageId'],
  direction: ['dir'],
  amount: ['pixels', 'distance'],
}

function cleanRef(v: unknown): unknown {
  if (typeof v !== 'string') return v
  const m = v.match(/e\d+/)
  return m && /^\W*(?:ref\s*=\s*)?\[?\s*(?:ref\s*=\s*)?e\d+\W*$/i.test(v) ? m[0] : v
}

function getAt(obj: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let cur: any = obj
  for (const k of path) cur = cur?.[k as any]
  return cur
}

function setAt(obj: any, path: ReadonlyArray<PropertyKey>, value: unknown): void {
  let cur = obj
  for (let i = 0; i < path.length - 1; i++) cur = cur?.[path[i] as any]
  if (cur && path.length > 0) cur[path[path.length - 1] as any] = value
}

function coerceScalar(value: unknown, expected: string): unknown {
  if (typeof value === 'string') {
    const s = value.trim()
    if (expected === 'number' || expected === 'int' || expected === 'integer') {
      const n = Number(s)
      return s !== '' && Number.isFinite(n) ? n : value
    }
    if (expected === 'boolean') {
      if (/^(true|yes|1)$/i.test(s)) return true
      if (/^(false|no|0)$/i.test(s)) return false
      return value
    }
    if (expected === 'array') {
      const parsed = parseLooseJson(s)
      return Array.isArray(parsed) ? parsed : [value]
    }
    if (expected === 'object') {
      const parsed = parseLooseJson(s)
      return parsed && typeof parsed === 'object' ? parsed : value
    }
  }
  if (typeof value === 'number' && expected === 'string') return String(value)
  if (typeof value === 'boolean' && expected === 'string') return String(value)
  if (expected === 'array' && value !== undefined && !Array.isArray(value)) return [value]
  return value
}

/** Applies up to a few rounds of fixes driven by the schema's own validation issues. */
export function repairShape(args: Json, schema: unknown, forced?: Record<string, unknown>): { value: Json; changed: boolean } {
  let value: any = args && typeof args === 'object' && !Array.isArray(args) ? { ...(args as object) } : args
  let changed = false

  // {"name":"x","arguments":{...}} wrapper
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const inner = value.arguments ?? value.parameters ?? value.args ?? value.input
    if (inner !== undefined && (typeof value.name === 'string' || typeof value.tool === 'string' || typeof value.function === 'string')) {
      value = parseLooseJson(inner as any) ?? inner
      changed = true
    }
  }
  if (forced && value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(forced)) {
      if (value[k] === undefined) {
        value[k] = v
        changed = true
      }
    }
  }
  if (!isZodLike(schema) || !value || typeof value !== 'object' || Array.isArray(value)) return { value, changed }

  const keys = schemaKeys(schema)
  // Rename aliased keys the schema does not know.
  if (keys) {
    for (const [target, aliases] of Object.entries(KEY_ALIASES)) {
      if (!keys.includes(target) || value[target] !== undefined) continue
      for (const a of aliases) {
        if (value[a] !== undefined && !keys.includes(a)) {
          value[target] = target === 'ref' ? cleanRef(value[a]) : value[a]
          delete value[a]
          changed = true
          break
        }
      }
    }
  }

  for (let round = 0; round < 4; round++) {
    const r = schema.safeParse(value)
    if (r.success) break
    let progressed = false
    for (const issue of r.error.issues) {
      const path = (issue.path ?? []) as PropertyKey[]
      if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
        const target = path.length ? getAt(value, path) : value
        for (const k of issue.keys) if (target && k in target) (delete target[k], (progressed = true))
      } else if (issue.code === 'invalid_type' && typeof issue.expected === 'string') {
        const cur = getAt(value, path)
        const fixed = coerceScalar(cur, issue.expected)
        if (fixed !== cur) (setAt(value, path, fixed), (progressed = true))
        else if (issue.expected === 'object' || cur === null) continue
      } else if ((issue.code === 'invalid_value' || issue.code === 'invalid_enum_value') && Array.isArray(issue.values ?? issue.options)) {
        const options = (issue.values ?? issue.options) as unknown[]
        const cur = getAt(value, path)
        const hit = typeof cur === 'string' ? options.find((o) => typeof o === 'string' && o.toLowerCase() === cur.trim().toLowerCase()) : undefined
        if (hit !== undefined) (setAt(value, path, hit), (progressed = true))
      } else if (issue.code === 'invalid_format' || issue.code === 'too_big' || issue.code === 'too_small') {
        // e.g. ref "[ref=e12]" -> "e12"
        const cur = getAt(value, path)
        const fixed = cleanRef(cur)
        if (fixed !== cur) (setAt(value, path, fixed), (progressed = true))
      }
    }
    if (!progressed) break
    changed = true
  }
  return { value, changed }
}

// ---------------------------------------------------------------------------------------------
// act steps written the wrong way round
// ---------------------------------------------------------------------------------------------

const STEP_TOOLS = ['read', 'grep', 'wait']

/**
 * A small model writes a read/grep/wait step as {kind:"read"} (kind is for act: click, fill, ...) and sometimes puts a stray
 * 'return' inside the step. Turn {kind:"read"} into {tool:"read"}, drop the stray key, infer a missing act kind. Returns the
 * repaired call input, or undefined when nothing changed.
 */
export function fixActSteps(value: unknown): Json | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const v = value as { steps?: unknown }
  if (!Array.isArray(v.steps)) return undefined
  let changed = false
  const steps = v.steps.map((s) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return s
    const step: Record<string, unknown> = { ...(s as object) }
    const k = typeof step.kind === 'string' ? step.kind.toLowerCase() : undefined
    if (k && STEP_TOOLS.includes(k) && step.tool === undefined) {
      step.tool = k
      delete step.kind
      changed = true
    }
    if ('return' in step) {
      delete step.return
      changed = true
    }
    if (step.tool === undefined && step.kind === undefined) {
      const inferred = inferActKind(step)
      if (inferred) {
        step.kind = inferred
        changed = true
      }
    }
    return step
  })
  return changed ? ({ ...(value as object), steps } as Json) : undefined
}

// ---------------------------------------------------------------------------------------------
// The SDK hook
// ---------------------------------------------------------------------------------------------

export interface ToolCallRepairOptions {
  /** D2: tool name -> that tool's own forgiving reader (AciraTool.repairInput); applied after the generic shape repair. */
  toolRepairs?: Record<string, ((input: unknown) => unknown) | undefined>
  /** Called whenever a call was changed (telemetry, tests). */
  onRepair?: (info: RepairInfo) => void
}

type SchemaLookup = (toolName: string) => unknown

/**
 * Builds the `repairToolCall` callback. `tools` is the SDK ToolSet (or any {name -> {inputSchema}} map); the zod
 * schema is read from it for shape repair.
 */
export function createToolCallRepair(tools: Record<string, { inputSchema?: unknown }>, options: ToolCallRepairOptions = {}) {
  const names = Object.keys(tools)
  const schemaOf: SchemaLookup = (n) => tools[n]?.inputSchema

  return async ({ toolCall }: { toolCall: LanguageModelV4ToolCall; [k: string]: unknown }): Promise<LanguageModelV4ToolCall | null> => {
    const kinds: RepairInfo['kinds'] = []
    let name = toolCall.toolName
    let forced: Record<string, unknown> | undefined

    const norm = normalizeToolName(name, names)
    if (!norm) return null // not something we can map: the SDK returns "unknown tool" to the model
    if (norm.changed) {
      name = norm.name
      forced = norm.forcedArgs
      kinds.push('name')
    }

    const parsed = parseLooseJson(toolCall.input)
    if (parsed === undefined) {
      if (isCutOffArguments(toolCall.input)) throw new CutOffCallError(name)
      return null
    }
    if (typeof toolCall.input !== 'string' || JSON.stringify(parsed) !== toolCall.input.trim()) {
      if (typeof toolCall.input === 'string' && !isStrictJson(toolCall.input)) kinds.push('json')
    }

    // the tool's own reader sees the model's JSON FIRST: the generic shape repair deletes keys the closed schema does not know ("content" on a slide), which
    // the reader may want to move instead
    let base: Json = parsed
    const own = options.toolRepairs?.[name]
    if (own) {
      try {
        const mended = own(parsed)
        if (mended !== undefined && mended !== parsed && JSON.stringify(mended) !== JSON.stringify(parsed)) {
          base = mended as Json
          kinds.push('tool')
        }
      } catch {
        /* a reader that throws mends nothing */
      }
    }
    const shaped = repairShape(base, schemaOf(name), forced)
    if (shaped.changed) kinds.push('shape')
    if (name === 'act') {
      const kind = inferActKind(shaped.value)
      if (kind) {
        shaped.value = { ...(shaped.value as object), kind } as Json
        kinds.push('kind')
      }
      const steps = fixActSteps(shaped.value)
      if (steps) {
        shaped.value = steps
        if (!kinds.includes('kind')) kinds.push('kind')
      }
    }
    if (kinds.length === 0) return null

    const repaired: LanguageModelV4ToolCall = { ...toolCall, toolName: name, input: JSON.stringify(shaped.value) }
    options.onRepair?.({ from: toolCall.toolName, to: name, kinds })
    return repaired
  }
}

function isStrictJson(s: string): boolean {
  try {
    JSON.parse(s)
    return true
  } catch {
    return false
  }
}
