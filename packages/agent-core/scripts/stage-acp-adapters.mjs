// SPDX-License-Identifier: AGPL-3.0-only
// Stages the ACP adapters that ship INSIDE the installed browser (resources/acp-adapters), so a person with no Node and no npm can use their own
// Claude Code / Codex CLI. Run it on the build machine (needs npm and network, once) BEFORE packaging:
//
//   node packages/agent-core/scripts/stage-acp-adapters.mjs [--out build/acp-adapters]
//
// What it does
//   1. npm install (no scripts, no optional platform packages) of each adapter at the version pinned in src/acp/types.ts, into its own tree (claude/, codex/);
//   2. REMOVES Anthropic's Agent SDK (@anthropic-ai/claude-agent-sdk, "All rights reserved"): Acira may not redistribute it. Its exact version and
//      checksum go into manifest.json; at "Set up" the app downloads that one tarball from the npm registry and verifies it against the checksum;
//   3. audits the license of every remaining package and FAILS on anything that is not on the permissive allow-list (Apache-2.0, MIT, ISC, BSD, ...);
//   4. writes manifest.json and NOTICES.txt (package, version, license) next to the tree. Every package keeps its own LICENSE file.
// electron-builder then copies the folder to resources/acp-adapters (extraResources: { from: "build/acp-adapters", to: "acp-adapters" }).

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const argv = process.argv.slice(2)
const outIdx = argv.indexOf('--out')
const out = path.resolve(outIdx >= 0 ? argv[outIdx + 1] : path.resolve(root, '../../build/acp-adapters'))

const SDK = '@anthropic-ai/claude-agent-sdk'
const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Unlicense', 'CC0-1.0', 'BlueOak-1.0.0', 'Python-2.0', 'MIT-0'])

// pins: read from the one place that defines them (src/acp/types.ts)
const types = readFileSync(path.join(root, 'src/acp/types.ts'), 'utf8')
const pins = {}
for (const m of types.matchAll(/pkg: '([^']+)', range: '[\^~]?(\d+\.\d+\.\d+)'/g)) pins[m[1]] = m[2]
const claudePkg = '@agentclientprotocol/claude-agent-acp'
const codexPkg = '@agentclientprotocol/codex-acp'
if (!pins[claudePkg] || !pins[codexPkg]) {
  console.error('stage-acp-adapters: could not read the adapter pins from src/acp/types.ts')
  process.exit(1)
}

