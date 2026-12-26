// SPDX-License-Identifier: AGPL-3.0-only
// Windows package of the browser with the v2 agent: NSIS installer + portable zip, no Widevine, no publish. Signed when a certificate is configured in the environment (the real product's
// pipeline: CSC_LINK + CSC_KEY_PASSWORD, or ACIRA_SIGN=azure, or ACIRA_SIGN_COMMAND, each with ACIRA_PUBLISHER_NAME; packaging/signing-config.cjs, docs/launch/CODE_SIGNING.md), otherwise
// unsigned with a loud warning. The Electron fuses are burned (packaging/fuses.cjs AGENT_WINDOWS) and read back from the built program.
//   node scripts/package-agent.mjs [--no-build] [--dir] [--skip-tor] [--feed <url>] [--out release/<folder>]
// Steps: 1 build everything (agent-core + store bundles, panel + phone, browser, acira-verify.exe)  2 preflight (generated files exist, no require leaves the
// packed file set, the public cloud config is secret-free)  3 electron-builder --config packaging/electron-builder-agent.cjs (packaging/agent-config.cjs: the agentic identity on the real
// product's signing + fuses pipeline) --win nsis zip --publish never  4 verify what ended up in app.asar, the fuses of the built exe and (when signing) its signatures.
// The public cloud config (desktop/agent/cloud-config.json: Acira Cloud address and anon key, phone page, legal and support links, source address; PUBLIC values only, desktop/agent/public-config.cjs)
// is copied INTO app.asar when it exists; without it the installed app says accounts are not set up. `npm run golive:ship` inspects the finished installer.
// --dir builds only the unpacked folder (a few seconds; no installer). Output: release/agent/.
// Updates: a build made WITH a feed updates itself; one made without says it has no feed. The feed is --feed <url>, or "url" in packaging/agent-feed.json (empty by default: no
// feed address is baked in until the founder supplies the real one, see packaging/README.md "Updates for the agent build"). With a feed electron-builder writes
// resources/app-update.yml (what desktop/build-identity.cjs looks for) and beta.yml / latest.yml next to the installer, which are what the founder publishes at that address.
// An https address of your own (GitHub Releases, a bucket, a domain) or an http one on this computer (rehearsals) is accepted; the real Acira product's own update host never.
// This is NOT scripts/build-windows.mjs (the release pipeline: clean git tree, full test suite, signing, update feed). ACIRA_AGENT_STACK defaults to v2.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Not part of this tree (see packaging/electron-builder-agent.cjs): without a fuse set it would build a program under Acira's identity with no fuses.
console.error('The agent\'s separate packaging is not part of this tree: build Acira with the browser\'s own pipeline.');
process.exit(2);

const here = path.dirname(fileURLToPath(import.meta.url))
const browser = path.resolve(here, '..')
const repo = browser // in Acira's tree the browser is the repository root; the agent's folders sit under it
const require = createRequire(import.meta.url)
const { readCloudConfig, cloudConfigPath, signingMode } = require('../packaging/agent-config.cjs')
const publicConfig = require('../desktop/agent/public-config.cjs')
const { AGENT_WINDOWS, fuseProblems, describe: describeFuses } = require('../packaging/fuses.cjs')
const { inspectSignatures } = require('../packaging/authenticode.cjs')
const { verifyAsarFiles } = require('../packaging/ship-check.cjs')
const args = new Set(process.argv.slice(2))
const feedAt = process.argv.indexOf('--feed')
const feedFile = path.join(browser, 'packaging', 'agent-feed.json')
const feedConfigured = (() => { try { return String(JSON.parse(readFileSync(feedFile, 'utf8')).url || '').trim() } catch { return '' } })()
const say = (text) => console.log(`[package] ${text}`)
const fail = (text) => { console.error(`[package] ${text}`); process.exit(1) }
const loud = (lines) => { const bar = '!'.repeat(96); console.warn(['', bar, ...lines.map((l) => '!! ' + l), bar, ''].join('\n')) }

