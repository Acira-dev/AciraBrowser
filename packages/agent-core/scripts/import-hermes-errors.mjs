#!/usr/bin/env node
// HERMES-DATA: generates src/providers/hermes-error-data.generated.ts from the Hermes Agent source (MIT, Copyright (c) 2025 Nous Research).
//
//   node scripts/import-hermes-errors.mjs <path to the hermes-agent clone> [--out <file>] [--check]
//
// Reads (never modifies) these files of the clone and copies their data VERBATIM into one TypeScript module:
//   agent/error_classifier.py   the pattern tuples, code sets and regexes of the failure classifier
//   agent/retry_utils.py        the "reset / retry after" grammars and the wait caps
//   agent/tool_guardrails.py    the tool name sets and loop thresholds
//   agent/think_scrubber.py     the reasoning tag names
//   agent/turn_empty_response.py  the inline thinking regex
//   agent/turn_recovery.py      the stream-drop markers
//   agent/model_metadata.py     the output-cap signal groups
// Python tables are read by a small literal evaluator (strings, tuples, sets, dicts, + and * spreads, re.compile); a table the evaluator cannot read is an
// error, never a silent gap. The output is deterministic: no timestamps, tables in a fixed order, source line numbers and the SHA-256 of each source file
// (line ends normalised to LF). With --check the script compares the committed module with what it would write and exits 1 on any difference.
//
// FINGERPRINTS: parts of the source are LOGIC, not data (the verdict functions, the status table). They are ported by hand in
// src/providers/failure-classifier.ts. For each of them this script records a hash of the Python text, so that when the clone changes one of them the
// generated module changes, the freshness test fails, and a person re-reads the hand port.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_OUT = path.join(HERE, '..', 'src', 'providers', 'hermes-error-data.generated.ts')

// ---------------------------------------------------------------------------------------------
// What to extract. category: where the table belongs in the failure taxonomy (see failure-classifier.ts).
// ---------------------------------------------------------------------------------------------
const FILES = {
  classifier: 'agent/error_classifier.py',
  retry: 'agent/retry_utils.py',
  guards: 'agent/tool_guardrails.py',
  think: 'agent/think_scrubber.py',
  empty: 'agent/turn_empty_response.py',
  recovery: 'agent/turn_recovery.py',
  metadata: 'agent/model_metadata.py',
}

