// SPDX-License-Identifier: AGPL-3.0-only
// Starting the person's coding-agent CLI (and its ACP adapter) as a child process, safely and on every OS.
//
// Portions are adapted from BrowserOS apps/server/src/lib/agents/host-acp/{launcher,resolve-login-path,parse-command}.ts
// (Copyright 2025 BrowserOS, SPDX-License-Identifier: AGPL-3.0-or-later), ported into Acira under AGPL-3.0: the login-shell PATH merge for GUI-launched apps (resolveLoginShellPath / mergePath) and
// the command-line splitter (splitCommandLine). Rewritten around Acira's own types; see THIRD_PARTY_NOTICES.md.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, posix, win32 } from 'node:path'
import { refusedOnWindows } from '../mcp/spawn-direct'
import { systemTool } from './system-tool'
import type { AcpAgentDef } from './types'

// ------------------------------------------------------------------------------------------------------------
// PATH lookup
// ------------------------------------------------------------------------------------------------------------

const WIN_EXTS = ['.exe', '.cmd', '.bat', '.com']

function pathKey(env: NodeJS.ProcessEnv): string | undefined {
  return Object.keys(env).find((k) => k.toLowerCase() === 'path')
}

export interface PathDeps {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  exists?: (p: string) => boolean
  /** Lists a folder (tests); used for the nvm Node versions of the macOS / Linux fallback folders. */
  list?: (dir: string) => string[]
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** The folders of PATH (under whatever spelling the system uses for the name), quotes taken off: the one place PATH is read by a computed name. */
function pathDirsOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const key = pathKey(env)
  return (key ? env[key] ?? '' : '').split(platform === 'win32' ? ';' : ':').filter(Boolean).map((d) => d.replace(/^"|"$/g, ''))
}

/** First match of `command` on PATH (".exe/.cmd/.bat" on Windows), or undefined. Reads no file contents. */
export function findOnPath(command: string, deps: PathDeps = {}): string | undefined {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? isFile
  const dirs = pathDirsOf(env, platform)
  // Windows: the npm shims are claude.cmd / codex.cmd; the bare name (a POSIX shell script) is not runnable by CreateProcess.
  const names = platform === 'win32' ? WIN_EXTS.map((e) => command + e) : [command]
  const joinFor = platform === 'win32' ? win32.join : posix.join
  for (const dir of dirs) {
    for (const name of names) {
      const full = joinFor(dir.replace(/^"|"$/g, ''), name)
      if (exists(full)) return full
    }
  }
  // macOS / Linux: an app started from the Dock or Finder inherits a minimal PATH (no Homebrew, no ~/.local/bin, no nvm), so the person's own CLI would look "not installed".
  // After the real PATH has failed, the folders those CLIs are installed into are looked at too (a lookup of existing files only; nothing is run from here).
  if (platform !== 'win32') {
    for (const dir of posixFallbackDirs(env, deps.list)) {
      for (const name of names) {
        const full = posix.join(dir, name)
        if (exists(full)) return full
      }
    }
  }
  return undefined
}

/**
 * Every copy of `command` the person has, in the order a person would try them: PATH first, then the folders its installers use (macOS / Linux: posixFallbackDirs; Windows: the npm global
 * folder, ~/.local/bin and ~/.claude/local, which the PATH of a GUI-launched app often lacks). Existing files only, each once (a symlink to a copy already listed is not a second copy); nothing is run
 * or read from here. detect.ts asks each one its own --version and uses the newest.
 */
export function findAllOnPath(command: string, deps: PathDeps & { real?: (p: string) => string } = {}): string[] {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? isFile
  const real = deps.real ?? ((p: string) => { try { return realpathSync(p) } catch { return p } })
  const win = platform === 'win32'
  const joinFor = win ? win32.join : posix.join
  const names = win ? WIN_EXTS.map((e) => command + e) : [command]
  const dirs = pathDirsOf(env, platform)
  if (win) {
    const home = env.USERPROFILE
    for (const d of [env.APPDATA ? win32.join(env.APPDATA, 'npm') : '', home ? win32.join(home, '.local', 'bin') : '', home ? win32.join(home, '.claude', 'local') : '']) if (d && !dirs.includes(d)) dirs.push(d)
  } else {
    for (const d of posixFallbackDirs(env, deps.list)) if (!dirs.includes(d)) dirs.push(d)
  }
  const out: string[] = [], seen = new Set<string>()
  for (const dir of dirs) {
    for (const name of names) {
      const full = joinFor(dir, name)
      if (!exists(full)) continue
      const r = win ? full.toLowerCase() : real(full)
      if (seen.has(r)) continue
      seen.add(r)
      out.push(full)
    }
  }
  return out
}

