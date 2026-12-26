// SPDX-License-Identifier: AGPL-3.0-only
// `npm run agent:brand` (also run by agent-dev.mjs on Windows): gives the Electron DEVELOPMENT binary Acira's icon and name, so a source checkout
// does not show the Electron atom or the word "Electron" in Task Manager, in Explorer, or as the program behind a notification.
// It is the same edit the release pipeline makes to the packaged exe (release-windows-resources.mjs applyWindowsResources): the SAME pinned rcedit
// (packaging/rcedit-tool.json, fetched and hash-checked by ensureResourceEditor) and the SAME icon (packaging/acira-icon.ico, hash-checked against
// packaging/icon-provenance.json).
//   - Windows only. Nothing happens on macOS or Linux (macOS: the Dock icon is set at run time by desktop/agent/app-icon.cjs; Electron.app is never rewritten).
//   - Idempotent: a marker next to the binary records what was applied; a fresh Electron install (new binary, no marker) is branded again.
//   - Skips cleanly (exit 0, one plain line) when the binary is running, missing, or the editor cannot be fetched (offline). The app starts either way.
//   - Safe: the binary is copied first and restored if it does not answer `--version` afterwards.
// Which Electron it edits: the one in THIS checkout's node_modules/electron/dist (nothing else; a path outside that folder is refused).
import '../qa/hidden-launch-guard.cjs'; // 14.9: no app start without the hidden-window hook (test windows stay hidden)
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const say = (text) => console.log('[brand] ' + text)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Pure: the decision, so it can be tested without a Windows machine. */
export function brandDecision({ platform, exeExists, markerMatches, force = false }) {
  if (platform !== 'win32') return { action: 'skip', reason: 'Only Windows development binaries are branded here (macOS: the Dock icon is set while the app starts).' }
  if (!exeExists) return { action: 'skip', reason: 'The Electron binary is not installed yet; run `npm run agent:build` first.' }
  if (markerMatches && !force) return { action: 'skip', reason: 'The Electron development binary already carries the Acira icon and name.' }
  return { action: 'brand' }
}

/** Where this checkout's development binary is, and which marker says it is branded. */
export function targetsFor(browserRoot, distDir) {
  const dist = distDir || path.join(browserRoot, 'node_modules', 'electron', 'dist')
  return { dist, exe: path.join(dist, 'electron.exe'), marker: path.join(dist, '.acira-dev-brand.json') }
}

export async function brandDevelopmentBinary({ browserRoot, dist: distDir, platform = process.platform, force = false, log = say } = {}) {
  const { dist, exe, marker } = targetsFor(browserRoot, distDir)
  const provenance = JSON.parse(fs.readFileSync(path.join(browserRoot, 'packaging', 'icon-provenance.json'), 'utf8'))
  const ico = path.join(browserRoot, 'packaging', 'acira-icon.ico')
  const stamp = { icoSha256: provenance.icoSha256, productName: 'Acira Browser' }
  let markerMatches = false
  try { const have = JSON.parse(fs.readFileSync(marker, 'utf8')); markerMatches = have.icoSha256 === stamp.icoSha256 && have.productName === stamp.productName } catch { /* not branded yet */ }
  const decision = brandDecision({ platform, exeExists: fs.existsSync(exe), markerMatches, force })
  if (decision.action === 'skip') { log('skipped: ' + decision.reason); return { done: false, reason: decision.reason } }
  if (path.dirname(path.resolve(exe)) !== path.resolve(dist) || path.basename(exe) !== 'electron.exe') throw new Error('Refusing to edit a binary outside this checkout\'s Electron folder')

  const icoBytes = fs.readFileSync(ico)
  if (sha(icoBytes) !== provenance.icoSha256) { log('skipped: the packaging icon does not match its provenance record.'); return { done: false, reason: 'icon-stale' } }

  // a running binary cannot be written (Windows locks it): that is the only case this probe is for
  try { fs.closeSync(fs.openSync(exe, 'r+')) } catch (error) {
    log('skipped: the Electron binary is in use (close the running Acira and run `npm run agent:brand` again). ' + (error && error.code ? '(' + error.code + ')' : ''))
    return { done: false, reason: 'in-use' }
  }

  let tool
  try {
    const resources = await import(pathToFileURL(path.join(browserRoot, 'scripts', 'release-windows-resources.mjs')).href)
    tool = await resources.ensureResourceEditor()
  } catch (error) {
    log('skipped: the resource editor is not available (' + String(error && error.message || error).slice(0, 120) + '). Offline? The app starts with the Electron icon.')
    return { done: false, reason: 'no-tool' }
  }

  const backup = exe + '.prebrand'
  fs.copyFileSync(exe, backup)
  try {
    execFileSync(tool.file, [
      exe, '--set-icon', ico,
      '--set-version-string', 'ProductName', 'Acira Browser',
      '--set-version-string', 'FileDescription', 'Acira Browser',
      '--set-version-string', 'CompanyName', 'Acira, Inc.',
      '--set-version-string', 'LegalCopyright', 'Copyright © 2026 Acira, Inc.',
    ], { windowsHide: true, timeout: 30000, stdio: 'ignore' })
    // the binary must still answer; Electron prints its version and exits
    const out = execFileSync(exe, ['--version'], { windowsHide: true, timeout: 20000, env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE')), encoding: 'utf8' })
    if (!/^v\d+\.\d+\.\d+/.test(String(out).trim())) throw new Error('the branded binary did not report a version')
    fs.writeFileSync(marker, JSON.stringify(stamp))
    fs.rmSync(backup, { force: true })
    log('done: the Electron development binary now carries the Acira icon and name.')
    return { done: true }
  } catch (error) {
    try { fs.copyFileSync(backup, exe); fs.rmSync(backup, { force: true }) } catch { /* the backup stays next to the binary */ }
    log('skipped: branding failed and the original binary was put back (' + String(error && error.message || error).slice(0, 160) + ').')
    return { done: false, reason: 'failed' }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const browserRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  brandDevelopmentBinary({ browserRoot, force: process.argv.includes('--force') }).then(() => process.exit(0), (error) => { say('skipped: ' + (error && error.message)); process.exit(0) })
}
