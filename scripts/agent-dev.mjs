// SPDX-License-Identifier: AGPL-3.0-only
// Developer / tester launcher for the v2 agent stack: `Start Acira Agent.cmd` runs this file.
//   1. checks Node >= 22.12
//   2. npm ci where node_modules is missing (apps/acira-browser, packages/agent-core, apps/agent-panel)
//   3. makes sure the Electron binary is present (the first require('electron') downloads ~369 MB once)
//   4. builds the agent-core bundle and the store bundle (seconds), the panel + phone page (vite) and, when missing, the browser itself
//   5. starts Electron directly with piped stdio (launch.mjs discards logs), ACIRA_AGENT_STACK=v2, logs to .runtime/agent-dev.log
// A fresh profile makes the browser restart itself once (Windows key bootstrap). The first exit is not a failure: the relaunched process
// writes to the same log file and this launcher follows it until it ends.
// Flags: --rebuild (rebuild everything), --no-build, --build-only (stop before launching), --release (live mode: no isolated profile), --skip-tor (same as ACIRA_SKIP_TOR_FETCH=1)
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import { buildAgent } from './build-agent.mjs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const browser = path.resolve(here, '..')
const repo = browser // in Acira's tree the browser is the repository root; the agent's folders sit under it
const core = path.join(repo, 'packages', 'agent-core')
const panel = path.join(repo, 'apps', 'agent-panel')
const agentDir = path.join(browser, 'desktop', 'agent')
const args = new Set(process.argv.slice(2))
const logFile = path.join(repo, '.runtime', 'agent-dev.log')

const say = (text) => console.log(`[acira] ${text}`)
const fail = (text) => { console.error(`[acira] ${text}`); process.exit(1) }

// ---- 1. Node ----------------------------------------------------------------------------------------------------------------------
{
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 12)) fail(`Node 22.12 or newer is required (this is ${process.versions.node}). Install it from https://nodejs.org and run this again.`)
}

