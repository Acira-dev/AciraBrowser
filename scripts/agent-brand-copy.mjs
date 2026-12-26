// SPDX-License-Identifier: AGPL-3.0-only
// A PRIVATE, BRANDED COPY of the Electron development program for `npm run agent:demo` / agent-dev.mjs (Windows).
//   - The shared install (node_modules/electron/dist) is never edited: in a worktree it is a junction shared by every checkout, and Windows will not let a
//     running program be rewritten, so an in-place edit silently did nothing and the app showed the Electron atom.
//   - The copy lives in .acira-brand/<electron version>/ (git-ignored, about 360 MB, made once: copying takes a few seconds, the icon edit about one).
//   - The program inside keeps the name electron.exe ON PURPOSE: Electron treats a program not named electron as a packaged app (app.isPackaged true),
//     which would switch on live services in a development run. Icon, FileDescription and ProductName are Acira's (same edit as agent-brand.mjs, same icon file).
//   - Only Windows. `--no-brand` in agent-dev.mjs keeps the stock program. Any failure returns null and the caller uses the stock program.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandDevelopmentBinary, targetsFor } from './agent-brand.mjs'

const say = (text) => console.log('[brand-copy] ' + text)

/** Pure: where the copy goes for one Electron version. */
export function copyFolderFor(browserRoot, electronVersion) {
  return path.join(browserRoot, '.acira-brand', String(electronVersion || 'unknown').replace(/[^0-9A-Za-z._-]/g, '_'), 'dist')
}

/** The Electron version of the shared install (its dist/version file), or '' when unknown. */
export function sharedElectronVersion(browserRoot) {
  try { return fs.readFileSync(path.join(browserRoot, 'node_modules', 'electron', 'dist', 'version'), 'utf8').trim() } catch { return '' }
}

/**
 * Makes (once) and returns the path of the branded copy's electron.exe, or null (not Windows, no stock program yet, or any failure).
 * Re-running is cheap: a marker next to the copy (agent-brand.mjs) says the icon is already applied.
 */
export async function ensureBrandedCopy({ browserRoot, platform = process.platform, log = say } = {}) {
  if (platform !== 'win32') return null
  try {
    const stock = targetsFor(browserRoot)
    if (!fs.existsSync(stock.exe)) { log('skipped: the Electron program is not installed yet.'); return null }
    const dist = copyFolderFor(browserRoot, sharedElectronVersion(browserRoot))
    const copy = targetsFor(browserRoot, dist)
    if (!fs.existsSync(copy.exe)) {
      log('copying the Electron program once into ' + path.relative(browserRoot, dist) + ' (about 360 MB, a few seconds)...')
      const partial = dist + '.partial'
      fs.rmSync(partial, { recursive: true, force: true })
      fs.mkdirSync(path.dirname(partial), { recursive: true })
      fs.cpSync(path.dirname(stock.exe), partial, { recursive: true, dereference: true })
      fs.renameSync(partial, dist)
    }
    const result = await brandDevelopmentBinary({ browserRoot, dist, log })
    const branded = result.done || /already carries/.test(String(result.reason || ''))
    if (!branded) { log('the copy is not branded, the stock program is used (' + (result.reason || 'unknown') + ').'); return null }
    return copy.exe
  } catch (error) { log('skipped: ' + String((error && error.message) || error).slice(0, 160)); return null }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const browserRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  const started = Date.now()
  ensureBrandedCopy({ browserRoot }).then((exe) => { say((exe ? 'ready: ' + exe : 'no branded copy') + ' (' + Math.round((Date.now() - started) / 100) / 10 + ' s)'); process.exit(0) }, () => process.exit(0))
}
