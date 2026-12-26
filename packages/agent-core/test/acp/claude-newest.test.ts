// SPDX-License-Identifier: AGPL-3.0-only
// Two Claude Code copies on one computer. The founder's login-shell PATH held an npm install (2.1.68, March 2026) at /usr/local/bin; a current native one (2.1.92) sat in ~/.local/bin, which only a terminal's own
// shell puts on PATH, so Acira ran the old one and its sign-in was refused at the first request. Detection now asks every copy its own `--version` and hosts the newest. The programs here are stand-in scripts in a
// temp folder (a fake version, a fake "signed out"); no real Claude Code, no sign-in and no request of any kind is run.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectAgents, newestCopy } from '../../src/acp/detect'
import { findAllOnPath } from '../../src/acp/launch'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'acp-claude-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A stand-in `claude`: answers --version with `version` (or fails), `auth status` with a signed-out JSON, logs every call, and answers nothing else (a real request would fail the test). */
function standIn(file: string, log: string, version: string | null): void {
  mkdirSync(join(file, '..'), { recursive: true })
  const body = version === null
    ? 'exit 3'
    : `case "$1" in\n  --version) echo "${version} (Claude Code)";;\n  auth) echo '{"loggedIn":false}';;\n  *) echo "UNEXPECTED $*" >> "${log}"; exit 9;;\nesac`
  writeFileSync(file, `#!/bin/sh\necho "$* # ${file}" >> "${log}"\n${body}\n`)
  chmodSync(file, 0o755)
}

const posix = process.platform === 'win32' ? describe.skip : describe

posix('the newest Claude Code copy is the one Acira hosts', () => {
  function computer(opts: { old?: string | null; native?: string | null; linkNative?: boolean }) {
    const root = tmp(), log = join(root, 'calls.log')
    writeFileSync(log, '')
    const home = join(root, 'home'), npm = join(root, 'usr-local-bin')
    mkdirSync(home, { recursive: true })
    if (opts.old !== undefined) standIn(join(npm, 'claude'), log, opts.old)
    if (opts.native !== undefined) standIn(join(home, '.local', 'bin', 'claude'), log, opts.native)
    if (opts.linkNative) symlinkSync(join(home, '.local', 'bin', 'claude'), join(npm, 'claude-link'))
    // only files inside this temp computer exist: a real /usr/local/bin/claude of the machine running the test is not looked at, let alone run
    const exists = (p: string): boolean => p.startsWith(root) && existsSync(p)
    return { root, exists, log, home, npm, oldPath: join(npm, 'claude'), nativePath: join(home, '.local', 'bin', 'claude'), env: { PATH: `${npm}:/usr/bin:/bin`, HOME: home } as NodeJS.ProcessEnv }
  }

  it('finds every copy: PATH first, then the installers\' folders a GUI-started app does not see, each once', () => {
    const c = computer({ old: '2.1.68', native: '2.1.92' })
    expect(findAllOnPath('claude', { env: c.env, platform: 'linux', exists: c.exists })).toEqual([c.oldPath, c.nativePath])
    // a PATH that already lists ~/.local/bin does not list it twice, and a symlink to a copy is not a second copy
    const both = computer({ old: '2.1.68', native: '2.1.92', linkNative: true })
    expect(findAllOnPath('claude', { env: { ...both.env, PATH: `${both.npm}:${join(both.home, '.local', 'bin')}` }, platform: 'linux', exists: both.exists })).toEqual([both.oldPath, both.nativePath])
  })

  it('hosts 2.1.92 from ~/.local/bin over the PATH copy 2.1.68, says so in the view, and lists the old copy; only --version and auth status are run, on the one that is used', async () => {
    const c = computer({ old: '2.1.68', native: '2.1.92' })
    const d = await detectAgents({ adaptersDir: tmp(), env: c.env, platform: process.platform, exists: c.exists })
    expect(d.claude.cliPath).toBe(c.nativePath)
    expect(d.claude.view.path).toBe(c.nativePath)
    expect(d.claude.view.version).toBe('2.1.92')
    expect(d.claude.view.otherCopies).toEqual([{ path: c.oldPath, version: '2.1.68' }])
    const calls = readFileSync(c.log, 'utf8').trim().split('\n')
    expect(calls.filter((l) => l.includes(c.oldPath))).toEqual([`--version # ${c.oldPath}`])
    expect(calls.filter((l) => l.includes(c.nativePath)).sort()).toEqual([`--version # ${c.nativePath}`, `auth status # ${c.nativePath}`])
    expect(calls.some((l) => l.includes('UNEXPECTED'))).toBe(false)
  })

  it('the PATH copy stays when it is the newest, or when the other cannot say a version; a lone copy has no list', async () => {
    const newerOnPath = computer({ old: '2.1.99', native: '2.1.92' })
    expect((await detectAgents({ adaptersDir: tmp(), env: newerOnPath.env, platform: process.platform, exists: newerOnPath.exists })).claude.view.path).toBe(newerOnPath.oldPath)
    const broken = computer({ old: '2.1.68', native: null })
    const b = await detectAgents({ adaptersDir: tmp(), env: broken.env, platform: process.platform, exists: broken.exists })
    expect(b.claude.view.path).toBe(broken.oldPath)
    expect(b.claude.view.otherCopies).toEqual([{ path: broken.nativePath }])
    const lone = computer({ old: '2.1.68' })
    const l = await detectAgents({ adaptersDir: tmp(), env: lone.env, platform: process.platform, exists: lone.exists })
    expect(l.claude.view.path).toBe(lone.oldPath)
    expect(l.claude.view.otherCopies).toBeUndefined()
  })

  it('a tie goes to the copy the login shell would run (PATH order)', async () => {
    const c = computer({ old: '2.1.92', native: '2.1.92' })
    expect((await detectAgents({ adaptersDir: tmp(), env: c.env, platform: process.platform, exists: c.exists })).claude.view.path).toBe(c.oldPath)
  })

  it('newestCopy ranks releases above pre-releases and ignores a copy that failed', async () => {
    const run = async (file: string) => (file === 'a' ? { code: 0, stdout: '2.2.0-beta.1', stderr: '', timedOut: false } : file === 'b' ? { code: 0, stdout: '2.2.0 (Claude Code)', stderr: '', timedOut: false } : { code: 1, stdout: '9.9.9', stderr: '', timedOut: false })
    expect((await newestCopy(['a', 'b', 'c'], run)).best).toBe(1)
  })
})

describe('Windows: the npm folder and ~/.local/bin are looked at too', () => {
  it('lists the copies in %APPDATA%\\npm and %USERPROFILE%\\.local\\bin that the PATH of a GUI app lacks', () => {
    const files = new Set(['C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd', 'C:\\Users\\a\\.local\\bin\\claude.exe'])
    const out = findAllOnPath('claude', { env: { PATH: 'C:\\Windows', APPDATA: 'C:\\Users\\a\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\a' }, platform: 'win32', exists: (p) => files.has(p) })
    expect(out).toEqual(['C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd', 'C:\\Users\\a\\.local\\bin\\claude.exe'])
  })
})
