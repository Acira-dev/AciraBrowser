// SPDX-License-Identifier: AGPL-3.0-only
// Regenerates the agent section of THIRD_PARTY_NOTICES.md (repo root and ) between the markers
//   <!-- agent-notices:begin --> ... <!-- agent-notices:end -->
// 1. BrowserOS-derived files: every source file whose header says it was adapted/ported from BrowserOS (AGPL-3.0-or-later), by area.
// 2. Packages that end up in the agent bundle (esbuild metafile of packages/agent-core) and in the panel + phone page (production dependency tree
//    of apps/agent-panel): name, version, license, repository. Files named LICENSE*/NOTICE* of each package are listed so the texts can be shipped.
//   node scripts/agent-notices.mjs [--check]     --check exits 1 when a file is out of date (CI)
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const browser = path.resolve(here, '..')
const repo = browser // in Acira's tree the browser is the repository root; the agent's folders sit under it
const core = path.join(repo, 'packages', 'agent-core')
const panel = path.join(repo, 'apps', 'agent-panel')
const check = process.argv.includes('--check')
const BEGIN = '<!-- agent-notices:begin -->', END = '<!-- agent-notices:end -->'

// ---- 1. BrowserOS-derived files ---------------------------------------------------------------------------------------------------
const scanRoots = ['packages/agent-core/src', 'packages/agent-core/test', 'desktop/agent', 'apps/agent-panel/src', 'apps/agent-panel/phone', 'scripts', 'tests/agent-shell']
const skip = new Set(['node_modules', 'panel', 'phone'])
const derived = []
const walk = (dir, top) => {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) { if (!skip.has(entry.name) || !dir.endsWith(path.join('desktop', 'agent'))) { if (entry.name !== 'node_modules') walk(file, top) } continue }
    if (!/\.(ts|tsx|cjs|mjs|js)$/.test(entry.name) || /agent-(core|store)\.cjs$/.test(entry.name)) continue
    const head = readFileSync(file, 'utf8').slice(0, 1200)
    if (!/BrowserOS|browseros/i.test(head)) continue
    const line = head.split('\n').find((l) => /(Adapted|Ported|Derived)/i.test(l) && /BrowserOS|browseros/i.test(l)) ?? head.split('\n').find((l) => /BrowserOS|browseros/i.test(l))
    if (!line) continue
    const source = (line.match(/(?:packages\/browseros-agent\/)?(?:apps|packages|crates)\/[\w./@-]+\.(?:ts|tsx|rs|cjs|js)/) ?? [''])[0]
    derived.push({ file: path.relative(repo, file).replace(/\\/g, '/'), source })
  }
}
for (const dir of scanRoots) walk(path.join(repo, dir))
derived.sort((a, b) => a.file.localeCompare(b.file))

// ---- 2. packages -----------------------------------------------------------------------------------------------------------------
function packageInfo(dir) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(' OR ') : 'UNKNOWN')
    const repository = (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? '').replace(/^git\+/, '').replace(/\.git$/, '')
    const files = readdirSync(dir).filter((f) => /^(licen[sc]e|notice|copying)/i.test(f))
    return { name: pkg.name, version: pkg.version, license, repository, files }
  } catch { return null }
}
const packageRoot = (file) => { const m = file.replace(/\\/g, '/').match(/^(.*?node_modules\/(?:@[^/]+\/)?[^/]+)\//); return m ? m[1] : null }

const requireFrom = createRequire(path.join(core, 'package.json'))
const { build } = requireFrom('esbuild')
const meta = await build({
  // two bundles ship: agent-core.cjs and the PDF worker (agent-core-pdf-worker.cjs, which holds unpdf / pdf.js); both count for the notices
  entryPoints: [path.join(core, 'src', 'index.ts'), path.join(core, 'src', 'cdp', 'pdf-worker.mjs')], outdir: path.join(core, '.notices-out'), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], write: false, metafile: true, logLevel: 'error', absWorkingDir: core,
})
const bundled = new Map()
for (const input of Object.keys(meta.metafile.inputs)) {
  const root = packageRoot(path.join(core, input))
  if (!root || bundled.has(root)) continue
  const info = packageInfo(path.join(core, root.slice(core.length + 1)))
  if (info) bundled.set(root, info)
}
const coreList = [...bundled.values()].sort((a, b) => a.name.localeCompare(b.name))

const tree = spawnSync('npm', ['ls', '--omit=dev', '--all', '--json', '--long=false'], { cwd: panel, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 })
const panelNames = new Set()
const collect = (node) => { for (const [name, child] of Object.entries(node.dependencies ?? {})) { panelNames.add(name); collect(child) } }
try { collect(JSON.parse(tree.stdout)) } catch { /* npm ls failed: the panel list stays empty and the section says so */ }
const panelList = [...panelNames].map((name) => packageInfo(path.join(panel, 'node_modules', name))).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name))