/** [file key, python name, category] in output order. */
const TABLES = [
  // context overflow / too large
  ['classifier', '_CONTEXT_OVERFLOW_PATTERNS', 'context_overflow'],
  ['classifier', '_PAYLOAD_TOO_LARGE_PATTERNS', 'context_overflow'],
  ['classifier', '_IMAGE_TOO_LARGE_PATTERNS', 'context_overflow'],
  ['metadata', '_OUTPUT_CAP_SIGNALS', 'context_overflow'],
  ['metadata', '_INPUT_OVERFLOW_SIGNALS', 'context_overflow'],
  ['metadata', '_PARSEABLE_OUTPUT_CAP_SIGNALS', 'context_overflow'],
  // rate limit / quota
  ['classifier', '_RATE_LIMIT_PATTERNS', 'rate_limit'],
  ['classifier', '_RESOURCE_EXHAUSTED_PATTERNS', 'rate_limit'],
  ['classifier', '_USAGE_LIMIT_PATTERNS', 'rate_limit'],
  ['classifier', '_USAGE_LIMIT_TRANSIENT_SIGNALS', 'rate_limit'],
  ['classifier', '_RESET_FIELDS', 'rate_limit'],
  ['classifier', '_RESET_HEADERS', 'rate_limit'],
  // billing
  ['classifier', '_FREE_TIER_REFUSAL_PATTERNS', 'billing'],
  ['classifier', '_BILLING_PATTERNS', 'billing'],
  ['classifier', '_LONG_QUOTA_WINDOW_PATTERNS', 'billing'],
  ['classifier', '_QUOTA_WINDOW_PATTERNS', 'billing'],
  ['classifier', '_ACCOUNT_WALL_PATTERNS', 'billing'],
  ['classifier', '_WALL_WORDS', 'billing'],
  ['classifier', '_403_404_WALL_PATTERNS', 'billing'],
  ['classifier', '_UNVERIFIED_BILLING_PATTERNS', 'billing'],
  ['classifier', '_BILLING_ERROR_CODES', 'billing'],
  // overloaded / capacity
  ['classifier', '_OVERLOADED_PATTERNS', 'overloaded'],
  ['classifier', '_MEMORY_CEILING_PATTERNS', 'overloaded'],
  ['classifier', '_MEMORY_CEILING_ERROR_CODES', 'overloaded'],
  ['classifier', '_403_TRANSIENT_CODES', 'overloaded'],
  // server error
  ['classifier', '_EMPTY_PROVIDER_RESPONSE_PATTERNS', 'server_error'],
  // timeout / connection
  ['classifier', '_TIMEOUT_MESSAGE_PATTERNS', 'timeout_connection'],
  ['classifier', '_CONNECTION_MESSAGE_PATTERNS', 'timeout_connection'],
  ['classifier', '_TRANSPORT_ERROR_TYPES', 'timeout_connection'],
  ['classifier', '_TRANSPORT_TYPE_MARKERS', 'timeout_connection'],
  ['classifier', '_SSL_TRANSIENT_PATTERNS', 'timeout_connection'],
  ['classifier', '_SSL_CERT_VERIFY_PATTERNS', 'timeout_connection'],
  // stream cut
  ['classifier', '_SERVER_DISCONNECT_PATTERNS', 'stream_cut'],
  ['classifier', '_PREMATURE_CLOSE_PATTERNS', 'stream_cut'],
  ['recovery', '_STREAM_DROP_MARKERS', 'stream_cut'],
  // auth / key
  ['classifier', '_AUTH_PATTERNS', 'auth'],
  // content filter / refusal / blocked upstream
  ['classifier', '_CONTENT_POLICY_BLOCKED_PATTERNS', 'content_filter'],
  ['classifier', '_PROMPT_INJECTION_GUARDRAIL_PATTERNS', 'content_filter'],
  ['classifier', '_ACCOUNT_POLICY_BLOCK_PATTERNS', 'content_filter'],
  ['classifier', '_UPSTREAM_BLOCKED_PATTERNS', 'content_filter'],
  // invalid request / schema / parameter
  ['classifier', '_REQUEST_VALIDATION_PATTERNS', 'invalid_request'],
  ['classifier', '_INVALID_MESSAGE_BODY_PATTERNS', 'invalid_request'],
  ['classifier', '_ROLE_ALTERNATION_PATTERNS', 'invalid_request'],
  ['classifier', '_STREAM_RENDER_ERROR_PATTERNS', 'invalid_request'],
  ['classifier', '_IMAGE_CORRUPT_PATTERNS', 'invalid_request'],
  ['classifier', '_MULTIMODAL_TOOL_CONTENT_PATTERNS', 'invalid_request'],
  ['classifier', 'UNSUPPORTED_PARAM_MARKERS', 'invalid_request'],
  ['classifier', '_PARAM_REJECTION_WORDS', 'invalid_request'],
  ['classifier', '_THINKING_MUTATION_WORDS', 'invalid_request'],
  ['classifier', '_REASONING_REQUIRED_MARKERS', 'invalid_request'],
  ['classifier', '_REASONING_LEVEL_REJECTION_MARKERS', 'invalid_request'],
  ['classifier', '_NO_USER_QUERY_SIGNAL', 'invalid_request'],
  ['classifier', '_REASONING_MANDATORY_PATTERN', 'invalid_request'],
  ['classifier', '_SERVER_INJECTED_PARAM_SENDERS', 'invalid_request'],
  // tool-call malformed
  ['classifier', '_MALFORMED_TOOL_ARGS_PATTERNS', 'tool_call_malformed'],
  // model not found / unsupported
  ['classifier', '_MODEL_NOT_FOUND_PATTERNS', 'model_not_found'],
  ['classifier', '_ROUTE_MODEL_REJECTION_PATTERNS', 'model_not_found'],
  ['classifier', '_PROVIDER_POLICY_BLOCKED_PATTERNS', 'model_not_found'],
  ['classifier', '_PROVIDER_CODE_FAMILIES', 'provider_codes'],
  ['classifier', '_PROVIDER_CODE_VERDICTS', 'provider_codes'],
  // tolerant / progress-reset name sets and loop constants
  ['guards', 'IDEMPOTENT_TOOL_NAMES', 'tool_guard'],
  ['guards', 'STALL_GUARD_REPEATABLE_TOOLS', 'tool_guard'],
  ['guards', '_STALL_GUARD_REPEATABLE_SUFFIXES', 'tool_guard'],
  ['guards', 'STALL_GUARD_IDENTICAL_CALL_THRESHOLD', 'tool_guard'],
  ['guards', 'IDENTICAL_RESULT_STUB_MIN_CHARS', 'tool_guard'],
  ['guards', 'FAILURE_TOLERANT_TOOL_NAMES', 'tool_guard'],
  ['guards', 'PROGRESS_RESET_TOOL_NAMES', 'tool_guard'],
  // reasoning tags
  ['think', 'THINK_TAG_NAMES', 'think_tags'],
  // retry / wait caps
  ['retry', 'LIVE_RETRY_WAIT_CAP_S', 'retry_after'],
  ['retry', 'RETRY_AFTER_CAP_S', 'retry_after'],
]