// The public cloud config (desktop/agent/cloud-config.json): shipped inside app.asar when it exists and holds public values only. Checked HERE, before anything is built.
const cloud = readCloudConfig(cloudConfigPath(process.env))
if (cloud.present && cloud.problems.length) fail(`${path.relative(repo, cloud.file)} cannot be shipped (public values only, desktop/agent/cloud-config.example.json):\n  ${cloud.problems.join('\n  ')}`)
// The update feed: --feed, else packaging/agent-feed.json, else "feedUrl" of the public config.
const feedFromCloud = cloud.present && cloud.parsed ? String(cloud.parsed.feedUrl || '').trim() : ''
const feed = feedAt > 0 ? String(process.argv[feedAt + 1] || '') : feedConfigured || feedFromCloud
const hasFeed = feedAt > 0 || feed !== ''
const run = (label, command, commandArgs, options = {}) => {
  say(label)
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', cwd: browser, shell: false, ...options })
  if (result.status !== 0) fail(`${label} failed (exit ${result.status ?? result.signal}).`)
}

// ---- 1. build ---------------------------------------------------------------------------------------------------------------------
if (!args.has('--no-build')) {
  const launcherArgs = [path.join(here, 'agent-dev.mjs'), '--build-only', '--rebuild', '--strict']
  if (args.has('--skip-tor')) launcherArgs.push('--skip-tor')
  run('Building the agent core, panel, browser and helper', process.execPath, launcherArgs)
}

// The NSIS script embeds three small Windows programs that are compiled with the .NET Framework's csc (seconds, no SDK): build the ones that are missing.
if (process.platform === 'win32' && ['acira-progress.exe', 'acira-uninstall.exe', 'acira-verify.exe'].some((name) => !existsSync(path.join(browser, 'packaging', 'installer', name)))) {
  run('Compiling the installer helpers', process.execPath, [path.join(here, 'build-installer-helper.cjs')])
}

// The coding-agent adapters (I4) ship as plain files in resources/acp-adapters (extraResources, packaging/agent-config.cjs). Staged from COMMITTED lockfiles (integrity hash per package, public registry only; needs npm and network
// once): done here only when the staged folder is missing or older than its lockfiles or the stage script, so a build with a current folder needs neither. --no-build keeps whatever is staged.
{
  const staged = path.join(browser, 'build', 'acp-adapters', 'manifest.json')
  const inputs = [path.join(repo, 'packages', 'agent-core', 'scripts', 'stage-acp-adapters.mjs'), ...['claude', 'codex'].map((id) => path.join(repo, 'packages', 'agent-core', 'acp-adapters-lock', id, 'package-lock.json'))]
  const stale = !existsSync(staged) || inputs.some((file) => existsSync(file) && statSync(file).mtimeMs > statSync(staged).mtimeMs)
  if (stale && !args.has('--no-build') && !args.has('--keep-adapters')) run('Staging the coding-agent adapters (resources/acp-adapters)', process.execPath, [inputs[0]])
  else say(stale ? 'note: build/acp-adapters is missing or older than its lockfiles and --no-build was given; the build uses what is there.' : 'Coding-agent adapters: build/acp-adapters is current.')
  if (!existsSync(staged)) fail('build/acp-adapters/manifest.json is missing: run node packages/agent-core/scripts/stage-acp-adapters.mjs (npm and network, once) or build without --no-build.')
}

// ---- 2. preflight -----------------------------------------------------------------------------------------------------------------
const need = ['dist/index.html', 'desktop/runtime.cjs', 'desktop/i18n.cjs', 'desktop/ui-preload.cjs', 'desktop/agent/agent-core.cjs', 'desktop/agent/agent-core-pdf-worker.cjs', 'desktop/agent/agent-main.cjs', 'desktop/agent/panel.cjs', 'desktop/agent/panel/index.html', 'desktop/agent/phone/index.html', 'desktop/import-hub/index.cjs', 'desktop/import-hub/os-crypt.cjs', 'desktop/import-hub/dpapi-helper.cjs', 'desktop/browser-services/import-snapshot.cjs', 'desktop/windows-helper.cjs', 'packaging/installer/acira-verify.exe', 'packaging/installer/acira-progress.exe', 'packaging/installer/acira-uninstall.exe']
const missing = need.filter((file) => !existsSync(path.join(browser, file)))
if (missing.length) fail(`Missing build outputs: ${missing.join(', ')}. Run without --no-build.`)

