// SPDX-License-Identifier: AGPL-3.0-only
// I6: optional live checks (opt-in: ACIRA_LIVE=1). They only READ: models.dev (public) and, when GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY
// exists, the Gemini model LIST (no generation, so no quota is used). No key is ever printed; the other presets have no key in this
// environment, so they are covered by the recording-fetch tests (preset-requests.test.ts) only.
import { describe, expect, it } from 'vitest'
import { ModelCatalog, MODELS_DEV_URL, parseModelsDev } from '../../src/providers/catalog'
import { listModels } from '../../src/providers/list-models'
import { coreModelList } from '../../src/providers/preset-service'
import { PROVIDER_PRESETS } from '../../src/providers/presets'
import { envKey } from './env'

const LIVE = process.env.ACIRA_LIVE === '1'
const geminiKey = envKey('GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY')

describe.skipIf(!LIVE)('live: model catalogue', () => {
  it('models.dev answers and every preset catalogue id still exists there (a vendor renamed on models.dev would show up here)', async () => {
    const res = await fetch(MODELS_DEV_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
    expect(res.ok).toBe(true)
    const raw = (await res.json()) as Record<string, unknown>
    const wanted = new Set<string>()
    for (const p of PROVIDER_PRESETS) {
      if (p.catalog) wanted.add(p.catalog)
      for (const f of p.fields) for (const o of f.options ?? []) if (o.catalog) wanted.add(o.catalog)
    }
    const parsed = parseModelsDev(raw, wanted)
    const missing = [...wanted].filter((id) => !parsed.providers[id])
    expect(missing, `catalogue ids not on models.dev: ${missing.join(', ')}`).toEqual([])
  }, 60_000)

  it('a ModelCatalog refresh from the real models.dev replaces the snapshot and keeps prices honest (none is a bare zero)', async () => {
    const c = new ModelCatalog({ now: () => Date.now() + 10 * 24 * 3600 * 1000 }) // pretend the snapshot is old
    expect(await c.refresh({ force: true })).toBe(true)
    const all = Object.values(c.current.providers).flatMap((p) => Object.values(p.models))
    expect(all.length).toBeGreaterThan(800)
    expect(all.every((m) => !m.pricing || m.pricing.inPerM > 0 || m.pricing.outPerM > 0)).toBe(true)
  }, 60_000)
})

describe.skipIf(!LIVE || !geminiKey)('live: Gemini model list through the catalogue (read-only)', () => {
  it('providers.catalog data for a core kind: the key\'s real list, enriched with context, vision, tools and price', async () => {
    const catalog = new ModelCatalog()
    const list = await coreModelList({ id: 'g', kind: 'google', model: '', apiKey: geminiKey! }, catalog, (p) => listModels(p))
    expect(list.ok).toBe(true)
    expect(list.source).toBe('live')
    expect(list.models.length).toBeGreaterThan(3)
    const flash = list.models.find((m) => /gemini-.*flash/.test(m.id))
    expect(flash).toBeTruthy()
    expect(flash!.agentUsable).toBe(true)
    // the key never appears in what the panel receives
    expect(JSON.stringify(list)).not.toContain(geminiKey!)
  }, 60_000)
})