/** Regular expressions (Python re.compile) copied as source + flags. */
const REGEXES = [
  ['classifier', '_BYTE_SIZE_SUBJECT'],
  ['classifier', '_BYTE_SIZE_OVERFLOW'],
  ['classifier', '_TOKEN_COUNT'],
  ['classifier', '_ACCOUNT_GATING_TAIL_RE'],
  ['classifier', '_REASONING_FIELD_TOKEN'],
  ['classifier', '_REASONING_PARAM_REJECTION'],
  ['retry', '_QUOTA_RESET_DELAY_RE'],
  ['retry', '_RESETS_IN_RE'],
  ['retry', '_RETRY_AFTER_SECONDS_RE'],
  ['retry', '_RESETS_IN_SECONDS_FIELD_RE'],
  ['metadata', '_COMPLETION_SPLIT_RE'],
  ['empty', '_INLINE_THINK_RE'],
]

/** Logic ported by hand: [file key, name]. The Python text of each is hashed. */
const FINGERPRINTED = [
  ['classifier', 'classify_api_error'],
  ['classifier', '_provider_special_cases'],
  ['classifier', '_by_error_code'],
  ['classifier', '_by_message'],
  ['classifier', '_by_transport'],
  ['classifier', '_by_status'],
  ['classifier', '_status_403'],
  ['classifier', '_status_404'],
  ['classifier', '_status_429'],
  ['classifier', '_status_5xx'],
  ['classifier', '_classify_402'],
  ['classifier', '_classify_400'],
  ['classifier', '_classify_image_tool_422'],
  ['classifier', '_STATUS_HANDLERS'],
  ['classifier', '_ERROR_CODE_VERDICTS'],
  ['classifier', '_MESSAGE_HEAD_RULES'],
  ['classifier', '_MESSAGE_TAIL_RULES'],
  ['classifier', '_OVERFLOW_AS_5XX_RULES'],
  ['classifier', '_404_RULES'],
  ['classifier', '_400_TAIL_RULES'],
  ['classifier', '_IMAGE_TOOL_RULES'],
  ['classifier', '_has_usage_limit_transient_signal'],
  ['classifier', '_rate_limit_reset_seconds'],
  ['classifier', '_account_gates_model'],
  ['classifier', '_ACCOUNT_GATED_MODEL_RE'],
  ['classifier', 'is_reasoning_field_rejection'],
  ['classifier', 'is_reasoning_level_rejection'],
  ['classifier', 'is_reasoning_required_rejection'],
  ['classifier', '_is_byte_size_limit_message'],
  ['classifier', '_is_server_injected_param_rejection'],
  ['classifier', '_shape_context'],
  ['classifier', '_build_error_msg'],
  ['retry', 'parse_retry_after_seconds'],
  ['retry', 'reset_delay_from_message'],
  ['retry', 'provider_retry_after_seconds'],
  ['retry', 'jittered_backoff'],
  ['metadata', 'parse_available_output_tokens_from_error'],
  ['metadata', 'is_output_cap_error'],
  ['metadata', '_completion_split_budget'],
  ['recovery', 'recover_before_classification'],
  ['recovery', 'recover_after_classification'],
  ['recovery', '_recover_format_errors'],
  ['recovery', '_clamp_to_affordable_budget'],
  ['recovery', 'compute_error_backoff'],
  ['recovery', 'route_classified_error'],
]