/**
 * Where coding-agent CLIs and npm / Node live on macOS and Linux when the PATH of a GUI-launched app does not list them: Homebrew (Apple silicon and Intel), ~/.local/bin (the Claude Code
 * installer), ~/.claude/local, the npm / bun / volta / cargo user prefixes and the newest nvm Node's bin folder. Order = priority; the caller checks each for the file.
 */
export function posixFallbackDirs(env: NodeJS.ProcessEnv = process.env, list: (dir: string) => string[] = (d) => readdirSync(d)): string[] {
  const home = env.HOME || (() => { try { return homedir() } catch { return '' } })()
  const out: string[] = []
  const add = (d: string | undefined): void => { if (d && d.startsWith('/') && !out.includes(d)) out.push(d) }
  if (home) {
    add(posix.join(home, '.local', 'bin'))
    add(posix.join(home, '.claude', 'local'))
  }
  add('/opt/homebrew/bin')
  add('/usr/local/bin')
  add('/home/linuxbrew/.linuxbrew/bin')
  if (home) {
    add(posix.join(home, '.npm-global', 'bin'))
    add(posix.join(home, '.bun', 'bin'))
    add(posix.join(home, '.volta', 'bin'))
    add(posix.join(home, '.cargo', 'bin'))
    try {
      const root = posix.join(env.NVM_DIR || posix.join(home, '.nvm'), 'versions', 'node')
      const versions = list(root).filter((v) => /^v\d+/.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      for (const v of versions.slice(0, 4)) add(posix.join(root, v, 'bin'))
    } catch {
      /* no nvm */
    }
  }
  return out
}

/**
 * The real executable behind an npm shim, when the vendor ships one (Claude Code on Windows: node_modules/@anthropic-ai/claude-code/bin/claude.exe next
 * to claude.cmd). Used for CLAUDE_CODE_EXECUTABLE so the adapter drives the person's OWN installed CLI.
 */
export function realBinaryOf(cli: string, shimPath: string, deps: PathDeps = {}): string {
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? isFile
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(shimPath)) return shimPath
  const dir = win32.dirname(shimPath)
  const candidates: Record<string, string[]> = {
    claude: [win32.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')],
    codex: [],
    gemini: [],
    opencode: [],
    hermes: [],
  }
  for (const c of candidates[cli] ?? []) if (exists(c)) return c
  return shimPath
}

// ------------------------------------------------------------------------------------------------------------
// Login-shell PATH (macOS / Linux GUI apps inherit a minimal PATH)
// ------------------------------------------------------------------------------------------------------------

let loginPathCache: string | null | undefined

/** The PATH of the user's login shell (homebrew, nvm, ~/.local/bin ...); undefined on Windows or when unavailable. Cached. */
export function resolveLoginShellPath(options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; run?: typeof spawnSync } = {}): string | undefined {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') return undefined
  if (loginPathCache !== undefined) return loginPathCache ?? undefined
  const shell = options.env?.SHELL ?? process.env.SHELL ?? '/bin/bash'
  const run = options.run ?? spawnSync
  try {
    const result = run(shell, ['-lc', 'printf %s "$PATH"'], { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] })
    const path = typeof result.stdout === 'string' ? result.stdout.trim() : ''
    loginPathCache = path.length > 0 ? path : null
  } catch {
    loginPathCache = null
  }
  return loginPathCache ?? undefined
}

export function resetLoginShellPathCache(): void {
  loginPathCache = undefined
}

/** Prepend the login-shell PATH to the inherited PATH, de-duplicated. */
export function mergePath(loginPath: string, inheritedPath: string, sep = delimiter): string {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const entry of `${loginPath}${sep}${inheritedPath}`.split(sep)) {
    if (!entry || seen.has(entry)) continue
    seen.add(entry)
    merged.push(entry)
  }
  return merged.join(sep)
}

