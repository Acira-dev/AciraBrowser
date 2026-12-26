// SPDX-License-Identifier: AGPL-3.0-only
// NOT PART OF THE PRODUCT since 10 Dec 2026 (RULED by the founder: the tested TypeScript engines are the ones that run); nothing calls this script, kept so nothing is lost. A release check refuses any guard-core folder or .wasm in a release. Builds the compiled guard core (native/guard-core: Rust -> WebAssembly) and puts the loader + .wasm next to the bundle. OPTIONAL: a machine without the Rust tooling prints a note and exits 0;
// everything then runs on the TypeScript reference (policy/taint.ts). Output (gitignored): native/guard-core/pkg/ and desktop/agent/guard-core/.
//   needs: rustup target add wasm32-unknown-unknown ; cargo install wasm-bindgen-cli (the version of the wasm-bindgen crate in Cargo.lock)
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const crate = path.join(root, 'native', 'guard-core')
const pkg = path.join(crate, 'pkg')
const bundleDir = path.resolve(root, '../../desktop/agent/guard-core')
const strict = process.argv.includes('--require')

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts })
}
function have(cmd) {
  return spawnSync(cmd, ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' }).status === 0
}
function skip(why) {
  console.log(`[native guard core] not built: ${why}. The TypeScript reference is used.`)
  process.exit(strict ? 1 : 0)
}

if (!have('cargo')) skip('cargo not found')
if (!have('wasm-bindgen')) skip('wasm-bindgen-cli not found (cargo install wasm-bindgen-cli)')

let r = run('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown'], { cwd: crate })
if (r.status !== 0) skip('cargo build failed (is the target installed? rustup target add wasm32-unknown-unknown)')

const wasm = path.join(crate, 'target', 'wasm32-unknown-unknown', 'release', 'guard_core.wasm')
if (!existsSync(wasm)) skip('the compiled module is missing')
rmSync(pkg, { recursive: true, force: true })
mkdirSync(pkg, { recursive: true })
r = run('wasm-bindgen', [wasm, '--target', 'nodejs', '--no-typescript', '--remove-name-section', '--remove-producers-section', '--out-dir', pkg], { cwd: crate })
if (r.status !== 0) skip('wasm-bindgen failed (its version must equal the wasm-bindgen crate version in Cargo.lock)')

// the package is an ES module package: the CommonJS loader of wasm-bindgen must have a .cjs name
renameSync(path.join(pkg, 'guard_core.js'), path.join(pkg, 'guard_core.cjs'))

// next to the bundle, so the shipped app finds it without the source tree
rmSync(bundleDir, { recursive: true, force: true })
mkdirSync(path.dirname(bundleDir), { recursive: true })
cpSync(pkg, bundleDir, { recursive: true })
console.log(`[native guard core] built: ${pkg} (copy: ${bundleDir})`)