// ---------------------------------------------------------------------------------------------
// Python literal tokenizer and evaluator
// ---------------------------------------------------------------------------------------------
function tokenize(src, start) {
  // Tokens from `start` until a newline at depth 0 (statement end). Strings, names, numbers and punctuation; comments are dropped.
  const toks = []
  let i = start
  let depth = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    if (c === '\n') {
      if (depth === 0) break
      i++
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++
      continue
    }
    if (c === '#') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2
      continue
    }
    // string literal (optional r / b / f prefix)
    const pm = /^([rRbBfFuU]{0,2})("""|'''|"|')/.exec(src.slice(i, i + 5))
    if (pm && (pm[1] === '' ? '"\''.includes(c) : true)) {
      const prefix = pm[1].toLowerCase()
      const quote = pm[2]
      let j = i + pm[0].length
      let val = ''
      for (;;) {
        if (j >= n) throw new Error('unterminated string at ' + i)
        if (src.startsWith(quote, j)) break
        if (src[j] === '\\') {
          if (prefix.includes('r')) {
            val += src[j] + (src[j + 1] ?? '')
          } else {
            const e = src[j + 1]
            const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '\n': '' }
            if (e in map) val += map[e]
            else if (e === 'u') {
              val += String.fromCodePoint(parseInt(src.slice(j + 2, j + 6), 16))
              j += 4
            } else val += '\\' + e
          }
          j += 2
          continue
        }
        val += src[j]
        j++
      }
      toks.push({ t: 'str', v: val, raw: prefix.includes('r'), fmt: prefix.includes('f') })
      i = j + quote.length
      continue
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i
      while (j < n && /[A-Za-z0-9_.]/.test(src[j])) j++
      toks.push({ t: 'name', v: src.slice(i, j) })
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i
      while (j < n && /[0-9._]/.test(src[j])) j++
      toks.push({ t: 'num', v: Number(src.slice(i, j).replace(/_/g, '')) })
      i = j
      continue
    }
    if ('([{'.includes(c)) depth++
    if (')]}'.includes(c)) depth--
    if (c === '*' && src[i + 1] === '*') {
      toks.push({ t: 'p', v: '**' })
      i += 2
      continue
    }
    toks.push({ t: 'p', v: c })
    i++
  }
  return toks
}

function makeParser(toks, lookup) {
  let p = 0
  const peek = () => toks[p]
  const next = () => toks[p++]
  const isP = (v) => toks[p] && toks[p].t === 'p' && toks[p].v === v
  function expr() {
    let left = term()
    while (isP('+')) {
      next()
      const right = term()
      left = add(left, right)
    }
    return left
  }
  function add(a, b) {
    if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b]
    if (typeof a === 'string' && typeof b === 'string') return a + b
    throw new Error('cannot add ' + typeof a + ' and ' + typeof b)
  }
  function term() {
    const t = peek()
    if (!t) throw new Error('unexpected end')
    if (t.t === 'str') {
      let s = ''
      while (peek() && peek().t === 'str') {
        const x = next()
        if (x.fmt) throw new Error('f-string not supported')
        s += x.v
      }
      return s
    }
    if (t.t === 'num') return next().v
    if (t.t === 'name') {
      next()
      if (t.v === 'True') return true
      if (t.v === 'False') return false
      if (t.v === 'None') return null
      if (isP('(')) return call(t.v)
      const known = lookup(t.v)
      if (known !== undefined) return known
      return { sym: t.v }
    }
    if (isP('(')) {
      next()
      const items = seq(')')
      return items.tuple ? items.items : items.items.length === 1 && !items.comma ? items.items[0] : items.items
    }
    if (isP('[')) {
      next()
      return seq(']').items
    }
    if (isP('{')) {
      next()
      return braces()
    }
    throw new Error('unexpected token ' + JSON.stringify(t))
  }
  function seq(close) {
    const items = []
    let comma = false
    while (!isP(close)) {
      if (isP('*')) {
        next()
        const v = term()
        if (!Array.isArray(v)) throw new Error('spread of a non-sequence')
        items.push(...v)
      } else items.push(expr())
      if (isP(',')) {
        next()
        comma = true
      }
    }
    next()
    return { items, comma, tuple: comma }
  }
  function braces() {
    // set literal or dict literal
    if (isP('}')) {
      next()
      return {}
    }
    const first = expr()
    if (isP(':')) {
      const out = {}
      next()
      out[String(first)] = expr()
      while (isP(',')) {
        next()
        if (isP('}')) break
        const k = expr()
        if (!isP(':')) throw new Error('mixed dict')
        next()
        out[String(k)] = expr()
      }
      if (!isP('}')) throw new Error('dict not closed')
      next()
      return out
    }
    const items = [first]
    while (isP(',')) {
      next()
      if (isP('}')) break
      items.push(expr())
    }
    if (!isP('}')) throw new Error('set not closed')
    next()
    return items
  }
  function call(name) {
    next() // (
    if (name === 'frozenset' || name === 'tuple' || name === 'set') {
      const v = isP(')') ? [] : expr()
      if (!isP(')')) throw new Error(name + ' with more than one argument')
      next()
      return v
    }
    if (name === 're.compile') {
      const args = []
      let flags = ''
      while (!isP(')')) {
        if (peek().t === 'name' && peek().v.startsWith('re.') && peek().v !== 're.compile') {
          const f = next().v
          flags += f === 're.IGNORECASE' ? 'i' : f === 're.DOTALL' ? 's' : f === 're.MULTILINE' ? 'm' : ''
        } else if (isP('|')) next()
        else args.push(expr())
        if (isP(',')) next()
      }
      next()
      return { regex: String(args[0]), flags }
    }
    throw new Error('unsupported call ' + name)
  }
  return { expr, done: () => p >= toks.length, at: () => p }
}

function findStatement(src, name) {
  const re = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?::[^=\\n]+)?=\\s*', 'm')
  const m = re.exec(src)
  if (!m) return null
  return { start: m.index + m[0].length, line: src.slice(0, m.index).split('\n').length }
}

function evalStatement(src, name, lookup) {
  const st = findStatement(src, name)
  if (!st) throw new Error('not found: ' + name)
  const toks = tokenize(src, st.start)
  const parser = makeParser(toks, lookup)
  const value = parser.expr()
  if (!parser.done()) throw new Error('trailing tokens in ' + name)
  return { value, line: st.line }
}

/** Lazy name resolution inside one source file: a name that is a plain assignment is evaluated (once); verdict helpers (_V_*) and dotted names stay symbolic. */
function makeLookup(src) {
  const memo = new Map()
  const lookup = (name) => {
    if (memo.has(name)) return memo.get(name)
    if (name.startsWith('_V_') || name.includes('.') || name === '_R' || !findStatement(src, name)) return undefined
    memo.set(name, undefined)
    const v = evalStatement(src, name, lookup).value
    memo.set(name, v)
    return v
  }
  return lookup
}

/** Python text of a def / class / assignment, from its first line to the line before the next top-level statement. */
function blockText(src, name) {
  const lines = src.split('\n')
  const re = new RegExp('^(?:def |class |async def )?' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b')
  let a = -1
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) { a = i; break }
  if (a < 0) throw new Error('fingerprint target not found: ' + name)
  let b = lines.length
  for (let i = a + 1; i < lines.length; i++) {
    const l = lines[i]
    if (l.length && !/^[\s#)\]}]/.test(l) && !l.startsWith('"""')) { b = i; break }
  }
  return { text: lines.slice(a, b).join('\n').replace(/\s+$/, ''), line: a + 1 }
}