// ------------------------------------------------------------------------------------------------------------
// Windows .cmd shims
// ------------------------------------------------------------------------------------------------------------

/**
 * Founder ruling, 3 Dec 2026: the agent never starts cmd.exe (tests/no-script-host.test.cjs: Acira starts no script host on Windows). A `.cmd` / `.bat` file (npm's wrappers of claude, codex, gemini) cannot be
 * started without it, so it is refused with this sentence; a native `.exe` starts directly. `realBinaryOf` still finds the real `claude.exe` behind npm's wrapper.
 */
export const WINDOWS_SHIM_REFUSAL = 'This program starts through the Windows command prompt (a .cmd or .bat file), which Acira never uses. Install its native .exe version and Acira will start it directly.'

export interface SpawnSpec {
  command: string
  args: string[]
  windowsVerbatimArguments: boolean
  /** Set when the program cannot be started without a command prompt: do not start it, say this instead. */
  refused?: string
}

/** What to hand to child_process.spawn for `file args...`: always the file itself, never a shell. A .cmd/.bat file on Windows is refused (see WINDOWS_SHIM_REFUSAL). */
export function spawnSpecFor(file: string, args: string[], platform: NodeJS.Platform = process.platform, _env: NodeJS.ProcessEnv = process.env): SpawnSpec {
  if (platform === 'win32' && refusedOnWindows(file)) return { command: file, args, windowsVerbatimArguments: false, refused: WINDOWS_SHIM_REFUSAL }
  return { command: file, args, windowsVerbatimArguments: false }
}

/** Split a command line into argv honouring single and double quotes (backslashes stay literal, so Windows paths survive). */
export function splitCommandLine(command: string): string[] {
  const argv: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let hasToken = false
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (hasToken) {
        argv.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (quote) throw new Error('Command has an unterminated quote')
  if (hasToken) argv.push(current)
  return argv
}

// ------------------------------------------------------------------------------------------------------------
// Environment of the child
// ------------------------------------------------------------------------------------------------------------

/** Keys the person's own CLI may legitimately read for its login. */
const VENDOR_KEYS = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_APPLICATION_CREDENTIALS'])

/**
 * Q-SEC (security board #8b): an ALLOWLIST, not a name filter. The CLI gets only what it needs to run (where the system, its home, temp and
 * config folders are; locale; proxy and CA settings to reach its vendor) and to sign in to its own vendor. Everything else the person has in
 * their environment (AWS_ACCESS_KEY_ID, GITHUB_PAT, a database URL, Acira's and Electron's own variables) never reaches it.
 */
const RUN_KEYS = new Set([
  // where things are (Windows, macOS, Linux)
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ALLUSERSPROFILE', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES',
  'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'PUBLIC', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS', 'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS', 'USER', 'LOGNAME', 'SHELL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  // locale and terminal
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ', 'TERM',
  // reaching the vendor from a company network
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE',
  // the CLIs' own settings folders
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME',
])
/** The CLIs' own non-secret settings (model, region, a cloud provider switch); AWS_* only when Claude Code is set to use Bedrock. */
const RUN_PREFIXES = ['CLAUDE_CODE_', 'ANTHROPIC_', 'CLOUD_ML_']
const BEDROCK_KEYS = new Set(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_REGION', 'AWS_PROFILE', 'AWS_BEARER_TOKEN_BEDROCK'])

/**
 * The environment the CLI starts with: the allowlisted part of the person's own (it needs HOME / APPDATA / PATH to find its login), plus the CLI's
 * own vendor login. Acira's and Electron's variables never pass, even under an allowed prefix.
 */
export function childEnvironment(base: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  const bedrock = Object.entries(base).some(([k, v]) => k.toUpperCase() === 'CLAUDE_CODE_USE_BEDROCK' && !!v && v !== '0')
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue
    const up = k.toUpperCase()
    if (up.startsWith('ACIRA_') || up.startsWith('ELECTRON_')) continue
    const allowed = RUN_KEYS.has(up) || VENDOR_KEYS.has(up) || RUN_PREFIXES.some((p) => up.startsWith(p)) || (bedrock && BEDROCK_KEYS.has(up))
    if (allowed) out[k] = v
  }
  const login = resolveLoginShellPath({ platform })
  if (login) {
    const key = pathKey(out) ?? 'PATH'
    out[key] = mergePath(login, out[key] ?? '')
  }
  // `NO_BROWSER`: the adapters must never open a browser window for a sign-in of their own (the person signs in with the CLI in a terminal).
  out.NO_BROWSER = '1'
  for (const [k, v] of Object.entries(extra)) out[k] = v
  return out
}

// ------------------------------------------------------------------------------------------------------------
// Running and stopping
// ------------------------------------------------------------------------------------------------------------

export interface CaptureResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  error?: string
}

