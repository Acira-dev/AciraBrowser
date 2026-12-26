// SPDX-License-Identifier: AGPL-3.0-only
// Connector logos (R101 LOGOS): every catalog entry resolves to a bundled logo or an explicit monogram; the bundled files are clean (no script, no
// foreignObject, no external address, no embedded raster, a viewBox, small); a catalog id is kept on a connector only for the address Acira pinned.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CATALOG, catalogEntry, catalogIdPinned } from '../../src/mcp/connector-catalog'

const DIR = join(__dirname, '../../../../apps/agent-panel/src/features/connectors/icons')
const files = readdirSync(DIR).filter((f) => f.endsWith('.svg'))
const ids = files.map((f) => f.slice(0, -4))
const monograms: string[] = JSON.parse(readFileSync(join(DIR, 'monograms.json'), 'utf8')).monogram
// Official vendor marks (LOGOS2): kept exactly as the vendor published them, under the vendor's own brand rules (CONNECTOR-ICONS.md). Allow-list, never global.
// LOGOS3 (founder's decision of 24 Nov 2026): the same allow-list also carries the marks taken from open icon sets or the vendor's site: per file, extra tags, gradients, a size exception with its reason.
const VENDOR_MARKS: Record<string, { gradients?: boolean; tags?: string[]; maxBytes?: number; reason: string }> = {
  attio: { reason: "attio.com/brand logomark: 'logo grids' use allowed by the vendor's page" },
  canva: { gradients: true, reason: "canva.dev brand guidelines Icon logo; the official file is drawn with radial gradients (same-file references only)" },
  slack: { reason: 'four-colour hash mark (path only)' },
  monday: { tags: ['ellipse'], reason: 'the green dot of the mark is an ellipse' },
  mercury: { maxBytes: 10240, reason: "the vendor's own icon.svg: one traced outline path (10 KB); its dark-mode <style> block was dropped (the panel draws it in its own ink)" },
  fireflies: { gradients: true, maxBytes: 4608, reason: "the symbol of the vendor's lockup file (wordmark paths dropped): eight gradient-filled shapes, 4.3 KB" },
  zoominfo: { reason: "the vendor's own logomark, a red rounded square with the white Z; the redundant full-size clip was dropped" },
  jam: { reason: "the vendor's own site icon (light variant), path only" },
  mem0: { maxBytes: 6400, reason: 'one-colour detailed mark of dots, 6 KB' },
}

describe('connector logos: coverage', () => {
  it('every catalog entry has a bundled logo or is on the explicit monogram list, never both, and nothing else is bundled', () => {
    const catalogIds = CATALOG.map((c) => c.id)
    for (const id of catalogIds) {
      const has = ids.includes(id)
      const mono = monograms.includes(id)
      expect(has !== mono, `${id}: needs exactly one of a logo file or a monogram entry`).toBe(true)
    }
    for (const id of ids) expect(catalogIds, `${id}.svg is not a catalog id`).toContain(id)
    for (const id of monograms) expect(catalogIds, `${id} in monograms.json is not a catalog id`).toContain(id)
    expect(ids.length).toBeGreaterThanOrEqual(45)
  })

  it('the licence table names every bundled file (source, licence, date)', () => {
    const md = readFileSync(join(DIR, 'CONNECTOR-ICONS.md'), 'utf8')
    for (const id of ids.filter((i) => !VENDOR_MARKS[i])) expect(md, `${id} missing in CONNECTOR-ICONS.md`).toMatch(new RegExp(`\\| ${id.replace('-', '\\-')} \\| [a-z0-9]+ \\| [0-9A-Fa-f]{6} \\| CC0-1\\.0 \\| \\d{4}-\\d{2}-\\d{2} \\|`))
    for (const id of Object.keys(VENDOR_MARKS)) {
      expect(ids, `${id}.svg`).toContain(id)
      expect(md, `${id}: vendor row needs source, rules page, a short quote, date and "unmodified apart from cleaning"`).toMatch(
        new RegExp(`\\| ${id} \\| https://[^ |]+ \\| https://[^ |]+ \\| "[^"|]{8,}" \\| \\d{4}-\\d{2}-\\d{2} \\| unmodified apart from cleaning \\|`),
      )
    }
    expect(md).toContain('trademarks of their owners')
    // the founder's decision is recorded for each of the 9 marks added on 24 Nov 2026 (LOGOS3)
    for (const id of ['slack', 'salesforce', 'monday', 'mercury', 'fireflies', 'zoominfo', 'jam', 'mem0']) {
      expect(ids, `${id}.svg`).toContain(id)
      expect(md, `${id}: the founder's-decision line`).toMatch(new RegExp(`- ${id}:[^\n]*Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner\\.`))
    }
  })
})

describe('connector logos: SVG hygiene of the bundled folder', () => {
  it.each(files)('%s is clean', (f) => {
    const s = readFileSync(join(DIR, f), 'utf8')
    expect(Buffer.byteLength(s), 'size cap or the per-file exception').toBeLessThan(VENDOR_MARKS[f.slice(0, -4)]?.maxBytes ?? 4096)
    expect(s).toMatch(/viewBox="[^"]+"/)
    expect(s).not.toMatch(/<script|<foreignObject|<image|<style|<iframe|<use|<a[\s>]|\son[a-z]+\s*=|javascript:/i)
    expect(s).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i)
    expect(s).not.toMatch(/href\s*=|xlink:|data:/i)
    const grad = VENDOR_MARKS[f.slice(0, -4)]?.gradients === true
    if (grad) {
      // the vendor's own mark is drawn with gradients: references to ids inside the same file only
      for (const m of s.matchAll(/url\(([^)]*)\)/g)) expect(m[1]).toMatch(/^#[A-Za-z0-9_]+$/)
      for (const m of s.matchAll(/url\(#([^)]*)\)/g)) expect(s).toContain(`id="${m[1]}"`)
    } else expect(s).not.toMatch(/url\(/i)
    // only the root and path elements (plus, per allow-listed file, its gradient parts and the extra shape tags named in VENDOR_MARKS)
    const tags = [...s.matchAll(/<\/?([a-zA-Z][\w:-]*)/g)].map((m) => m[1])
    const vm = VENDOR_MARKS[f.slice(0, -4)]
    const allowed = new Set(['svg', 'path', ...(grad ? ['defs', 'radialGradient', 'linearGradient', 'stop'] : []), ...(vm?.tags ?? [])])
    for (const t of new Set(tags)) expect(allowed, `${f}: <${t}> is not allowed for this file`).toContain(t)
    if (!vm) expect(new Set(tags)).toEqual(new Set(['svg', 'path']))
  })
})

describe('connector logos: a catalog id is kept only for the pinned address', () => {
  it('keeps the id for the pinned host, for personal addresses and gateways; drops it for another host', () => {
    const slack = catalogEntry('slack')!
    expect(slack.url).toBeTruthy()
    expect(catalogIdPinned('slack', slack.url)).toBe(true)
    expect(catalogIdPinned('slack', 'https://evil.example/mcp')).toBe(false)
    expect(catalogIdPinned('slack', undefined)).toBe(false)
    expect(catalogIdPinned('platform:pipedream', 'https://remote.mcp.pipedream.net/v3')).toBe(true) // an internal tag, not a catalog id: no logo is ever drawn for it
    // LAND23: the only rows without an address were the third-party gateways; they are gone, so every ready-made row has a pinned address
    expect(CATALOG.find((c) => !c.url)).toBeUndefined()
  })
})
