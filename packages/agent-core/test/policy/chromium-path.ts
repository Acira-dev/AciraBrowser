// SPDX-License-Identifier: AGPL-3.0-only
// Where a Chromium for the real-browser tests is: ACIRA_TEST_CHROMIUM, or the one the playwright cache holds (headless shell or full). Undefined = none on this machine (those tests are skipped and say so).
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function chromiumPath(): string | undefined {
  const env = process.env.ACIRA_TEST_CHROMIUM
  if (env && existsSync(env)) return env
  const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
  for (const base of [path.join(local, 'ms-playwright'), path.join(os.homedir(), '.cache', 'ms-playwright'), path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')]) {
    if (!existsSync(base)) continue
    for (const dir of readdirSync(base).sort().reverse()) {
      for (const rel of ['chrome-headless-shell-win64/chrome-headless-shell.exe', 'chrome-win64/chrome.exe', 'chrome-linux/chrome', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        const p = path.join(base, dir, rel)
        if (/^chromium/.test(dir) && existsSync(p)) return p
      }
    }
  }
  return undefined
}