// A require that climbs out of desktop/ lands outside the packed file set (desktop/**, dist/**, resources/**, package.json ...) and breaks the installed app
// at start-up (the legacy `../../desktop/acira-integration/*` requires did exactly that). Errors for main.cjs and desktop/agent/**, warnings elsewhere.
const GENERATED = new Set(['runtime.cjs', 'i18n.cjs', 'ui-preload.cjs', 'agent-core.cjs', 'agent-store.cjs'])
const desktop = path.join(browser, 'desktop')
const packedTop = ['desktop', 'dist', 'resources', 'design-tokens.json', 'page-zoom-levels.json', 'package.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md']
const errors = [], warnings = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(file); continue }
    if (!/\.(c?js|mjs)$/.test(entry.name) || GENERATED.has(entry.name)) continue
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g)) {
      const target = path.resolve(path.dirname(file), match[1])
      const relative = path.relative(browser, target).replace(/\\/g, '/')
      if (relative.startsWith('..') || !packedTop.some((top) => relative === top || relative.startsWith(top + '/'))) {
        const where = `${path.relative(browser, file).replace(/\\/g, '/')}: require('${match[1]}')`
        const inAgentSet = file === path.join(desktop, 'main.cjs') || file.startsWith(path.join(desktop, 'agent') + path.sep)
        // the legacy panel switch in main.cjs line 7 is only reached with ACIRA_AGENT_STACK=legacy, which a packaged build does not support
        if (inAgentSet && !/acira-integration\/panel\.cjs/.test(match[1])) errors.push(where); else warnings.push(where)
      }
    }
  }
}
walk(desktop)
for (const line of warnings) say(`warning (outside the packed set, not agent code): ${line}`)
if (errors.length) fail(`These requires leave the packed file set and would stop the installed app at start-up:\n  ${errors.join('\n  ')}\nPoint them at desktop/agent/ copies (target-picker.cjs, composer-intents.cjs).`)
say('Preflight passed: every build output exists and no agent require leaves the packed set.')

// Q's injection-test summary (Settings > Safety, the safety.report channel) is read from next to agent-main.cjs in an installed build: put a copy there (generated, git-ignored).
const safetySource = path.join(repo, 'docs', 'security', 'safety-report.json')
if (existsSync(safetySource)) copyFileSync(safetySource, path.join(desktop, 'agent', 'safety-report.json'))
else say('warning: docs/security/safety-report.json does not exist yet; the installed Settings > Safety page will say no report is available.')

// The third-party notices that ship (resources/legal/THIRD_PARTY_NOTICES.md) must list what is in THIS build: agent-notices.mjs regenerates the agent section from the bundles' dependency tree
// (the esbuild metafile of agent-core and the PDF worker, the panel's production tree, the BrowserOS-derived files). Builders keep adding packages, so a stale file stops the build here.
{
  const notices = spawnSync(process.execPath, [path.join(here, 'agent-notices.mjs'), '--check'], { cwd: repo, encoding: 'utf8' })
  if (notices.status !== 0) fail('THIRD_PARTY_NOTICES.md is out of date for this build (a package was added or removed since it was generated). Run: node scripts/agent-notices.mjs   and build again. ' + String(notices.stdout || '').split(/\r?\n/).filter((line) => /out of date|error/i.test(line)).slice(0, 4).join(' | '))
  say('Third-party notices are up to date for this build (agent-notices.mjs --check).')
}

// The update feed: an https address of the founder's own, or http on this computer for a rehearsal. Never the real Acira product's update host or repository (an agent build
// that asked it would be offered the OTHER product's installer), and nothing the shell could misread.
if (hasFeed) {
  let url = null
  try { url = new URL(feed) } catch { /* reported below */ }
  const local = url && url.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname)
  const https = url && url.protocol === 'https:'
  const productFeed = url && (/(^|\.)acirabrowser\.com$/i.test(url.hostname) || /AciraBrowserUpdates/i.test(url.pathname))
  if (!url || !(local || https) || productFeed || /[\s&|^<>"'`%]/.test(feed) || url.username || url.password || url.search || url.hash) {
    fail(`The update feed needs an https address of your own (GitHub Releases, a bucket, a domain) or http://127.0.0.1:<port>/ for a rehearsal, without credentials, query or special characters, and never the real Acira product's update host. Got: ${JSON.stringify(feed)}`)
  }
  say(`Update feed for this build: ${url.href} (resources/app-update.yml: the installed app checks it; publish beta.yml/latest.yml, the installer and its .blockmap there)`)
} else {
  say('No update feed: this build will not update itself. Set "url" in packaging/agent-feed.json, "feedUrl" in desktop/agent/cloud-config.json or pass --feed <url> (packaging/README.md, "Updates for the agent build").')
}