// ---------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------
const sha = (s) => createHash('sha256').update(s).digest('hex')

function tsValue(v, indent = '') {
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (v === null) return 'null'
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === 'string' || typeof x === 'number')) {
      const body = v.map((x) => tsValue(x)).join(', ')
      if (body.length + indent.length < 110) return `[${body}]`
      return `[\n${v.map((x) => `${indent}  ${tsValue(x)},`).join('\n')}\n${indent}]`
    }
    return `[\n${v.map((x) => `${indent}  ${tsValue(x, indent + '  ')},`).join('\n')}\n${indent}]`
  }
  if (v && typeof v === 'object') {
    if ('sym' in v) return JSON.stringify('@' + v.sym)
    const keys = Object.keys(v)
    return `{\n${keys.map((k) => `${indent}  ${JSON.stringify(k)}: ${tsValue(v[k], indent + '  ')},`).join('\n')}\n${indent}}`
  }
  throw new Error('cannot print ' + typeof v)
}

export function generate(cloneDir) {
  const read = {}
  const hashes = []
  for (const [key, rel] of Object.entries(FILES)) {
    const p = path.join(cloneDir, rel)
    if (!existsSync(p)) throw new Error('missing source file: ' + p)
    const text = readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
    read[key] = text
    hashes.push([rel, sha(text), text.split('\n').length])
  }
  let commit = 'unknown'
  try {
    commit = execFileSync('git', ['-C', cloneDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    try {
      const head = readFileSync(path.join(cloneDir, '.git', 'HEAD'), 'utf8').trim()
      commit = head.startsWith('ref:') ? readFileSync(path.join(cloneDir, '.git', head.slice(5).trim()), 'utf8').trim() : head
    } catch {
      /* stays unknown */
    }
  }

  // one environment per file: names defined earlier resolve in later tables
  const lookups = Object.fromEntries(Object.entries(read).map(([k, v]) => [k, makeLookup(v)]))
  const out = []
  const counts = []
  for (const [fk, name, category] of TABLES) {
    let res
    try {
      res = evalStatement(read[fk], name, lookups[fk])
    } catch (e) {
      throw new Error(`table ${name}: ${e.message}`)
    }
    let value = res.value
    // a set / frozenset is sorted for determinism; tuples keep Python order
    const isSet = /frozenset\(|=\s*\{/.test(read[fk].slice(findStatement(read[fk], name).start, findStatement(read[fk], name).start + 40))
    if (isSet && Array.isArray(value)) value = [...new Set(value)].sort()
    out.push({ fk, name, category, value, line: res.line, kind: Array.isArray(value) ? 'list' : typeof value === 'object' ? 'dict' : typeof value })
    counts.push([name, category, Array.isArray(value) ? value.length : typeof value === 'object' && value ? Object.keys(value).length : 1])
  }
  const regexOut = []
  for (const [fk, name] of REGEXES) {
    const r = evalStatement(read[fk], name, lookups[fk])
    if (!r.value || typeof r.value.regex !== 'string') throw new Error('not a regex: ' + name)
    regexOut.push({ fk, name, source: r.value.regex, flags: r.value.flags, line: r.line })
  }
  const prints = FINGERPRINTED.map(([fk, name]) => {
    const b = blockText(read[fk], name)
    return { fk, name, line: b.line, hash: sha(b.text).slice(0, 16) }
  })

  const files = FILES
  const L = []
  L.push('// SPDX-License-Identifier: MIT')
  L.push('// GENERATED: do not edit by hand. Regenerate with `node scripts/import-hermes-errors.mjs <path to the hermes-agent clone>`; test/providers/hermes-error-data.test.ts fails if this file differs from what the script writes.')
  L.push('//')
  L.push('// Source project: Hermes Agent, https://github.com/NousResearch/hermes-agent, MIT License, Copyright (c) 2025 Nous Research.')
  L.push(`// Source commit: ${commit}`)
  L.push('// Original files (LF-normalised SHA-256, line count):')
  for (const [rel, h, n] of hashes) L.push(`//   ${rel}  ${h}  ${n} lines`)
  L.push('// The tables below are the original Python tables, verbatim (strings are lower-case substrings the classifier looks for in the error text).')
  L.push('// Product code reads them only through src/providers/failure-classifier.ts; the provider names inside them are data, not logic.')
  L.push('')
  L.push('export interface HermesTable {')
  L.push('  /** The Python name in the original file. */')
  L.push('  readonly name: string')
  L.push('  /** Where the table belongs in the failure taxonomy. */')
  L.push('  readonly category: string')
  L.push('  readonly file: string')
  L.push('  readonly line: number')
  L.push('}')
  L.push('')
  L.push('export const HERMES_SOURCE = {')
  L.push(`  project: 'hermes-agent',`)
  L.push(`  license: 'MIT',`)
  L.push(`  commit: ${JSON.stringify(commit)},`)
  L.push(`  files: ${tsValue(Object.fromEntries(hashes.map(([rel, h]) => [rel, h])), '  ')},`)
  L.push('} as const')
  L.push('')
  const exportName = (n) => 'H' + n.replace(/^_+/, '_').replace(/^_/, '')
  const names = []
  for (const t of out) {
    const ex = exportName(t.name)
    names.push([ex, t])
    const v = t.value
    const typed = Array.isArray(v) && v.some((x) => Array.isArray(x)) ? 'ReadonlyArray<ReadonlyArray<string>>' : Array.isArray(v) ? (v.every((x) => typeof x === 'string') ? 'readonly string[]' : 'readonly (string | number)[]') : typeof v === 'object' ? 'Readonly<Record<string, unknown>>' : typeof v === 'number' ? 'number' : 'string'
    L.push(`/** ${fkLabel(t.fk)}:${t.line} ${t.name} [${t.category}] */`)
    L.push(`export const ${ex}: ${typed} = ${tsValue(v)}`)
    L.push('')
  }
  L.push('/** Regular expressions of the original (Python `re` syntax, which JavaScript reads the same for these patterns). */')
  L.push('export const HERMES_REGEXES: Readonly<Record<string, { readonly source: string; readonly flags: string; readonly file: string; readonly line: number }>> = {')
  for (const r of regexOut) L.push(`  ${JSON.stringify(r.name)}: { source: ${JSON.stringify(r.source)}, flags: ${JSON.stringify(r.flags)}, file: ${JSON.stringify(files[r.fk])}, line: ${r.line} },`)
  L.push('}')
  L.push('')
  L.push('/** Every table above: name, category, original file and line. */')
  L.push('export const HERMES_TABLES: readonly HermesTable[] = [')
  for (const [, t] of names) L.push(`  { name: ${JSON.stringify(t.name)}, category: ${JSON.stringify(t.category)}, file: ${JSON.stringify(files[t.fk])}, line: ${t.line} },`)
  L.push(']')
  L.push('')
  L.push('/** Number of entries per table (patterns in a list, keys in a dict); a drift in the clone shows here and in the test. */')
  L.push('export const HERMES_TABLE_SIZES: Readonly<Record<string, number>> = {')
  for (const [name, , n] of counts) L.push(`  ${JSON.stringify(name)}: ${n},`)
  L.push('}')
  L.push('')
  L.push('/** SHA-256 (first 16 hex) of the original Python text of each part that failure-classifier.ts ports BY HAND. If one changes, regenerate and re-read the hand port. */')
  L.push('export const HERMES_PORTED_FINGERPRINTS: Readonly<Record<string, { readonly file: string; readonly line: number; readonly hash: string }>> = {')
  for (const f of prints) L.push(`  ${JSON.stringify(f.name)}: { file: ${JSON.stringify(files[f.fk])}, line: ${f.line}, hash: ${JSON.stringify(f.hash)} },`)
  L.push('}')
  L.push('')
  return L.join('\n')
}

function fkLabel(fk) {
  return FILES[fk]
}

// ---------------------------------------------------------------------------------------------
function main(argv) {
  const args = argv.slice(2)
  const clone = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--out')
  const outIdx = args.indexOf('--out')
  const out = outIdx >= 0 ? args[outIdx + 1] : DEFAULT_OUT
  if (!clone) {
    console.error('usage: node scripts/import-hermes-errors.mjs <hermes-agent clone> [--out file] [--check]')
    process.exit(2)
  }
  const text = generate(path.resolve(clone))
  if (args.includes('--check')) {
    const have = existsSync(out) ? readFileSync(out, 'utf8').replace(/\r\n/g, '\n') : ''
    if (have !== text) {
      console.error('hermes-error-data.generated.ts differs from what the script generates from the clone')
      process.exit(1)
    }
    console.log('up to date')
    return
  }
  writeFileSync(out, text)
  console.log('wrote ' + out)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv)
