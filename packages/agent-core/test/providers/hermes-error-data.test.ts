// SPDX-License-Identifier: AGPL-3.0-or-later
// HERMES-DATA: the generated Hermes error data (src/providers/hermes-error-data.generated.ts) is exactly what scripts/import-hermes-errors.mjs writes from the clone of the original,
// carries every table the classifier needs, holds nothing key-shaped, and the name sets / tag list match what the runtime uses.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { importScript } from '../script-loader'
import { describe, expect, it } from 'vitest'
import * as H from '../../src/providers/hermes-error-data.generated'
import { stripThinkBlocks } from '../../src/runtime/turn-shape'

function findClone(): string | undefined {
  const env = process.env.HERMES_CLONE
  if (env && existsSync(path.join(env, 'agent', 'error_classifier.py'))) return env
  let dir = process.cwd()
  for (let i = 0; i < 8; i++) {
    const p = path.join(dir, '.scratch', 'references', 'hermes-agent')
    if (existsSync(path.join(p, 'agent', 'error_classifier.py'))) return p
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return undefined
}

const GENERATED = path.join(__dirname, '..', '..', 'src', 'providers', 'hermes-error-data.generated.ts')
const clone = findClone()

describe('the generated module is what the script writes from the clone', () => {
  it.skipIf(!clone)('is byte-for-byte what `import-hermes-errors.mjs` generates (run the script again if this fails)', async () => {
    const mod = await importScript<{ generate(dir: string): string }>(path.join(__dirname, '..', '..', 'scripts', 'import-hermes-errors.mjs')) // RULED 13 Dec 2026 (REDS3): loaded without the shebang line (CRLF checkouts)
    const fresh = mod.generate(clone!)
    const committed = readFileSync(GENERATED, 'utf8').replace(/\r\n/g, '\n')
    expect(committed === fresh).toBe(true)
  })

  it('is deterministic: generating twice gives the same text', async () => {
    if (!clone) return
    const mod = await importScript<{ generate(dir: string): string }>(path.join(__dirname, '..', '..', 'scripts', 'import-hermes-errors.mjs')) // RULED 13 Dec 2026 (REDS3): loaded without the shebang line (CRLF checkouts)
    expect(mod.generate(clone)).toBe(mod.generate(clone))
  })

  it('names its source, commit, licence and the do-not-edit rule in the header', () => {
    const head = readFileSync(GENERATED, 'utf8').split('\n').slice(0, 20).join('\n')
    expect(head).toMatch(/GENERATED: do not edit by hand/)
    expect(head).toMatch(/Source commit: [0-9a-f]{40}/)
    expect(head).toMatch(/MIT License, Copyright \(c\) 2025 Nous Research/)
    expect(head).toMatch(/agent\/error_classifier\.py {2}[0-9a-f]{64} {2}\d+ lines/)
    expect(head).not.toMatch(/20\d\d-\d\d-\d\d[T ]\d\d:/) // no timestamp
    expect(H.HERMES_SOURCE.commit).toMatch(/^[0-9a-f]{40}$/)
  })
})

describe('the tables', () => {
  const byCategory = new Map<string, string[]>()
  for (const t of H.HERMES_TABLES) byCategory.set(t.category, [...(byCategory.get(t.category) ?? []), t.name])

  it.each([
    'context_overflow',
    'rate_limit',
    'overloaded',
    'server_error',
    'timeout_connection',
    'auth',
    'billing',
    'content_filter',
    'invalid_request',
    'tool_call_malformed',
    'model_not_found',
    'stream_cut',
  ])('has at least one table for %s', (category) => {
    expect((byCategory.get(category) ?? []).length).toBeGreaterThan(0)
  })

  it('has the sizes of the original (Hermes at this commit): overflow 29, rate limit 18, overloaded 15, billing 26, auth 12, timeouts 6, connection 14, malformed tool call 9', () => {
    expect(H.HCONTEXT_OVERFLOW_PATTERNS).toHaveLength(29)
    expect(H.HRATE_LIMIT_PATTERNS).toHaveLength(18)
    expect(H.HOVERLOADED_PATTERNS).toHaveLength(15)
    expect(H.HBILLING_PATTERNS).toHaveLength(26)
    expect(H.HAUTH_PATTERNS).toHaveLength(12)
    expect(H.HTIMEOUT_MESSAGE_PATTERNS).toHaveLength(6)
    expect(H.HCONNECTION_MESSAGE_PATTERNS).toHaveLength(14)
    expect(H.HMALFORMED_TOOL_ARGS_PATTERNS).toHaveLength(9)
    expect(H.HMODEL_NOT_FOUND_PATTERNS).toHaveLength(11)
    expect(H.HCONTENT_POLICY_BLOCKED_PATTERNS).toHaveLength(13)
    expect(H.HSERVER_DISCONNECT_PATTERNS).toHaveLength(7)
  })

  it('every table listed in HERMES_TABLES has its size recorded and non-zero', () => {
    for (const t of H.HERMES_TABLES) expect(H.HERMES_TABLE_SIZES[t.name], t.name).toBeGreaterThan(0)
  })

  it('every pattern is a lower-case substring, except the code lists and the tag list', () => {
    const caseSensitive = new Set(['_RESET_HEADERS', 'THINK_TAG_NAMES', '_TRANSPORT_ERROR_TYPES', '_TRANSPORT_TYPE_MARKERS', '_MEMORY_CEILING_ERROR_CODES', '_BILLING_ERROR_CODES', '_STALL_GUARD_REPEATABLE_SUFFIXES', 'IDEMPOTENT_TOOL_NAMES', 'FAILURE_TOLERANT_TOOL_NAMES', 'PROGRESS_RESET_TOOL_NAMES', 'STALL_GUARD_REPEATABLE_TOOLS'])
    for (const t of H.HERMES_TABLES.filter((x) => x.category !== 'tool_guard' && x.category !== 'think_tags' && x.category !== 'provider_codes')) {
      if (caseSensitive.has(t.name)) continue
      const key = 'H' + t.name.replace(/^_+/, '')
      const table = (H as unknown as Record<string, unknown>)[key]
      if (!Array.isArray(table) || !table.every((x) => typeof x === 'string')) continue
      for (const p of table as string[]) expect(p, `${t.name}: ${p}`).toBe(p.toLowerCase())
    }
  })

  it('holds nothing key-shaped, no address and no e-mail (Hermes fixtures were not copied into the tables)', () => {
    const text = readFileSync(GENERATED, 'utf8')
    expect(text).not.toMatch(/\bsk-[A-Za-z0-9_-]{12,}/)
    expect(text).not.toMatch(/\bAKIA[0-9A-Z]{16}\b/)
    expect(text).not.toMatch(/\beyJ[A-Za-z0-9_-]{6,}\./)
    expect(text).not.toMatch(/\b(?:AIza|ghp_|xox[bap]-)[A-Za-z0-9_-]{10,}/)
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i)
  })

  it('records the hash of every hand-ported Python part (a change in the clone changes this module)', () => {
    const f = H.HERMES_PORTED_FINGERPRINTS
    for (const name of ['classify_api_error', '_status_429', '_classify_400', '_STATUS_HANDLERS', '_ERROR_CODE_VERDICTS', 'recover_after_classification', 'parse_available_output_tokens_from_error', 'parse_retry_after_seconds']) {
      expect(f[name]?.hash, name).toMatch(/^[0-9a-f]{16}$/)
    }
    expect(Object.keys(f).length).toBeGreaterThanOrEqual(40)
  })
})

