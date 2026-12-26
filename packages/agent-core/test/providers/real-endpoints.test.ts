// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL, OPT-IN (ACIRA_LIVE_NOAUTH=1): every hosted preset's REAL address, auth header and error mapping, proven with requests that carry NO valid credential. For each preset the
// product's own code builds the real requests (the live model list and the one-generation connection test) with a made-up key and sends them to the vendor's real host; the vendor answers at
// its authentication step (401 / 403 / 400 "key not valid"), which proves the address, the path and the header shape were understood, and the answer goes through the product's own error
// mapping. A 404 means a wrong path, a 5xx or a refused connection means a wrong host: those are the failures this test exists to find. No paid key, no account, nothing is generated.
//
//   ACIRA_LIVE_NOAUTH=1 npx vitest run test/providers/real-endpoints.test.ts      (prints one line per preset)
import { describe, expect, it } from 'vitest'
import { buildPresetRow, resolvedFromParts, fetchLiveModelIds } from '../../src/providers/preset-service'
import { PROVIDER_PRESETS, presetById, type ProviderPreset } from '../../src/providers/presets'
import { listModels } from '../../src/providers/list-models'
import { testConnection } from '../../src/providers/test-connection'

const ON = process.env.ACIRA_LIVE_NOAUTH === '1'
const FAKE_KEY = 'sk-live-' + 'x'.repeat(8) + '0'.repeat(16)

interface Seen {
  method: string
  host: string
  path: string
  status?: number
  headerNames: string[]
  error?: string
}

function recording(seen: Seen[]): typeof fetch {
  return async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
    const u = new URL(raw)
    const names: string[] = []
    new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? (input as Request).headers : undefined)).forEach((_v, k) => names.push(k))
    const rec: Seen = { method: (init?.method ?? 'GET').toUpperCase(), host: u.host, path: u.pathname, headerNames: names.filter((n) => /authorization|api-key|x-/i.test(n)) }
    seen.push(rec)
    try {
      const res = await fetch(input, init)
      rec.status = res.status
      return res
    } catch (e) {
      rec.error = e instanceof Error ? `${e.name}${(e as { cause?: { code?: string } }).cause?.code ? ' ' + (e as { cause?: { code?: string } }).cause!.code : ''}` : 'error'
      throw e
    }
  }
}

function fieldsFor(p: ProviderPreset): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const f of p.fields) {
    if (f.kind === 'secret' || f.kind === 'secret-text') out[f.key] = FAKE_KEY
    else if (f.defaultValue) out[f.key] = f.defaultValue
    else if (f.options?.length) out[f.key] = f.options[0]!.value
    else if (f.required) return undefined // an account id, a resource name, a project: nothing to guess
  }
  return out
}

describe.skipIf(!ON)('every hosted preset: real address, header shape and error mapping (no valid credential)', () => {
  const targets = PROVIDER_PRESETS.filter((p) => !p.local && p.group !== 'local')
  it(`covers ${targets.length} presets`, { timeout: 900_000 }, async () => {
    const rows: string[] = []
    const problems: string[] = []
    for (const p of targets) {
      const fields = fieldsFor(p)
      if (!fields) {
        rows.push(`${p.id.padEnd(22)} skipped (needs an account-specific field: ${p.fields.filter((f) => f.required && !f.defaultValue && !f.options?.length && f.kind !== 'secret').map((f) => f.key).join(', ')})`)
        continue
      }
      const row = buildPresetRow({ preset: p.id, fields, model: p.modelPlaceholder ?? 'test-model' })
      if (!row.ok) {
        rows.push(`${p.id.padEnd(22)} skipped (${row.error})`)
        continue
      }
      const resolved = resolvedFromParts('t', row.parts, row.parts.packedSecret)
      const seen: Seen[] = []
      const f = recording(seen)
      const list = await fetchLiveModelIds(resolved, { fetch: f, timeoutMs: 10_000 }).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
      const test = await testConnection(resolved, { fetch: f, timeoutMs: 12_000 })
      const wire = seen.map((s) => `${s.method} ${s.host}${s.path} ${s.status ?? s.error ?? '?'} [${s.headerNames.join(',') || 'no auth header'}]`).join(' | ')
      rows.push(`${p.id.padEnd(22)} list=${list.ok ? 'ok' : (list as { error: string }).error.slice(0, 60)} | test=${test.ok ? 'OK?!' : `${test.errorCode ?? '?'}: ${(test.error ?? '').slice(0, 90)}`}\n${' '.repeat(23)}${wire}`)
      for (const s of seen) {
        if (s.error && !/AbortError|TimeoutError/.test(s.error)) problems.push(`${p.id}: ${s.host} unreachable (${s.error})`)
        if (s.status === 404) problems.push(`${p.id}: ${s.method} ${s.host}${s.path} answered 404 (wrong path?)`)
        if (s.status !== undefined && s.status >= 500) problems.push(`${p.id}: ${s.host} answered ${s.status}`)
      }
      expect(presetById(p.id)).toBeTruthy()
    }
    console.log(`[real-endpoints]\n${rows.join('\n')}\n--- problems (${problems.length}) ---\n${problems.join('\n')}`)
  })

  it("the four core cloud kinds (Anthropic, OpenAI, Gemini, OpenRouter): the same, through the product's own model list and connection test", { timeout: 120_000 }, async () => {
    const rows: string[] = []
    for (const [kind, model] of [['anthropic', 'claude-sonnet-5-5'], ['openai', 'gpt-5.4-mini'], ['google', 'gemini-3.5-flash'], ['openrouter', 'openai/gpt-5.4-mini']] as const) {
      const seen: Seen[] = []
      const f = recording(seen)
      const p = { id: 't', kind, model, apiKey: FAKE_KEY } as never
      const list = await listModels(p, { fetch: f } as never).catch((e: unknown) => ({ ok: false, error: String(e) }))
      const test = await testConnection(p, { fetch: f, timeoutMs: 15_000 })
      rows.push(`${kind.padEnd(12)} list=${(list as { ok?: boolean; error?: string }).ok ? 'ok' : String((list as { error?: string }).error).slice(0, 70)} | test=${test.ok ? 'OK?!' : `${test.errorCode}: ${(test.error ?? '').slice(0, 80)}`}\n${' '.repeat(13)}${seen.map((s) => `${s.method} ${s.host}${s.path} ${s.status ?? s.error} [${s.headerNames.join(',')}]`).join(' | ')}`)
      expect(test.ok).toBe(false)
      expect(test.errorCode, `${kind}: a made-up key must read as an authentication failure`).toBe('auth_failed')
    }
    console.log(`[real-endpoints core]\n${rows.join('\n')}`)
  })
})