// ---- 3. render -------------------------------------------------------------------------------------------------------------------
const table = (rows) => ['| Package | Version | License | Source |', '|---|---|---|---|', ...rows.map((p) => `| ${p.name} | ${p.version} | ${p.license} | ${p.repository || '-'} |`)].join('\n')
const byArea = new Map()
for (const row of derived) { const area = row.file.split('/').slice(0, row.file.startsWith('packages/agent-core/src/') ? 4 : 3).join('/'); byArea.set(area, (byArea.get(area) ?? 0) + 1) }
const section = `${BEGIN}
## Acira agent (v2): BrowserOS-derived code and bundled packages

Generated by \`scripts/agent-notices.mjs\`. Do not edit between the markers.

### BrowserOS-derived source (AGPL-3.0-or-later, modified for Acira)

Reference: browseros-ai/BrowserOS, commit a7e536e. Every file below carries the BrowserOS copyright notice and the \`Adapted from\` / \`Ported from\` line in its own header; the whole agent keeps AGPL-3.0-only (compatible with AGPL-3.0-or-later). ${derived.length} files in ${byArea.size} areas: ${[...byArea].map(([area, n]) => `\`${area}\` (${n})`).join(', ')}.

| Acira file | BrowserOS source |
|---|---|
${derived.map((r) => `| \`${r.file}\` | ${r.source ? `\`${r.source}\`` : 'see file header'} |`).join('\n')}

### Packages bundled into the agent core (desktop/agent/agent-core.cjs)

${coreList.length} packages (from the esbuild metafile of packages/agent-core). License texts ship in each package's own LICENSE file; the installer's resources include this list.

${table(coreList)}

### Packages in the agent panel and phone page (desktop/agent/panel, desktop/agent/phone)

${panelList.length ? `${panelList.length} production packages (npm ls --omit=dev --all in apps/agent-panel).\n\n${table(panelList)}` : 'The production dependency tree could not be read; run npm ci in apps/agent-panel and regenerate.'}

### Fonts and design

The panel uses the browser's own design tokens and system fonts; no web fonts are bundled.
${END}`

function update(file) {
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const next = current.includes(BEGIN) && current.includes(END)
    ? current.slice(0, current.indexOf(BEGIN)) + section + current.slice(current.indexOf(END) + END.length)
    : `${current.replace(/\s*$/, '')}\n\n${section}\n`
  if (next === current) return true
  if (!check) writeFileSync(file, next)
  return false
}
let stale = false
for (const file of [path.join(repo, 'THIRD_PARTY_NOTICES.md'), path.join(browser, 'THIRD_PARTY_NOTICES.md')]) {
  const upToDate = update(file)
  console.log(`${upToDate ? 'up to date' : check ? 'OUT OF DATE' : 'updated'}: ${path.relative(repo, file)}`)
  stale ||= !upToDate
}
console.log(`BrowserOS-derived files: ${derived.length}; core packages: ${coreList.length}; panel packages: ${panelList.length}`)
if (check && stale) process.exit(1)
