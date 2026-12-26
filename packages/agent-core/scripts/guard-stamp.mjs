// SPDX-License-Identifier: AGPL-3.0-only
// The guard's build values: where the guard server is, which keys it is trusted with and the mode (always enforce) travel as one stamped string in src/guard/build-config.ts, filled when the bundle is built.
// A build with no address starts no task: the decisions of this product are made by Acira's server.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const CORE_ROOT = path.resolve(here, '..')
export const GUARD_STAMP_PREFIX = 'acira-guard-build:v1:'
const norm = (p) => p.split(path.sep).join('/')

/** The stamp's JSON: the address and the ROOT keys given to the BUILD process (never a setting), mode always enforce. */
export function guardStampOf(env = process.env) {
  let roots = []
  try { roots = env.ACIRA_RELEASE_GUARD_ROOTS ? JSON.parse(env.ACIRA_RELEASE_GUARD_ROOTS) : [] } catch { throw new Error('ACIRA_RELEASE_GUARD_ROOTS is not a JSON list of {kid, public_key}') }
  return { endpoint: String(env.ACIRA_RELEASE_GUARD_ENDPOINT || ''), roots: Array.isArray(roots) ? roots : [], mode: 'enforce' }
}
/** Replaces the stamp's JSON in the text of build-config.ts (fails loudly when the stamp line is not found). */
export function fillGuardStamp(text, stamp) {
  const re = new RegExp(`'${GUARD_STAMP_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{[^'\\n]*\\}'`)
  if (!re.test(text)) throw new Error('the build stamp was not found in src/guard/build-config.ts')
  return text.replace(re, () => JSON.stringify(GUARD_STAMP_PREFIX + JSON.stringify(stamp)))
}
/** esbuild plugin: fills the guard's build stamp (and, in the release form, makes the test switches dead). */
export function guardStampPlugin(root = CORE_ROOT, { stamp, release = false } = {}) {
  const configFile = norm(path.resolve(root, 'src/guard/build-config.ts')).toLowerCase()
  return {
    name: 'acira-guard-stamp',
    setup(b) {
      b.onLoad({ filter: /build-config\.ts$/ }, async (args) => {
        if (norm(args.path).toLowerCase() !== configFile) return undefined
        let text = fillGuardStamp(readFileSync(args.path, 'utf8'), stamp ?? guardStampOf())
        if (release) text = (await import('./release-options.mjs')).stripTestSwitches(text)
        return { contents: text, loader: 'ts', resolveDir: path.dirname(args.path) }
      })
    },
  }
}