describe('the name sets and tags the runtime relies on', () => {
  it('the tolerant and progress-reset tool name sets are the Hermes ones (generated), with the names Hermes lists', () => {
    expect(H.HFAILURE_TOLERANT_TOOL_NAMES).toEqual(['browser_navigate', 'execute_code', 'process', 'process_manage', 'terminal', 'web_extract'])
    expect(H.HPROGRESS_RESET_TOOL_NAMES).toContain('browser_click')
    expect(H.HPROGRESS_RESET_TOOL_NAMES).toContain('write_file')
    expect(H.HPROGRESS_RESET_TOOL_NAMES).toHaveLength(18)
    expect(H.HIDEMPOTENT_TOOL_NAMES).toContain('web_search')
    expect(H.HSTALL_GUARD_IDENTICAL_CALL_THRESHOLD).toBe(3)
    expect(H.HIDENTICAL_RESULT_STUB_MIN_CHARS).toBe(512)
  })

  it('stripThinkBlocks removes a block of EVERY tag in the Hermes list, whole', () => {
    for (const tag of H.HTHINK_TAG_NAMES) {
      expect(stripThinkBlocks(`before <${tag}>secret reasoning</${tag}> after`).replace(/\s+/g, ' ').trim(), tag).toBe('before after')
    }
  })

  it('the inline-think regex of Hermes recognises the three tags it lists', () => {
    const r = H.HERMES_REGEXES['_INLINE_THINK_RE']!
    const re = new RegExp(r.source, r.flags)
    expect(re.test('<think>x')).toBe(true)
    expect(re.test('<thinking>x')).toBe(true)
    expect(re.test('<reasoning>x')).toBe(true)
    expect(re.test('plain reply')).toBe(false)
  })

  it('the wait caps and the reset header names are the original ones', () => {
    expect(H.HRETRY_AFTER_CAP_S).toBe(600)
    expect(H.HLIVE_RETRY_WAIT_CAP_S).toBe(60)
    expect(H.HRESET_HEADERS).toEqual(['retry-after', 'Retry-After', 'x-ratelimit-reset', 'X-RateLimit-Reset'])
    expect(H.HRESET_FIELDS).toEqual(['resets_in_seconds', 'resets_at', 'reset_at', 'retry_after'])
  })
})
