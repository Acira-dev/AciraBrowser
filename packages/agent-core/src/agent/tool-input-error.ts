// SPDX-License-Identifier: AGPL-3.0-only
// A tool call the model got wrong (arguments that do not match the schema, a tool that does not exist) is feedback for the model, not a failure of the run (D2 finding:
// a run that recovered still ended "with an error" and the model read the generic "pick another model" text as an infrastructure fault). The text says exactly
// what was wrong, the shape that is expected, and to call again.
//
// Q-AG (hosted-model check, Gemini): the issues were never found (the AI SDK nests them: InvalidToolInputError -> TypeValidationError -> ZodError), so the model
// got the SDK's raw "Type validation failed: Value: {...}" text cut at 240 characters, before the part that says what is wrong, and spent a call guessing.
// Now: one short line per problem in plain words ("items[0]: expected an object, got a string"), and the expected shape of the object that holds the problem,
// written from the tool's own schema ({"text": "...", "status": "pending|in_progress|needs_review|done"}), so any model fixes the call in one retry.

import { InvalidToolInputError, NoSuchToolError, ToolCallRepairError } from 'ai'
import { CutOffCallError, isCutOffArguments } from './repair'

type Issue = { path?: ReadonlyArray<PropertyKey>; message?: string; expected?: string; code?: string; keys?: string[]; values?: unknown[]; options?: unknown[]; input?: unknown }
type Json = Record<string, any>

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** The zod issues, wherever the SDK put them (cause, cause.cause, ...). */
function issuesOf(error: unknown): Issue[] {
  let cur: any = error
  for (let i = 0; i < 4 && cur; i++) {
    if (Array.isArray(cur.issues)) return cur.issues as Issue[]
    cur = cur.cause
  }
  return []
}

/** items[0].text, not items.0.text. */
function pathText(path: ReadonlyArray<PropertyKey> | undefined): string {
  if (!path || path.length === 0) return 'the arguments'
  let s = ''
  for (const p of path) s += typeof p === 'number' ? `[${p}]` : s ? `.${String(p)}` : String(p)
  return s
}

const kindOf = (v: unknown): string => (v === undefined ? 'nothing' : v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : typeof v === 'string' ? 'a string' : typeof v === 'number' ? 'a number' : typeof v === 'boolean' ? 'true/false' : typeof v)
const article = (t: string): string => (t === 'array' ? 'a list' : t === 'object' ? 'an object' : t === 'integer' ? 'a whole number' : /^[aeiou]/.test(t) ? `an ${t}` : `a ${t}`)

function getAt(value: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let cur: any = value
  for (const p of path) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = cur[p as any]
  }
  return cur
}

function describeIssue(i: Issue, input: unknown): string {
  const where = pathText(i.path)
  const got = getAt(input, i.path ?? [])
  switch (i.code) {
    case 'invalid_type':
      return got === undefined && (i.path?.length ?? 0) > 0
        ? `${where}: missing (required, ${article(String(i.expected ?? 'value'))})`
        : `${where}: expected ${article(String(i.expected ?? 'value'))}, got ${kindOf(got)}`
    case 'unrecognized_keys':
      return `${where}: unknown ${i.keys && i.keys.length > 1 ? 'keys' : 'key'} ${(i.keys ?? []).map((k) => `"${k}"`).join(', ')} (remove ${i.keys && i.keys.length > 1 ? 'them' : 'it'})`
    case 'invalid_value':
    case 'invalid_enum_value': {
      const opts = (i.values ?? i.options ?? []).map((v) => JSON.stringify(v)).join(' | ')
      return `${where}: must be one of ${clip(opts, 160)}${got !== undefined ? `, got ${clip(JSON.stringify(got) ?? kindOf(got), 40)}` : ''}`
    }
    case 'invalid_union':
      return `${where}: does not match any allowed form`
    default:
      return `${where}: ${clip(String(i.message ?? 'is invalid'), 120)}`
  }
}

