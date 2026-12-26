// SPDX-License-Identifier: AGPL-3.0-only
// Regenerates src/providers/catalog-snapshot.json from https://models.dev/api.json (MIT), keeping only the provider ids the preset table
// (src/providers/presets.ts) and the core kinds use, only text chat models, deprecated ones dropped, in the compact encoding of
// catalog.ts. Run it before a release:  node packages/agent-core/scripts/update-model-catalog.mjs
// (Network access to models.dev required. The app also refreshes the catalogue in the background and caches it, so a stale snapshot only
// matters offline.)
import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import os from 'node:os'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const tmp = mkdtempSync(path.join(os.tmpdir(), 'acira-catalog-'))
try {
  // catalog.ts imports the (possibly empty) snapshot; bundle it to a temp module so the generator uses the same parser as the app
  const out = path.join(tmp, 'catalog.mjs')
  await build({ entryPoints: [path.join(root, 'src/providers/catalog.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  const { parseModelsDev, encodeCatalog } = await import(pathToFileURL(out).href)

  const presets = readFileSync(path.join(root, 'src/providers/presets.ts'), 'utf8')
  const wanted = new Set([...presets.matchAll(/catalog: '([a-z0-9-]+)'/g)].map((m) => m[1]))
  // core kinds that benefit from capability / price lookups too
  for (const id of ['anthropic', 'openai', 'google', 'openrouter']) wanted.add(id)
  console.log('providers kept:', [...wanted].sort().join(', '))

  const res = await fetch('https://models.dev/api.json', { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`models.dev answered HTTP ${res.status}`)
  const data = parseModelsDev(await res.json(), wanted, Date.now())
  const missing = [...wanted].filter((id) => !data.providers[id])
  if (missing.length) console.warn('not in models.dev (or no chat models):', missing.join(', '))
  const file = path.join(root, 'src/providers/catalog-snapshot.json')
  writeFileSync(file, JSON.stringify(encodeCatalog(data)) + '\n')
  const models = Object.values(data.providers).reduce((n, p) => n + Object.keys(p.models).length, 0)
  console.log(`wrote ${file}: ${Object.keys(data.providers).length} providers, ${models} models, ${(readFileSync(file).length / 1024).toFixed(0)} KB`)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