// What the installed app gets for Acira Cloud and for its legal links.
if (cloud.present) {
  const c = cloud.parsed || {}
  const host = (() => { try { return new URL(String(c.url || '')).host } catch { return '' } })()
  say(`Public config: desktop/agent/cloud-config.json goes INTO app.asar${host ? ` (Acira Cloud ${host}, anon key ${c.anonKey ? 'set' : 'MISSING'}, phone page ${c.phonePageUrl ? 'set' : 'not set: phone approval from anywhere is off'})` : ' (no Acira Cloud address in it: accounts stay off)'}.`)
  if (!host) loud(['The public config has no Acira Cloud address: the installed app will say accounts are not set up (no sign-in, no Upgrade, no included AI).'])
  if (cloud.missing.length) say(`Public config still empty (fine for a rehearsal, the ship gate fails on them): ${cloud.missing.join(', ')}.`)
  for (const w of cloud.warnings) say(`warning: ${w}`)
} else {
  loud(['NO desktop/agent/cloud-config.json: this installer ships with Acira Cloud OFF.', 'The installed app will say "Acira accounts are not set up in this build": no sign-in, no Upgrade, no included AI, no phone from anywhere, no legal links.', 'Copy desktop/agent/cloud-config.example.json to cloud-config.json and fill in the PUBLIC values (services/acira-cloud/LAUNCH.md, section 10).'])
}

// Code signing: from the environment, the real product's pipeline (packaging/signing-config.cjs). None configured: still builds, unsigned, loudly.
const signing = signingMode(process.env)
if (signing === 'none') {
  loud(['UNSIGNED BUILD: no code-signing certificate is configured (CSC_LINK + CSC_KEY_PASSWORD, ACIRA_SIGN=azure or ACIRA_SIGN_COMMAND, with ACIRA_PUBLISHER_NAME).', 'Windows SmartScreen and Edge will warn every person who downloads this installer, and an installed copy cannot verify the publisher of an update (verifyUpdateCodeSignature is off).', 'Fine for a development build. Do NOT ship it to customers. See docs/launch/CODE_SIGNING.md.'])
} else {
  if (!process.env.ACIRA_PUBLISHER_NAME) fail(`Signing (${signing}) needs ACIRA_PUBLISHER_NAME: the publisher name an installed copy requires of every update.`)
  say(`Code signing: ${signing}, publisher ${process.env.ACIRA_PUBLISHER_NAME}; every exe and dll is signed and verifyUpdateCodeSignature is on.`)
}

