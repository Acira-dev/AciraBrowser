// SPDX-License-Identifier: AGPL-3.0-only
// Simulates the INSTALLED browser's layout and runs src/acp in it (no electron-builder, no Acira app, no task, no model request):
//   copy of the dev Electron  +  the installer's fuses burned (packaging/fuses.cjs AGENT_HANDMADE = AGENT_WINDOWS without the asar hash check, a hand-made asar has none: RunAsNode OFF, --inspect OFF, app only from app.asar)
//   +  resources/app.asar (the harness)  +  resources/acp-adapters (what scripts/stage-acp-adapters.mjs staged)
// Run: node packages/agent-core/test/acp/electron-harness/run.mjs   (needs the staged folder: node packages/agent-core/scripts/stage-acp-adapters.mjs)
// Output goes to .scratch/.runtime/i4-utility-<time>/ (a fresh data folder: ACIRA_BROWSER_TEST_DATA); the live profile is never touched.
import { build } from 'esbuild'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../../..')
const browser = repo
const req = createRequire(path.join(browser, 'package.json'))
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const out = path.join(repo, '.scratch/.runtime', `i4-utility-${stamp}`)
const staged = path.join(browser, 'build/acp-adapters')
const keepFuses = process.argv.includes('--default-fuses')
const real = process.argv.includes("--real-clis")
if (!existsSync(path.join(staged, 'manifest.json'))) {
  console.error('missing staged adapters: run node packages/agent-core/scripts/stage-acp-adapters.mjs first')
  process.exit(1)
}

mkdirSync(path.join(out, 'app'), { recursive: true })
await build({
  entryPoints: [path.join(here, 'harness-main.ts')],
  outfile: path.join(out, 'app/main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  logLevel: 'error',
})
writeFileSync(path.join(out, 'app/package.json'), JSON.stringify({ name: 'acira-acp-harness', version: '0.0.0', main: 'main.cjs' }))

const dist = path.join(out, 'electron')
cpSync(path.join(browser, 'node_modules/electron/dist'), dist, { recursive: true })
const exe = path.join(dist, 'harness.exe')
cpSync(path.join(dist, 'electron.exe'), exe)
rmSync(path.join(dist, 'electron.exe'), { force: true })
rmSync(path.join(dist, 'resources/default_app.asar'), { force: true })
await req('@electron/asar').createPackage(path.join(out, 'app'), path.join(dist, 'resources/app.asar'))
cpSync(staged, path.join(dist, 'resources/acp-adapters'), { recursive: true })

const { burnFuses, AGENT_HANDMADE, readFuses } = req(path.join(browser, 'packaging/fuses.cjs'))
const fuses = keepFuses ? await readFuses(exe) : await burnFuses(exe, AGENT_HANDMADE)
console.log('fuses:', JSON.stringify(fuses))

const resultFile = path.join(out, 'result.json')
const env = {
  ...process.env,
  ACIRA_BROWSER_TEST_DATA: path.join(out, 'data'),
  ACIRA_HARNESS_OUT: resultFile,
  ACIRA_HARNESS_DATA: path.join(out, 'data/agent'),
  ACIRA_HARNESS_FAKE: path.join(here, '../fake-acp-agent.mjs'),
  ACIRA_HARNESS_FAKE_LOG: path.join(out, 'fake.log'),
  // the real adapters start the person's own Claude Code / Codex: only with --real-clis, and only with the founder's OK
  ...(real ? { ACIRA_HARNESS_REAL: '1' } : {}),
}
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(exe, [`--user-data-dir=${path.join(out, 'data/user')}`, '--no-sandbox'], { env, stdio: 'ignore', windowsHide: true })
const timer = setTimeout(() => spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }), 6 * 60 * 1000)
const code = await new Promise((r) => child.once('close', r))
clearTimeout(timer)
let result
try {
  result = JSON.parse(readFileSync(resultFile, 'utf8'))
} catch {
  console.error('the harness wrote no result (exit code', code, ')')
  process.exit(2)
}
console.log(JSON.stringify(result, null, 2))
const failed = result.steps.filter((s) => !s.ok)
console.log(failed.length ? `FAILED STEPS: ${failed.map((s) => s.name).join(' | ')}` : 'ALL STEPS OK')
process.exit(failed.length ? 1 : 0)