/** A compact example of what a schema node accepts: {"text": "...", "status": "pending|in_progress"}. Optional keys end in "?". */
export function shapeOf(node: Json | undefined, depth = 0): string {
  if (!node || typeof node !== 'object') return '...'
  if (depth > 3) return '...'
  if (Array.isArray(node.enum)) return JSON.stringify(node.enum.slice(0, 8).join('|'))
  if (node.const !== undefined) return JSON.stringify(node.const)
  const union = node.anyOf ?? node.oneOf
  if (Array.isArray(union) && union.length) return shapeOf(union.find((n: Json) => n?.type !== 'null') ?? union[0], depth)
  const type = Array.isArray(node.type) ? node.type.find((t: string) => t !== 'null') : node.type
  switch (type) {
    case 'object': {
      const props = Object.entries((node.properties ?? {}) as Json)
      const req = new Set<string>(node.required ?? [])
      const ordered = [...props.filter(([k]) => req.has(k)), ...props.filter(([k]) => !req.has(k))].slice(0, 8)
      const parts = ordered.map(([k, v]) => `"${k}${req.has(k) ? '' : '?'}": ${shapeOf(v as Json, depth + 1)}`)
      return `{${parts.join(', ')}${props.length > ordered.length ? ', ...' : ''}}`
    }
    case 'array':
      return `[${shapeOf(node.items as Json, depth + 1)}]`
    case 'string':
      return '"..."'
    case 'integer':
    case 'number':
      return '0'
    case 'boolean':
      return 'true'
    default:
      return '...'
  }
}

/** The schema node at `path` (properties / items), or undefined. */
function nodeAt(schema: Json | undefined, path: ReadonlyArray<PropertyKey>): Json | undefined {
  let cur: Json | undefined = schema
  for (const p of path) {
    if (!cur) return undefined
    const union = cur.anyOf ?? cur.oneOf
    if (Array.isArray(union)) cur = union.find((n: Json) => n?.type === (typeof p === 'number' ? 'array' : 'object')) ?? union[0]
    cur = typeof p === 'number' ? cur?.items : cur?.properties?.[String(p)]
  }
  return cur
}

/** "rules[0].element should look like {...}": the object that holds the first problem (or the problem itself when it is an object / list). */
function expectedShape(schema: Json | undefined, issue: Issue | undefined): string {
  if (!schema || !issue) return ''
  const path = (issue.path ?? []) as PropertyKey[]
  const own = nodeAt(schema, path)
  const target = own && (own.type === 'object' || own.type === 'array') ? path : path.slice(0, -1)
  const node = nodeAt(schema, target)
  if (!node) return ''
  const shape = clip(shapeOf(node), 320)
  return target.length === 0 ? ` The arguments look like ${shape}.` : ` ${pathText(target)} looks like ${shape}.`
}

/**
 * The plain-words message for the model. Never throws; never includes more than a few short issues. `schemaFor` (optional) returns the JSON schema a
 * tool's arguments follow, for the expected-shape hint.
 */
export function toolInputProblemText(error: unknown, schemaFor?: (toolName: string) => Json | undefined): string {
  try {
    if (ToolCallRepairError.isInstance(error) && error.cause instanceof CutOffCallError) return error.cause.message // EXEC5b item 2
    if (NoSuchToolError.isInstance(error)) {
      const names = Array.isArray(error.availableTools) ? error.availableTools.slice(0, 40).join(', ') : ''
      return `There is no tool called "${clip(String(error.toolName), 60)}".${names ? ` Use one of: ${names}.` : ''} Call an existing tool.`
    }
    if (InvalidToolInputError.isInstance(error)) {
      const tool = clip(String(error.toolName), 60)
      let input: unknown = error.toolInput
      if (typeof input === 'string') {
        try {
          input = JSON.parse(input)
        } catch {
          /* keep the text */
        }
      }
      // EXEC5b item 2: a call whose arguments ended in the middle was never run; the model sends it again in full
      if (isCutOffArguments(error.toolInput)) {
        return `The call to "${tool}" was cut off before it finished (its arguments end in the middle), so it was NOT run and nothing happened. Send the whole call again in full, with every argument. If it has a lot of text in it, send less text per call.`
      }
      const issues = issuesOf(error)
      if (issues.length === 0) {
        const raw = String(error.message ?? '')
        const what = /JSON|parse/i.test(raw) ? 'the arguments are not valid JSON (send one JSON object)' : 'the arguments did not match the tool'
        let shape = ''
        try {
          shape = expectedShape(schemaFor?.(String(error.toolName)), { path: [] })
        } catch {
          /* no hint */
        }
        return `The call to "${tool}" was rejected before it ran, nothing happened: ${what}.${shape} Fix the arguments and call it again.`
      }
      const lines = issues.slice(0, 4).map((i) => `- ${describeIssue(i, input)}`)
      if (issues.length > 4) lines.push(`- and ${issues.length - 4} more`)
      let shape = ''
      try {
        shape = expectedShape(schemaFor?.(String(error.toolName)), issues[0])
      } catch {
        /* no hint */
      }
      return `The call to "${tool}" was rejected before it ran, nothing happened. Fix ${issues.length === 1 ? 'this' : 'these'} and call it again:\n${lines.join('\n')}${shape ? `\n${shape.trim()}` : ''}`
    }
  } catch {
    // fall through
  }
  return 'That tool call was rejected before it ran, nothing happened. Check the tool name and its arguments and call it again.'
}