// macOS: the browser's own build compiles its native glass-material module (scripts/build-mac-material.mjs) with the Xcode command-line tools' clang++.
// Without them that step fails late with a long error; say it up front.
if (process.platform === 'darwin' && !args.has('--no-build')) {
  const probe = spawnSync('xcode-select', ['-p'], { stdio: 'ignore' })
  if (probe.error || probe.status !== 0) fail('The Xcode command-line tools are missing (the browser build compiles a small native module with them). Run "xcode-select --install", wait for it to finish, then run this again.')
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
function run(label, command, commandArgs, { soft = false, ...options } = {}) {
  say(label)
  const started = Date.now()
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', shell: process.platform === 'win32', ...options })
  if (result.status !== 0) {
    if (soft) { say(`  ${label} failed (exit ${result.status ?? result.signal}); continuing without it.`); return false }
    fail(`${label} failed (exit ${result.status ?? result.signal}). Fix the error above and run this again.`)
  }
  say(`  done in ${((Date.now() - started) / 1000).toFixed(1)} s`)
  return true
}

// ---- 2. installs ------------------------------------------------------------------------------------------------------------------
for (const [name, dir] of [['browser', browser], ['agent-core', core], ['agent panel', panel]]) {
  if (!existsSync(path.join(dir, 'package.json'))) { if (name === 'agent panel') { say('apps/agent-panel is not present yet: the fallback panel page will be used.'); continue } fail(`${dir} is missing.`) }
  if (!existsSync(path.join(dir, 'node_modules'))) {
    const hasLock = existsSync(path.join(dir, 'package-lock.json'))
    run(`Installing ${name} dependencies (${hasLock ? 'npm ci' : 'npm install'})`, npm, [hasLock ? 'ci' : 'install', '--no-audit', '--no-fund'], { cwd: dir })
  }
}

// ---- 3. Electron binary -----------------------------------------------------------------------------------------------------------
const require = createRequire(path.join(browser, 'package.json'))
let electronPath
{
  // the binary's place inside the npm package: electron.exe (Windows), Electron.app/Contents/MacOS/Electron (macOS), electron (Linux)
  const probe = path.join(browser, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? path.join('Electron.app', 'Contents', 'MacOS', 'Electron') : 'electron')
  if (!existsSync(probe)) say('Downloading the Electron binary (about 369 MB, once). This can take a minute or two...')
  try { electronPath = require('electron') } catch (error) { fail(`Could not get Electron: ${error.message}`) }
  if (typeof electronPath !== 'string' || !existsSync(electronPath)) fail('The Electron binary is missing after the download. Check your connection and run this again.')
}

// ---- 4. builds --------------------------------------------------------------------------------------------------------------------
const rebuild = args.has('--rebuild')
if (!args.has('--no-build')) {
  // The panel's IPC allow-lists (channels.cjs CORE and the preload literal) are written FROM contracts IPC_INVOKE, so a channel added to the contract cannot be left out of them
  run('Syncing the panel IPC channel lists with contracts', process.execPath, [path.join(here, 'sync-agent-channels.cjs')], { shell: false })
  // every generated file of the agent: core, store, light, panel and phone page (scripts/build-agent.mjs; the release builds run the same step)
  await buildAgent({ root: browser, log: say }).catch((error) => fail(error.message))

  // the browser itself
  const generated = ['dist/index.html', 'desktop/runtime.cjs', 'desktop/i18n.cjs', 'desktop/ui-preload.cjs']
  // Audit 99 BLD-1: a stale browser build is a stale browser, so the chrome is rebuilt when its inputs are newer than its outputs
  // (the chrome: src/, index.html, vite.config.ts, public/ against dist/index.html; the two main-process bundles: src/runtime and src/i18n against their .cjs).
  const mtime = (f) => { try { return statSync(path.join(browser, f)).mtimeMs } catch { return 0 } }
  const chromeStale = newest(path.join(browser, 'src'), path.join(browser, 'index.html'), path.join(browser, 'vite.config.ts'), path.join(browser, 'public')) > mtime('dist/index.html')
  const runtimeStale = newest(path.join(browser, 'src', 'runtime')) > mtime('desktop/runtime.cjs')
  const i18nStale = newest(path.join(browser, 'src', 'i18n')) > mtime('desktop/i18n.cjs')
  if (!rebuild && !generated.some((f) => !existsSync(path.join(browser, f))) && (chromeStale || runtimeStale || i18nStale)) say(`Browser build is stale (${[chromeStale && 'chrome', runtimeStale && 'runtime', i18nStale && 'i18n'].filter(Boolean).join(', ')}): rebuilding.`)
  if (rebuild || chromeStale || runtimeStale || i18nStale || generated.some((f) => !existsSync(path.join(browser, f)))) {
    const env = { ...process.env }
    if (args.has('--skip-tor')) env.ACIRA_SKIP_TOR_FETCH = '1'
    run('Building the browser (about a minute the first time)', npm, ['run', 'build'], { cwd: browser, env })
  } else say('Browser build is present.')
}

// The real Windows Hello gate (vault fills) needs acira-verify.exe, which a dev checkout does not have until it is compiled (the .NET Framework's own csc, seconds).
if (!args.has('--no-build') && process.platform === 'win32' && !existsSync(path.join(browser, 'packaging', 'installer', 'acira-verify.exe'))) {
  run('Building the Windows Hello helper (acira-verify.exe)', process.execPath, [path.join(browser, 'scripts', 'build-installer-helper.cjs'), 'acira-verify.exe'], { cwd: browser, shell: false, soft: true })
}

// Private windows with Tor need tor.exe; the browser's own launcher fetches it. `npm run build` does the same with --soft, so nothing more here.

if (args.has('--build-only')) { say('Build finished (--build-only).'); process.exit(0) }

// Windows: the program that runs is a private, branded COPY of Electron (Acira icon + name in the taskbar, Alt+Tab, Task Manager, notifications), made once into
// .acira-brand/ (git-ignored; scripts/agent-brand-copy.mjs). The shared install is never edited; the copy keeps the name electron.exe so app.isPackaged stays false.
// --no-brand uses the stock program; if the copy cannot be made the stock program is used and one line says so.
if (process.platform === 'win32' && !args.has('--no-brand')) {
  try {
    const { ensureBrandedCopy } = await import(pathToFileURL(path.join(here, 'agent-brand-copy.mjs')).href)
    const branded = await ensureBrandedCopy({ browserRoot: browser, log: (text) => say('brand: ' + text) })
    if (branded && existsSync(branded)) electronPath = branded
  } catch (error) { say('brand: skipped (' + (error && error.message) + ')') }
}

// ---- 5. launch --------------------------------------------------------------------------------------------------------------------
mkdirSync(path.dirname(logFile), { recursive: true })
writeFileSync(logFile, `${new Date().toISOString()} launcher start\n`)
const env = { ...process.env, ACIRA_AGENT_STACK: 'v2', ACIRA_AGENT_LOG_FILE: logFile }
delete env.ELECTRON_RUN_AS_NODE
delete env.ACIRA_QA_RUN // a person launching Acira is never a QA run
delete env.ACIRA_DEV
if (args.has('--skip-tor')) env.ACIRA_SKIP_TOR_FETCH = '1'
// QA / test switches that change what the app protects or shows: never wanted in a demo. Not removed (a tester may set them on purpose), but said out loud.
{
  const qa = ['ACIRA_AGENT_TEST', 'ACIRA_PASSWORDS_TEST_GATE', 'ACIRA_BROWSER_TEST_HIDDEN', 'ACIRA_TEST_PUBLIC_HOSTS', 'ACIRA_TEST_DISPLAY', 'ACIRA_AGENT_TRIAL', 'ACIRA_AGENT_GLOW', 'ACIRA_AGENT_INPUT_GUARD', 'ACIRA_TEST_ACP_FAKE'].filter((k) => env[k])
  if (qa.length) say(`Warning: test switches are set in this terminal (${qa.join(', ')}). For a demo, unset them first.`)
  if (process.env.ACIRA_AGENT_STACK && process.env.ACIRA_AGENT_STACK !== 'v2') say(`Note: ACIRA_AGENT_STACK=${process.env.ACIRA_AGENT_STACK} in this terminal is replaced by v2 for this launch.`)
}
say(`Starting Acira with the v2 agent. Log: ${logFile}`)
// Founder rule: development never touches live data. Without ACIRA_BROWSER_TEST_DATA the browser reaches its live Supabase project (site reports,
// allowlist), so the dev launcher always isolates the profile unless --release is passed explicitly.
if (args.has('--release')) {
  delete env.ACIRA_BROWSER_TEST_DATA
  say('--release: LIVE mode. The browser may reach its live services (site reports, allowlist) and uses its normal profile folder.')
} else if (!env.ACIRA_BROWSER_TEST_DATA) {
  // --demo-sites keeps its own profile inside .scratch: the demo checkout's card frame (pay-fx.test) is only accepted as a payment frame on a
  // test profile in a .scratch folder of an unpackaged run (core policy/payment-frames.ts), never on a normal profile.
  env.ACIRA_BROWSER_TEST_DATA = args.has('--demo-sites') ? path.join(repo, '.scratch', 'demo', 'profile') : path.join(repo, '.runtime', 'acira-dev-data')
  mkdirSync(env.ACIRA_BROWSER_TEST_DATA, { recursive: true })
  say(`Profile: ${env.ACIRA_BROWSER_TEST_DATA} (isolated and ignored by git; live services are not used. Pass --release for the live mode.)`)
} else say(`Profile: ${env.ACIRA_BROWSER_TEST_DATA} (from ACIRA_BROWSER_TEST_DATA)`)
if (env.ACIRA_BROWSER_TEST_DATA && !env.ACIRA_PERF) say('Note: with an isolated profile tab throttling is off; set ACIRA_PERF=1 to keep the real default.')

const tap = (chunk) => { process.stdout.write(chunk); try { appendFileSync(logFile, chunk) } catch { /* log folder */ } }
const startedAt = Date.now()
// --demo-sites: the local test sites (node tests/agent/fixtures/server.mjs) answer on public-looking names like mail-fx.test, so a demo
// runs the real policy (a *.localhost name is a private-network address, which the policy treats as such). Dev launcher only.
const demoSites = args.has('--demo-sites') ? ['--host-resolver-rules=MAP *-fx.test 127.0.0.1'] : []
let sitesChild = null
if (demoSites.length) {
  // The demo checkout's card frame is the local payment fixture: named here so the vault may fill a saved card into it (honoured only on a .scratch test profile, unpackaged).
  if (!env.ACIRA_TEST_PAYMENT_HOSTS) env.ACIRA_TEST_PAYMENT_HOSTS = 'pay-fx.test'
  // The demo sites answer from this computer (127.0.0.1). Without this the agent's private-network check treats them as addresses on your own network, which is right for
  // real sites and wrong for a demo of public-looking ones. The switch that names them as public test hosts is only read in a QA run, so the demo start is one: Google's
  // search / sign-in pages and YouTube are blocked in this mode, and the log carries the decision records. Nothing a rule, an approval or the vault decides changes.
  env.ACIRA_QA_RUN = '1'
  env.ACIRA_QA_LIVE_GOOGLE = '1' // a person drives the demo: Google's sign-in pages stay reachable (connecting ChatGPT with a Google account)
  env.ACIRA_TEST_PUBLIC_HOSTS = '-fx.test'
  say('Demo mode: the local demo sites count as public websites. For real sites use `npm run agent:start`.')
  const sitesPort = 4777
  const busy = await new Promise((resolve) => { const s = net.connect({ host: '127.0.0.1', port: sitesPort }); s.once('connect', () => { s.destroy(); resolve(true) }); s.once('error', () => resolve(false)) })
  if (busy) say(`Demo sites: something already answers on port ${sitesPort}; using it.`)
  else {
    sitesChild = spawn(process.execPath, [path.join(repo, 'tests', 'agent', 'fixtures', 'server.mjs'), `--port=${sitesPort}`], { cwd: repo, env: { ...process.env }, stdio: 'ignore', windowsHide: true })
    sitesChild.once('error', (error) => say(`Demo sites did not start: ${error.message}`))
  }
  say(`Demo sites: *-fx.test points at this computer. Service desk: http://desk-fx.test:${sitesPort}/  Partner portal: http://partner-fx.test:${sitesPort}/  (the steps are in docs/agent/DEMO-SHOWCASE.md)`)
}
const stopSites = () => { try { sitesChild && sitesChild.kill() } catch { /* gone */ } }
process.on('exit', stopSites)
const child = spawn(electronPath, [path.join(browser, 'desktop', 'main.cjs'), ...demoSites], { cwd: browser, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false })
child.stdout.on('data', tap)
child.stderr.on('data', tap)
child.once('error', (error) => fail(`Could not start Electron: ${error.message}`))
child.once('exit', async (code, signal) => {
  const ranMs = Date.now() - startedAt
  if (code === 0 && ranMs < 20000) {
    // A fresh profile: the first process hands over to a second one (key bootstrap). Follow the second through the log file.
    say('The browser restarted itself once to finish first-run setup (normal on a fresh profile). Following the new process...')
    const next = await findRelaunched(child.pid)
    if (next) { await followUntilGone(next); process.exit(0) }
    say(`No relaunched process announced itself. If no window opened, read ${logFile}.`)
  }
  process.exit(code ?? (signal ? 1 : 0))
})
process.on('SIGINT', () => { try { child.kill() } catch { /* gone */ } process.exit(130) })

// ---- helpers ----------------------------------------------------------------------------------------------------------------------
function newest(...targets) {
  let best = 0
  const walk = (target) => {
    let info
    try { info = statSync(target) } catch { return }
    if (info.isDirectory()) { for (const name of readdirSync(target)) { if (name !== 'node_modules') walk(path.join(target, name)) } return }
    best = Math.max(best, info.mtimeMs)
  }
  targets.forEach(walk)
  return best
}

async function findRelaunched(firstPid) {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    let text = ''
    try { text = readFileSync(logFile, 'utf8') } catch { /* not yet */ }
    for (const match of text.matchAll(/shell ready pid=(\d+)/g)) { const pid = Number(match[1]); if (pid !== firstPid && alive(pid)) return pid }
    await new Promise((r) => setTimeout(r, 500))
  }
  return null
}

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

async function followUntilGone(pid) {
  let offset = (() => { try { return statSync(logFile).size } catch { return 0 } })()
  while (alive(pid)) {
    try {
      const size = statSync(logFile).size
      if (size > offset) {
        const fd = openSync(logFile, 'r'); const buffer = Buffer.alloc(size - offset)
        readSync(fd, buffer, 0, buffer.length, offset); closeSync(fd)
        process.stdout.write(buffer.toString('utf8').replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, ''))
        offset = size
      }
    } catch { /* log rotated */ }
    await new Promise((r) => setTimeout(r, 700))
  }
}
