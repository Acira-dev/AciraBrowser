// SPDX-License-Identifier: AGPL-3.0-only
// The user's own coding-agent CLI. Founder ruling, 3 Dec 2026: the agent never starts cmd.exe, so a Windows `.cmd` / `.bat` shim (claude.cmd, codex.cmd, gemini.cmd, npm.cmd) is REFUSED by spawnSpecFor
// with a plain sentence, and a native .exe starts directly. Every argument is a FIXED constant or a path Acira resolved itself.
// The task text, the prompt and everything a page or a model says travel over the child's stdio (ACP JSON-RPC), never in argv (host.test.ts: "fixed argv only").
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectAgents, geminiFlagsFrom } from '../../src/acp/detect'
import { resolveAdapterLaunch, spawnSpecFor, WINDOWS_SHIM_REFUSAL } from '../../src/acp/launch'
import { ACP_AGENTS } from '../../src/acp/types'

const SRC = join(__dirname, '..', '..', 'src')
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const p = join(dir, name); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(name) ? [p] : [] })
const rel = (p: string): string => p.slice(SRC.length + 1).replace(/\\/g, '/')
const sources = walk(SRC).map((p) => ({ file: rel(p), text: readFileSync(p, 'utf8') }))
const callSites = (pattern: RegExp): string[] => sources.filter((s) => pattern.test(s.text)).map((s) => s.file).sort()

describe('the .cmd shim path of the user\'s own coding-agent CLI', () => {
  it.skipIf(process.platform !== 'win32')('every argv handed to a detected CLI is a fixed constant; the file is a path found on PATH (real .cmd files in a folder whose name has an &)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acp-a&b-'))
    try {
      for (const name of ['claude', 'codex', 'gemini', 'npm']) writeFileSync(join(dir, `${name}.cmd`), '@echo off\r\n')
      const calls: Array<{ file: string; args: string[] }> = []
      const run = async (file: string, args: string[]) => { calls.push({ file, args }); return { code: 0, stdout: 'claude 2.1.0 (--acp) logged in with ChatGPT', stderr: '', timedOut: false } }
      await detectAgents({ env: { Path: dir }, platform: 'win32', run, adaptersDir: join(dir, 'adapters'), selected: undefined } as never)
      const shapes = new Set(calls.map((c) => JSON.stringify(c.args)))
      expect(shapes.size).toBeGreaterThan(0)
      for (const shape of shapes) expect([JSON.stringify(['--version']), JSON.stringify(['auth', 'status']), JSON.stringify(['login', 'status']), JSON.stringify(['--help'])]).toContain(shape)
      for (const c of calls) expect(c.file.toLowerCase()).toMatch(/\\(claude|codex|gemini)\.cmd$/)
      expect(calls.every((c) => c.file.startsWith(dir))).toBe(true) // resolved from PATH, nothing else
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('what a CLI prints cannot become an argument: the Gemini ACP flag is one of two constants whatever its --help says', () => {
    const hostile = '--acp && calc.exe ^ "x" %PATH% --experimental-acp $(id) --allowed-mcp-server-names'
    const f = geminiFlagsFrom(hostile)
    expect(['--acp', '--experimental-acp', undefined]).toContain(f.flag)
    expect(geminiFlagsFrom('nothing here')).toEqual({ allowMcp: false })
    const gemini = ACP_AGENTS.gemini
    const launch = resolveAdapterLaunch(gemini, { cliPath: 'C:\\npm\\gemini.cmd', geminiFlag: f.flag, geminiAllowMcp: f.allowMcp, adaptersDir: '', bundledDir: '', platform: 'win32', exists: () => false } as never)
    expect(launch?.command).toBe('C:\\npm\\gemini.cmd')
    expect(launch?.args.filter((a) => !['--acp', '--experimental-acp', '--allowed-mcp-server-names', 'acira'].includes(a))).toEqual([])
  })

  it('the adapters Acira installs for the other two come from constants (package name and exact version), never from the task', () => {
    for (const def of Object.values(ACP_AGENTS)) {
      if (def.adapter.kind !== 'npm') continue
      expect(def.adapter.pkg).toMatch(/^@?[a-z0-9][a-z0-9._/-]*$/)
      expect(def.adapter.range.replace(/^[\^~]/, '')).toMatch(/^\d+\.\d+\.\d+$/)
    }
  })

  it('a .cmd/.bat file on Windows is REFUSED (never cmd.exe, whatever ComSpec says); an .exe, and every other platform, starts directly', () => {
    for (const file of ['C:\\Users\\a&b (x)\\claude.cmd', 'C:\\npm\\codex.BAT']) {
      const spec = spawnSpecFor(file, ['--version', 'x y'], 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' })
      expect(spec.refused).toBe(WINDOWS_SHIM_REFUSAL)
      expect(spec.command).toBe(file) // never the command prompt
      expect(spec.args).toEqual(['--version', 'x y'])
    }
    expect(spawnSpecFor('C:\\x\\claude.cmd', [], 'linux').refused).toBeUndefined() // a file with that name elsewhere is just a file
    expect(spawnSpecFor('C:\\npm\\claude.exe', ['--version'], 'win32')).toEqual({ command: 'C:\\npm\\claude.exe', args: ['--version'], windowsVerbatimArguments: false })
    expect(spawnSpecFor('/usr/bin/claude', ['--version'], 'linux')).toEqual({ command: '/usr/bin/claude', args: ['--version'], windowsVerbatimArguments: false })
  })

  it('the only callers: spawnSpecFor is used by the two spawners in acp/, runCapture by CLI detection and the adapter set-up, and nothing in the product injects a launch command (launchOverride is a test seam)', () => {
    expect(callSites(/\bspawnSpecFor\(/)).toEqual(['acp/launch.ts', 'acp/proc.ts'])
    expect(callSites(/\brunCapture\(/)).toEqual(['acp/detect.ts', 'acp/launch.ts', 'acp/service.ts'])
    expect(callSites(/windowsCmdArgv|\bcmd\.exe\b|\/d['", ]+\/s['", ]+\/c/i).filter((f) => f !== 'acp/launch.ts' && f !== 'mcp/spawn-direct.ts')).toEqual([]) // nothing in the agent starts the command prompt
    const adapters = sources.find((s) => s.file === 'acp/service.ts')!.text
    expect(adapters).toMatch(/runCapture\(npm, \['install', '--prefix', tree, '--no-audit', '--no-fund', '--omit=optional', '--ignore-scripts', '--loglevel=error', `\$\{def\.adapter\.pkg\}@\$\{exact\}`\]/)
    const host = sources.find((s) => s.file === 'acp/host.ts')!.text
    expect(host).toMatch(/command: launch\.command,\s*\n?\s*args: launch\.args,/)
    for (const s of sources) if (!/^acp\/(host|service)\.ts$|^compose\.ts$/.test(s.file)) expect(s.text, s.file).not.toMatch(/launchOverride/)
  })
})