const work = mkdtempSync(path.join(tmpdir(), 'acira-acp-stage-'))
const cleanup = () => rmSync(work, { recursive: true, force: true })
try {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const trees = { claude: claudePkg, codex: codexPkg }
  const pkgs = []
  let sdkLock
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })

  // one tree per agent (the Claude one is copied to the person's folder at set-up, so it must hold only what the Claude adapter needs)
  for (const [id, pkg] of Object.entries(trees)) {
    const dir = path.join(work, id)
    mkdirSync(dir, { recursive: true })
    // SEC-I4b: the whole dependency tree is pinned by a COMMITTED lockfile with an integrity hash per package (acp-adapters-lock/<tree>/package-lock.json) and installed with
    // `npm ci` from the public registry only. The first run (no lockfile yet) writes it; commit it, and review any change to it like code.
    const lockDir = path.join(root, 'acp-adapters-lock', id)
    const lockFile = path.join(lockDir, 'package-lock.json')
    const haveLock = existsSync(lockFile)
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: `acira-acp-${id}`, private: true, dependencies: { [pkg]: pins[pkg] } }))
    if (haveLock) cpSync(lockFile, path.join(dir, 'package-lock.json'))
    const install = spawnSync(npm, [haveLock ? 'ci' : 'install', '--registry', 'https://registry.npmjs.org/', '--no-audit', '--no-fund', '--omit=optional', '--ignore-scripts', '--loglevel=error'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32', timeout: 10 * 60 * 1000 })
    if (install.status !== 0) {
      console.error(`stage-acp-adapters: npm install failed for ${id}`)
      process.exit(1)
    }
    const nm = path.join(dir, 'node_modules')

    // the one package that may not ship
    const lock = JSON.parse(readFileSync(path.join(dir, 'package-lock.json'), 'utf8'))
    if (!haveLock) {
      mkdirSync(lockDir, { recursive: true })
      cpSync(path.join(dir, 'package-lock.json'), lockFile)
      console.log(`stage-acp-adapters: wrote ${lockFile}: COMMIT IT`)
    }
    // every package of the tree has an integrity hash in the lockfile (npm ci verified them)
    const noIntegrity = Object.entries(lock.packages ?? {}).filter(([k, v]) => k && !v.integrity && !v.link)
    if (noIntegrity.length) {
      console.error(`stage-acp-adapters: ${id} lockfile entries without an integrity hash: ${noIntegrity.map(([k]) => k).join(', ')}`)
      process.exit(1)
    }
    const found = lock.packages?.[`node_modules/${SDK}`]
    if (found) sdkLock = found
    rmSync(path.join(nm, SDK), { recursive: true, force: true })
    rmSync(path.join(nm, '.bin'), { recursive: true, force: true })
    rmSync(path.join(nm, '.package-lock.json'), { force: true })

    // license audit + drop source maps
    const walk = (d, scope) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (!e.isDirectory()) continue
        const p = path.join(d, e.name)
        if (e.name.startsWith('@') && !scope) {
          walk(p, e.name)
          continue
        }
        const pj = path.join(p, 'package.json')
        if (existsSync(pj)) {
          const j = JSON.parse(readFileSync(pj, 'utf8'))
          const lic = typeof j.license === 'string' ? j.license : j.license?.type ?? (Array.isArray(j.licenses) ? j.licenses.map((l) => l.type).join(' OR ') : '')
          pkgs.push({ tree: id, name: j.name, version: j.version, license: lic })
        }
      }
    }
    walk(nm, '')
    const dropMaps = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) dropMaps(p)
        // source maps, type declarations and prose docs are not needed to run (fewer, smaller files: the Claude tree is copied to the person's folder at set-up); licenses stay
        else if (/\.map$/.test(e.name) || /\.d\.[cm]?ts$/.test(e.name) || (/\.(md|markdown)$/i.test(e.name) && !/^(licen[sc]e|notice)/i.test(e.name))) rmSync(p, { force: true })
      }
    }
    dropMaps(nm)
    mkdirSync(path.join(out, id), { recursive: true })
    cpSync(nm, path.join(out, id, 'node_modules'), { recursive: true })
  }
  if (!sdkLock?.version || !sdkLock?.integrity) {
    console.error(`stage-acp-adapters: ${SDK} is not in the Claude lockfile (the adapter no longer needs it?). Review before shipping.`)
    process.exit(1)
  }
  const bad = pkgs.filter((p) => !ALLOWED.has(p.license))
  if (bad.length) {
    console.error('stage-acp-adapters: packages whose license is not on the allow-list (do NOT ship until reviewed):')
    for (const b of bad) console.error(`  ${b.tree}: ${b.name}@${b.version}: ${b.license || '(none)'}`)
    process.exit(1)
  }

  // manifest + notices (the sha256 of each adapter's entry file is checked before every launch)
  const entryHash = {}
  for (const [id, pkg] of Object.entries(trees)) entryHash[id] = createHash('sha256').update(readFileSync(path.join(out, id, 'node_modules', ...pkg.split('/'), 'dist', 'index.js'))).digest('hex')
  const manifest = {
    version: 1,
    layout: 'per-agent',
    generatedBy: 'packages/agent-core/scripts/stage-acp-adapters.mjs',
    adapters: { claude: { package: claudePkg, version: pins[claudePkg], entrySha256: entryHash.claude }, codex: { package: codexPkg, version: pins[codexPkg], entrySha256: entryHash.codex } },
    downloads: { claudeSdk: { name: SDK, version: sdkLock.version, integrity: sdkLock.integrity } },
  }
  writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}
`)
  const notices = [
    'Acira Browser: ACP adapters shipped in resources/acp-adapters',
    `${pkgs.length} package copies in 2 trees, all under permissive licenses (each keeps its own LICENSE file in <tree>/node_modules/<package>).`,
    `Not shipped: ${SDK} (Anthropic PBC, all rights reserved). Acira downloads it from the npm registry on the person's click, checksum ${sdkLock.integrity}.`,
    '',
    ...pkgs.sort((x, y) => x.tree.localeCompare(y.tree) || x.name.localeCompare(y.name)).map((p) => `${p.tree}	${p.name}@${p.version}	${p.license}`),
    '',
  ].join('\n')
  writeFileSync(path.join(out, 'NOTICES.txt'), notices)

  // post-conditions
  for (const [id, pkg] of Object.entries(trees)) {
    const entry = path.join(out, id, 'node_modules', ...pkg.split('/'), 'dist', 'index.js')
    if (!existsSync(entry)) {
      console.error(`stage-acp-adapters: ${entry} is missing`)
      process.exit(1)
    }
    if (existsSync(path.join(out, id, 'node_modules', ...SDK.split('/')))) {
      console.error(`stage-acp-adapters: the Agent SDK is still in the ${id} tree`)
      process.exit(1)
    }
  }
  const sizeOf = (d) => {
    let bytes = 0
    const walk = (x) => {
      for (const e of readdirSync(x, { withFileTypes: true })) {
        const p = path.join(x, e.name)
        if (e.isDirectory()) walk(p)
        else bytes += statSync(p).size
      }
    }
    walk(d)
    return bytes
  }
  console.log(`staged into ${out}: claude tree ${(sizeOf(path.join(out, 'claude')) / 1e6).toFixed(1)} MB, codex tree ${(sizeOf(path.join(out, 'codex')) / 1e6).toFixed(1)} MB (${pkgs.length} package copies, all permissive licenses)`)
  console.log(`Agent SDK ${sdkLock.version} is NOT included; manifest.json records its checksum for the on-click download.`)
} finally {
  cleanup()
}