/** Run a short command and capture its output (version, login status). Kills it on timeout; never throws. */
export function runCapture(file: string, args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform; maxBytes?: number } = {}): Promise<CaptureResult> {
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  const spec = spawnSpecFor(file, args, platform, env)
  if (spec.refused) return Promise.resolve({ code: null, stdout: '', stderr: '', timedOut: false, error: spec.refused })
  const max = opts.maxBytes ?? 64 * 1024
  return new Promise<CaptureResult>((resolve) => {
    let child: ChildProcess
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const finish = (r: Partial<CaptureResult>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: null, stdout, stderr, timedOut, ...r })
    }
    try {
      child = spawn(spec.command, spec.args, { env, cwd: opts.cwd, windowsHide: true, windowsVerbatimArguments: spec.windowsVerbatimArguments, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, error: e instanceof Error ? e.message : 'spawn failed' })
      return
    }
    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child, platform)
      finish({})
    }, opts.timeoutMs ?? 8_000)
    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < max) stdout += d.toString('utf8')
    })
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < max) stderr += d.toString('utf8')
    })
    child.once('error', (e) => finish({ error: e.message }))
    child.once('close', (code) => finish({ code }))
  })
}

/** Kill the child AND everything it started (cmd.exe -> node -> the CLI on Windows). Idempotent, never throws; the Windows tree kill runs beside the main loop. */
export function killProcessTree(child: ChildProcess | undefined, platform: NodeJS.Platform = process.platform): void {
  if (!child || child.pid === undefined || child.exitCode !== null) return
  try {
    if (platform === 'win32') {
      // beside the main loop (a synchronous taskkill held the whole main process for up to 4 s: REAL53); the direct child falls back to a plain kill when taskkill cannot run
      // the root is killed by ITS handle, and only when taskkill did not take it (taskkill finds the tree from the live root, so the root is never killed first)
      const alone = (): void => { try { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') } catch { /* gone */ } }
      // taskkill by its full path in the system folder (system-tool.ts); when it is not there it cannot run, and nothing else is tried in its place
      const taskkill = systemTool('taskkill.exe')
      if (!taskkill) alone()
      else {
        const k = spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        k.once('error', alone)
        k.once('exit', (code) => { if (code !== 0) alone() })
        k.unref()
      }
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      /* already gone */
    }
  }
}

// ------------------------------------------------------------------------------------------------------------
// Which command speaks ACP
// ------------------------------------------------------------------------------------------------------------

export interface AdapterContext {
  /** Acira's own writable folder for adapter packages: <data>/acp-adapters (an npm fallback install, or the bundled tree copied there plus the Claude SDK). */
  adaptersDir: string
  /** The adapters that ship inside the installed app (resources/acp-adapters): read-only, preferred when complete. */
  bundledDir?: string
  /** The CLI as found on PATH. */
  cliPath?: string
  platform?: NodeJS.Platform
  exists?: (p: string) => boolean
  /** Gemini: the flag this version understands (`--acp` or the older `--experimental-acp`). */
  geminiFlag?: string
  /** Gemini: this version accepts `--allowed-mcp-server-names` (so the person's own other MCP servers stay out of the session). */
  geminiAllowMcp?: boolean
  /** The executable that runs a Node script when it is NOT run in an Electron utility process (plain Node, tests, dev). */
  nodeExec?: { file: string; env: Record<string, string> }
}

export interface AdapterLaunch {
  command: string
  args: string[]
  env: Record<string, string>
  /** `bundled`: shipped in the app; `installed`: under Acira's data folder; `native`: the CLI's own ACP mode. */
  source: 'bundled' | 'installed' | 'native'
  /** A Node script (the adapter's entry). In Electron's main process it runs in a utility process (the RunAsNode fuse is off in the installer). */
  nodeScript?: string
}

export function defaultNodeExec(): { file: string; env: Record<string, string> } {
  return { file: process.execPath, env: {} }
}

/**
 * Each agent has its OWN package tree under a root (`<root>/claude/node_modules/...`, `<root>/codex/node_modules/...`), in the shipped folder and in Acira's
 * data folder alike: setting up Claude Code then copies only what the Claude adapter needs.
 */
export function agentTreeDir(def: Pick<AcpAgentDef, 'id'>, root: string): string {
  return join(root, def.id)
}

/** Where the adapter package's entry file is, in the tree of this agent under `root`. */
export function adapterEntry(def: AcpAgentDef, root: string): string | undefined {
  if (def.adapter.kind !== 'npm') return undefined
  return join(agentTreeDir(def, root), 'node_modules', ...def.adapter.pkg.split('/'), 'dist', 'index.js')
}

/** Anthropic's Agent SDK: the Claude adapter cannot start without it, and Acira may not redistribute it, so it is fetched on the person's click (service.ts). */
export const CLAUDE_SDK_PKG = '@anthropic-ai/claude-agent-sdk'

export function claudeSdkDir(root: string): string {
  return join(root, 'claude', 'node_modules', ...CLAUDE_SDK_PKG.split('/'))
}

/** The adapter's entry file exists in `dir` AND everything it needs to start is there too (the Claude adapter needs the Agent SDK). */
export function adapterComplete(def: AcpAgentDef, dir: string, exists: (p: string) => boolean = existsSync): boolean {
  const entry = adapterEntry(def, dir)
  if (!entry || !exists(entry)) return false
  if (def.id === 'claude') return exists(join(claudeSdkDir(dir), 'package.json'))
  return true
}

/** The adapter to run: Acira's own folder first (a completed set-up), else the one shipped in the app; undefined when neither is complete. */
export function findAdapter(def: AcpAgentDef, ctx: Pick<AdapterContext, 'adaptersDir' | 'bundledDir' | 'exists'>): { entry: string; dir: string; source: 'bundled' | 'installed' } | undefined {
  const exists = ctx.exists ?? existsSync
  for (const [dir, source] of [[ctx.adaptersDir, 'installed'], [ctx.bundledDir, 'bundled']] as const) {
    if (dir && adapterComplete(def, dir, exists)) return { entry: adapterEntry(def, dir)!, dir, source }
  }
  return undefined
}

/** The command that starts this agent in ACP mode, or undefined when the adapter is not set up / the CLI is missing. Never downloads anything. */
export function resolveAdapterLaunch(def: AcpAgentDef, ctx: AdapterContext): AdapterLaunch | undefined {
  const exists = ctx.exists ?? existsSync
  if (def.adapter.kind === 'native') {
    if (!ctx.cliPath) return undefined
    // Gemini changed its flag (--acp / --experimental-acp) and can keep the person's other MCP servers out; opencode and Hermes use a plain `acp` subcommand.
    if (def.id !== 'gemini') return { command: ctx.cliPath, args: [...def.adapter.args], env: {}, source: 'native' }
    const flag = ctx.geminiFlag ?? def.adapter.args[0]!
    return { command: ctx.cliPath, args: [flag, ...(ctx.geminiAllowMcp ? ['--allowed-mcp-server-names', 'acira'] : [])], env: {}, source: 'native' }
  }
  const found = findAdapter(def, ctx)
  if (!found) return undefined
  const node = ctx.nodeExec ?? defaultNodeExec()
  const env: Record<string, string> = { ...node.env }
  if (ctx.cliPath) {
    // The adapter drives the person's OWN installed CLI, with the person's own login.
    if (def.id === 'claude') env.CLAUDE_CODE_EXECUTABLE = realBinaryOf('claude', ctx.cliPath, { platform: ctx.platform, exists })
    if (def.id === 'codex') env.CODEX_PATH = ctx.cliPath
  }
  return { command: node.file, args: [found.entry], env, source: found.source, nodeScript: found.entry }
}
