// Agent-quality eval: real model + real public sites + the real browser tools, in Electron.
//
//   EVAL_MOCK=1 node packages/agent-core/test/agent/live/run.mjs      runner self-test: scripted model + local fixture
//                                                                      site, no network, no quota (7 tasks, ~10 s)
//   ACIRA_EVAL_PROVIDER=anthropic node packages/agent-core/test/agent/live/run.mjs     the 10 real-site tasks
//
// Model selection (env or <repo>/.env.local; keys are never printed or written to results):
//   ACIRA_EVAL_PROVIDER   anthropic | openai | google | openrouter | ollama | lmstudio | openai-compatible | acira   (default google)
//   ACIRA_EVAL_MODEL      default: catalog default for the provider; ollama: first installed model at 127.0.0.1:11434
//   ACIRA_EVAL_BASE_URL   endpoint for ollama/lmstudio/openai-compatible/acira
//   keys: ANTHROPIC_API_KEY | OPENAI_API_KEY | OPENROUTER_API_KEY | GEMINI_API_KEY (google) | ACIRA_EVAL_API_KEY (acira, compatible)
// Other knobs:
//   EVAL_TASKS=t01,t04   EVAL_RUNS=2 (variance)   EVAL_STEPS=30   EVAL_WALL_S=150   EVAL_REASONING=low|medium|high
//   EVAL_STALE=0 (disable old-snapshot pruning)   EVAL_MIN_GAP_MS=4000 (space requests on rate-limited free keys)
//   EVAL_PROBE=<file.cjs> (drive the tools by hand against a real page, no model)   EVAL_VERBOSE=1
//
// WARNING: live runs spend real quota (one full run is roughly 60-100 model requests). A free Gemini key allows
// about 20 requests per model per day. Results: test/agent/live/results/ (live.log is tail-able; Electron buffers stdout).
// Never commits, never submits forms to third parties, never logs in, never buys.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..', '..', '..')
const repoRoot = path.resolve(pkgRoot, '..', '..')

const buildDir = path.join(here, '.build')
fs.mkdirSync(buildDir, { recursive: true })
// EVAL_BUNDLE_NAME=before.cjs builds into a separate file; EVAL_REUSE=1 skips the build and reuses it (frozen A/B bundles).
const bundleFile = path.join(buildDir, process.env.EVAL_BUNDLE_NAME || 'eval-bundle.cjs')
if (process.env.EVAL_REUSE !== '1') await build({
  entryPoints: [path.join(here, 'entry.ts')],
  outfile: bundleFile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  logLevel: 'warning',
})

const electronBin =
  process.env.ELECTRON_BIN ??
  path.join(repoRoot, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
if (!fs.existsSync(electronBin)) {
  console.error(`Electron binary not found at ${electronBin}.`)
  process.exit(2)
}

// Tiny .env.local loader (never prints values); the process env wins.
const env = { ...process.env }
const envFile = path.join(repoRoot, '.env.local')
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
// Key presence is validated by eval-main per provider (keyless: EVAL_MOCK=1, ollama, lmstudio, EVAL_PROBE).
delete env.ELECTRON_RUN_AS_NODE

const userData = path.join(repoRoot, '.scratch', 'builders', 'B', 'profile')
fs.mkdirSync(userData, { recursive: true })
env.EVAL_USER_DATA = userData
env.EVAL_BUNDLE = bundleFile

const child = spawn(electronBin, [path.join(here, 'eval-main.cjs')], { stdio: 'inherit', env })
child.on('exit', (code) => process.exit(code ?? 2))
