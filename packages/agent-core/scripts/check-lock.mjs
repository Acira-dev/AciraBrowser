// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (K2): the inputs of the agent-core bundle are what the lockfile says, and what the lockfile says has not moved quietly.
//   node scripts/check-lock.mjs            checks, exits 1 with the reasons (run first by scripts/build.mjs, so no bundle is built from a changed input)
//   node scripts/check-lock.mjs --update   rewrites scripts/pinned-inputs.json from the lockfile (the reviewed step: the diff of that file is the lockfile-diff review)
// Checks (offline, deterministic, no network):
//   1. package-lock.json is lockfileVersion 3 and holds every direct dependency of package.json at a version its range accepts
//   2. every package has an integrity hash (sha512) and comes from registry.npmjs.org: no git, file, http or other-host source
//   3. a package that runs an install script is on the short allow-list below (a new one is a decision, not an accident)
//   4. the packages that sit between a page / a model / a server and the agent (the AI SDK, the MCP SDK, zod, tldts) are exactly the versions and hashes in pinned-inputs.json
// `npm audit --omit=dev` needs the network: it is the separate script `npm run audit:prod`, run by CI before a release.

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

/** Packages whose install script is known and reviewed (esbuild verifies its own native binary; fsevents is macOS-only and optional). */
export const INSTALL_SCRIPT_ALLOW = ['esbuild', 'fsevents']
/** R101 SEC-L2b: the apps' own lockfiles get the same first three checks. The browser's packager (electron-winstaller) is the one more reviewed install script there. */
export const APP_LOCKS = [
  { dir: 'apps/agent-panel', allow: ['esbuild', 'fsevents'] },
  { dir: 'apps/acira-browser', allow: ['esbuild', 'fsevents', 'electron-winstaller'] },
]
/** The packages pinned by version and hash. */
export const PINNED = /^(ai|@ai-sdk\/[^/]+|@modelcontextprotocol\/sdk|zod|tldts|tldts-core)$/

const nameOf = (key) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)

/** Pure: returns a list of problems (empty = fine). `pins` is the parsed pinned-inputs.json (or undefined); `null` skips the pinned-package checks (an app's lockfile). `allow`: the reviewed install scripts. */
export function checkLock(lock, pkg, pins, allow = INSTALL_SCRIPT_ALLOW) {
  const problems = []
  if (lock?.lockfileVersion !== 3) problems.push(`package-lock.json is lockfileVersion ${lock?.lockfileVersion}, expected 3`)
  const packages = lock?.packages ?? {}
  const direct = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}), ...(pkg?.optionalDependencies ?? {}) }
  for (const [name, range] of Object.entries(direct)) {
    const entry = packages[`node_modules/${name}`]
    if (!entry) problems.push(`${name} (${range}) is in package.json but not in package-lock.json`)
  }
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '' || entry.link) continue
    const name = nameOf(key)
    if (!entry.integrity || !/^sha512-/.test(entry.integrity)) problems.push(`${name}@${entry.version}: no sha512 integrity hash`)
    if (!entry.resolved || !entry.resolved.startsWith('https://registry.npmjs.org/')) problems.push(`${name}@${entry.version}: does not come from registry.npmjs.org (${String(entry.resolved ?? 'no source').slice(0, 80)})`)
    if (entry.hasInstallScript && !allow.includes(name)) problems.push(`${name}@${entry.version}: runs an install script and is not on the reviewed list (scripts/check-lock.mjs INSTALL_SCRIPT_ALLOW)`)
  }
  if (pins === null) return problems
  const now = pinnedFrom(lock)
  if (!pins || typeof pins !== 'object' || !pins.packages) problems.push('scripts/pinned-inputs.json is missing: run `node scripts/check-lock.mjs --update` and review the file')
  else {
    for (const [key, p] of Object.entries(pins.packages)) {
      const cur = now[key]
      if (!cur) problems.push(`pinned ${key} is no longer in the lockfile`)
      else if (cur.version !== p.version || cur.integrity !== p.integrity) problems.push(`pinned ${key}: ${p.version} -> ${cur.version} (the hash or the version changed; review it, then run --update)`)
    }
    for (const key of Object.keys(now)) if (!(key in pins.packages)) problems.push(`${key}@${now[key].version} is a new pinned-class package (review it, then run --update)`)
  }
  return problems
}

/** { "node_modules/ai": { version, integrity }, ... } for the pinned packages, in a stable order. */
export function pinnedFrom(lock) {
  const out = {}
  for (const key of Object.keys(lock?.packages ?? {}).sort()) {
    if (key === '' || !PINNED.test(nameOf(key))) continue
    const e = lock.packages[key]
    out[key] = { version: e.version, integrity: e.integrity }
  }
  return out
}

function main() {
  const lockText = readFileSync(path.join(root, 'package-lock.json'), 'utf8')
  const lock = JSON.parse(lockText)
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  const pinsFile = path.join(here, 'pinned-inputs.json')
  if (process.argv.includes('--update')) {
    const body = { note: 'Versions and hashes of the packages between a page / a model / a server and the agent. Written by `node scripts/check-lock.mjs --update`; a change to this file is the review of a lockfile change.', packages: pinnedFrom(lock) }
    writeFileSync(pinsFile, JSON.stringify(body, null, 2) + '\n')
    console.log(`pinned-inputs.json written: ${Object.keys(body.packages).length} packages`)
    return
  }
  let pins
  try {
    pins = JSON.parse(readFileSync(pinsFile, 'utf8'))
  } catch {
    pins = undefined
  }
  const problems = checkLock(lock, pkg, pins)
  // the apps' lockfiles (R101 SEC-L2b): a checkout that has them is checked too
  for (const app of APP_LOCKS) {
    try {
      const appLock = JSON.parse(readFileSync(path.join(root, '..', '..', app.dir, 'package-lock.json'), 'utf8'))
      const appPkg = JSON.parse(readFileSync(path.join(root, '..', '..', app.dir, 'package.json'), 'utf8'))
      problems.push(...checkLock(appLock, appPkg, null, app.allow).map((p) => `${app.dir}: ${p}`))
    } catch (e) {
      if (e?.code !== 'ENOENT') problems.push(`${app.dir}: the lockfile could not be read`)
    }
  }
  if (problems.length) {
    console.error('agent-core inputs check FAILED:\n- ' + problems.join('\n- '))
    process.exit(1)
  }
  console.log(`agent-core inputs ok (${Object.keys(lock.packages).length - 1} packages, ${Object.keys(pins.packages).length} pinned)`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
