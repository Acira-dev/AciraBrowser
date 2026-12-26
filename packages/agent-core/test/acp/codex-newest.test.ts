// SPDX-License-Identifier: AGPL-3.0-only
// R101 conn: two Codex programs on one computer. The founder's PATH held an npm shim, codex-cli 0.133.0 (May 2026), for which the ChatGPT account refused EVERY model
// ("The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account"), while the Codex desktop app's own program (0.167.0-alpha.3.2, recorded 22 Nov 2026)
// sat in AppData\Local\OpenAI\Codex\bin\<id>\codex.exe and was accepted. Detection now uses the newest program.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectAgents, otherCodexPrograms, versionRank } from '../../src/acp/detect'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'acp-codex-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A computer with codex.cmd on PATH and (optionally) the desktop app's program next to its own folder layout. */
function computer(desktop: boolean) {
  const root = tmp()
  const npm = join(root, 'npm')
  mkdirSync(npm)
  writeFileSync(join(npm, 'codex.cmd'), '')
  const local = join(root, 'Local')
  const app = join(local, 'OpenAI', 'Codex', 'bin', '5449c1f0f26f1f98')
  if (desktop) {
    mkdirSync(app, { recursive: true })
    writeFileSync(join(app, 'codex.exe'), '')
  }
  return { npm, local, desktopExe: join(app, 'codex.exe') }
}

describe('the newest Codex program is the one Acira hosts', () => {
  it('ranks versions the way a person reads them: 0.167.0-alpha.3.2 is newer than 0.133.0, a release beats a pre-release of the same numbers', () => {
    expect(versionRank('codex-cli 0.167.0-alpha.3.2')).toEqual([0, 167, 0, 0])
    expect(versionRank('codex-cli 0.133.0')).toEqual([0, 133, 0, 1])
    expect(versionRank('nothing')[0]).toBe(-1)
  })

  it('finds the desktop app\'s program (Windows only), also when LOCALAPPDATA is redirected, and nothing elsewhere', () => {
    const c = computer(true)
    expect(otherCodexPrograms({ env: { LOCALAPPDATA: c.local }, platform: 'win32', exists: () => true })).toEqual([c.desktopExe])
    expect(otherCodexPrograms({ env: { LOCALAPPDATA: c.local }, platform: 'linux', exists: () => true })).toEqual([])
    expect(otherCodexPrograms({ env: { LOCALAPPDATA: join(c.local, 'nowhere') }, platform: 'win32', exists: () => true })).toEqual([])
  })

  it('uses the desktop app\'s 0.167 over the PATH shim 0.133, and says so in the view; with only the shim it is the shim', async () => {
    const c = computer(true)
    const ran: string[] = []
    const run = async (file: string, args: string[]) => {
      ran.push(`${file.endsWith('.exe') ? 'desktop' : 'shim'} ${args.join(' ')}`)
      const version = file.endsWith('.exe') ? 'codex-cli 0.167.0-alpha.3.2' : 'codex-cli 0.133.0'
      return { code: 0, stdout: args[0] === '--version' ? version : 'Logged in using ChatGPT', stderr: '', timedOut: false }
    }
    const d = await detectAgents({ adaptersDir: tmp(), env: { PATH: c.npm, LOCALAPPDATA: c.local }, platform: 'win32', run: run as never })
    expect(d.codex.cliPath).toBe(c.desktopExe)
    expect(d.codex.view.version).toBe('0.167.0-alpha.3.2')
    expect(d.codex.view.path).toBe(c.desktopExe)
    // the sign-in status is asked of the program that will run, nothing else is started
    expect(ran.filter((r) => r.startsWith('desktop')).sort()).toEqual(['desktop --version', 'desktop login status'])
    expect(ran.filter((r) => r.startsWith('shim'))).toEqual(['shim --version'])

    const only = computer(false)
    const d2 = await detectAgents({ adaptersDir: tmp(), env: { PATH: only.npm, LOCALAPPDATA: only.local }, platform: 'win32', run: run as never })
    expect(d2.codex.cliPath).toMatch(/codex\.cmd$/)
    expect(d2.codex.view.version).toBe('0.133.0')
  })
})