// ---- 3. electron-builder ----------------------------------------------------------------------------------------------------------
const builder = path.join(browser, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder')
if (!existsSync(builder)) fail('electron-builder is not installed (npm ci in apps/acira-browser).')
const target = args.has('--dir') ? ['--win', 'dir'] : ['--win', 'nsis', 'zip']
// --out release/<folder> builds somewhere else (a check build while something still runs from release/agent); the default is release/agent
const outAt = process.argv.indexOf('--out')
const output = outAt > 0 && /^release\/[A-Za-z0-9_-]+$/.test(String(process.argv[outAt + 1])) ? String(process.argv[outAt + 1]) : 'release/agent'
const buildOnce = () => spawnSync(builder, ['--config', 'packaging/electron-builder-agent.cjs', ...target, '--publish', 'never', `--config.directories.output=${output}`, ...(hasFeed ? ['--config.publish.provider=generic', `--config.publish.url=${new URL(feed).href}`] : [])], {
  cwd: browser, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false', ACIRA_AGENT_STACK: 'v2', ACIRA_BUILD_IDENTITY: 'agentic' },
})
// electron-builder packs app.asar from the working tree. A source file that changes SIZE while it packs (another build rewriting desktop/agent/agent-core.cjs in a shared checkout) shifts every file
// after it: the archive has the right names and the wrong bytes, and the installed app dies at start. So the archive is read back against the hashes inside it, and a corrupt one is built again.
const asarForCheck = path.join(browser, output, 'win-unpacked', 'resources', 'app.asar')
for (let attempt = 1; ; attempt++) {
  const result = buildOnce()
  if (result.status !== 0) {
    // a file that vanishes while it is packed (another build replacing the panel's hashed assets in a shared checkout) fails the run with ENOENT: building again is cheap, a real configuration error fails three times
    if (attempt >= 3) fail(`electron-builder failed three times (exit ${result.status ?? result.signal}).`)
    say(`electron-builder failed (exit ${result.status ?? result.signal}); building again (attempt ${attempt + 1} of 3) in case a source file changed while it was being packed.`)
    continue
  }
  const verdict = existsSync(asarForCheck) ? verifyAsarFiles(require(path.join(browser, 'node_modules', '@electron', 'asar')), asarForCheck) : { checked: 0, bad: ['(no app.asar)'] }
  if (!verdict.bad.length) { say(`app.asar is intact: ${verdict.checked} files match the hashes recorded inside it.`); break }
  if (attempt >= 3) fail(`app.asar is corrupt after ${attempt} builds (${verdict.bad.length} of ${verdict.checked} files differ from their recorded hash, first: ${verdict.bad.slice(0, 3).join(', ')}). Something keeps changing files under desktop while they are packed: stop other builds and run this again.`)
  say(`app.asar is corrupt (${verdict.bad.length} files, first: ${verdict.bad[0]}): a source file changed while it was being packed. Building again (${attempt + 1} of 3).`)
}

// ---- 4. verify the asar -----------------------------------------------------------------------------------------------------------
const unpacked = path.join(browser, output, 'win-unpacked', 'resources', 'app.asar')
if (!existsSync(unpacked)) fail(`No app.asar at ${unpacked}.`)
const listing = spawnSync(process.execPath, [path.join(browser, 'node_modules', '@electron', 'asar', 'bin', 'asar.js'), 'list', unpacked], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
let names = listing.status === 0 ? listing.stdout.replace(/\\/g, '/').split('\n') : null
if (!names) { const viaNpx = spawnSync('npx', ['--yes', '@electron/asar', 'list', unpacked], { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024 }); names = viaNpx.stdout.replace(/\\/g, '/').split('\n') }
const wanted = ['/desktop/agent/agent-core.cjs', '/desktop/agent/agent-core-pdf-worker.cjs', '/desktop/agent/agent-main.cjs', '/desktop/agent/panel.cjs', '/desktop/agent/panel-preload.cjs', '/desktop/agent/browser-host.cjs', '/desktop/agent/protocol.cjs', '/desktop/import-hub/index.cjs', '/desktop/import-hub/os-crypt.cjs', '/desktop/import-hub/dpapi-helper.cjs', '/desktop/browser-services/import-snapshot.cjs', '/desktop/windows-helper.cjs', '/desktop/agent/panel/index.html', '/desktop/agent/phone/index.html', '/desktop/agent/panel-fallback/index.html']
if (existsSync(safetySource) && !names.includes('/desktop/agent/safety-report.json')) fail('app.asar is missing desktop/agent/safety-report.json (Settings > Safety).')
{
  // what electron-builder wrote for the feed (the installer targets only: the unpacked --dir target writes neither)
  const updateYml = path.join(browser, output, 'win-unpacked', 'resources', 'app-update.yml')
  if (hasFeed && !args.has('--dir')) {
    if (!existsSync(updateYml) || !readFileSync(updateYml, 'utf8').includes(new URL(feed).href)) fail('The build has an update feed but resources/app-update.yml is missing or does not name it: the installed app would not update itself.')
    const channelDocs = readdirSync(path.join(browser, output)).filter((name) => /^(beta|latest)\.yml$/.test(name))
    if (!channelDocs.length) fail('The build has an update feed but electron-builder wrote no beta.yml / latest.yml next to the installer (publish that file, the installer and its .blockmap at the feed).')
    say(`Self-updating build: app-update.yml names ${new URL(feed).href}; publish ${channelDocs.join(', ')}, AciraAgenticSetup.exe and AciraAgenticSetup.exe.blockmap there.`)
  } else if (!hasFeed && existsSync(updateYml)) say('note: this folder has an app-update.yml from an earlier build with a feed; this build has none: delete release/agent and rebuild before shipping.')
}
{
  // The public config: in app.asar exactly when it exists, byte for byte the validated file, and secret-free as read back out of the archive.
  const inAsar = names.includes('/desktop/agent/cloud-config.json')
  if (!cloud.present && inAsar) fail('app.asar contains desktop/agent/cloud-config.json although the source file does not exist: a stale archive. Delete the output folder and rebuild.')
  if (cloud.present) {
    if (!inAsar) fail('desktop/agent/cloud-config.json exists but did not reach app.asar: the installed app would say accounts are not set up. (packaging/agent-config.cjs removes the exclusion for it.)')
    const asar = require(path.join(browser, 'node_modules', '@electron', 'asar'))
    const shipped = asar.extractFile(unpacked, path.join('desktop', 'agent', 'cloud-config.json')).toString('utf8') // platform separators: asar looks the entry up as written
    if (shipped !== cloud.text) fail('The cloud-config.json inside app.asar differs from desktop/agent/cloud-config.json.')
    const again = publicConfig.validate(JSON.parse(shipped), { shipping: true })
    if (again.problems.length) fail(`The cloud-config.json inside app.asar is not public-only:\n  ${publicConfig.describe(again).join('\n  ')}`)
    say('The installed app reads its Acira Cloud config from app.asar: present, equal to the source file, public values only.')
  } else say('No public config in this build: the installed app shows the honest "accounts are not set up" state (nothing is faked).')
  const legalDir = path.join(browser, output, 'win-unpacked', 'resources', 'legal')
  const legalMissing = ['LICENSE-AGPL-3.0.txt', 'THIRD_PARTY_NOTICES.md', 'SOURCE.txt'].filter((name) => !existsSync(path.join(legalDir, name)))
  if (legalMissing.length) fail(`resources/legal is missing ${legalMissing.join(', ')} (the licence, the third-party notices and the source offer ship with every installer).`)
}
const absent = wanted.filter((name) => !names.includes(name))
if (absent.length) fail(`app.asar is missing: ${absent.join(', ')}`)
say(`app.asar contains the agent (${names.filter((n) => n.startsWith('/desktop/agent/')).length} entries under desktop/agent/).`)
const outDir = path.join(browser, output)
const builtExe = path.join(outDir, 'win-unpacked', 'AciraAgentic.exe')

// ---- 5. the Electron fuses, READ BACK from the built program (never trust that the burn happened) ---------------------------------------------------------
{
  const problems = await fuseProblems(builtExe, AGENT_WINDOWS)
  if (problems.length) fail(`The Electron fuses of ${path.relative(repo, builtExe)} are not the hardened set: ${describeFuses(problems)}.`)
  say('Electron fuses read back from the built exe: RunAsNode off, NODE_OPTIONS off, --inspect off, cookie encryption on, app loaded only from app.asar and checked against its embedded hash (a Playwright rig drives a twin: packaging/fuses.cjs makeRigTwin).')
}

// ---- 6. signatures ---------------------------------------------------------------------------------------------------------------------------------
{
  const files = [builtExe, path.join(outDir, 'win-unpacked', 'resources', 'acira-verify.exe'), ...readdirSync(outDir).filter((name) => /^AciraAgenticSetup\.exe$/i.test(name)).map((name) => path.join(outDir, name))]
  const report = inspectSignatures(files, { publisher: process.env.ACIRA_PUBLISHER_NAME || '', rehearsal: process.env.ACIRA_SIGN_REHEARSAL === '1' })
  for (const line of report.lines) say(line)
  if (signing !== 'none' && report.problems.length) fail(`Signing was configured but the build is not properly signed:\n  ${report.problems.join('\n  ')}`)
  if (signing !== 'none' && process.env.ACIRA_SIGN_REHEARSAL === '1') loud(['ACIRA_SIGN_REHEARSAL=1: the signature was made with a TEST certificate. This build is for rehearsal only and must never ship.'])
}

for (const name of readdirSync(outDir)) { const file = path.join(outDir, name); if (/\.(exe|zip)$/i.test(name)) say(`${name}  ${(statSync(file).size / 1048576).toFixed(1)} MB`) }
say(signing === 'none'
  ? `Done. UNSIGNED: Windows SmartScreen will warn on the installer; not for customers. Output folder: ${path.relative(repo, outDir)}. Next: node scripts/golive-ship.mjs --dir ${path.relative(browser, outDir).replace(/\\/g, '/')}`
  : `Done. Signed (${signing}). Output folder: ${path.relative(repo, outDir)}. Next: node scripts/golive-ship.mjs --dir ${path.relative(browser, outDir).replace(/\\/g, '/')}`)
