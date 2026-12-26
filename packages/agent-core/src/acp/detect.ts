// SPDX-License-Identifier: AGPL-3.0-only
// Finds the person's coding-agent CLIs and says honestly what state each is in. Detection asks the CLI itself (`--version`, its own
// status command) and looks at PATH; it never opens a credential file, never prints an e-mail address and never starts a model call.

import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { adapterEntry, findAdapter, findAllOnPath, findOnPath, runCapture, resolveAdapterLaunch, type AdapterContext, type CaptureResult } from './launch'
import { ownSettingsLines, type OwnConfigDeps } from './own-config'
import { ACP_AGENT_IDS, ACP_AGENTS, isolationFor, setupLinesFor, type AcpAgentDef, type AcpAgentId, type AcpAgentStatus, type AcpAgentView } from './types'

export interface DetectDeps {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Acira's folder for adapter packages. */
  adaptersDir: string
  /** The adapters shipped inside the app (resources/acp-adapters), when present. */
  bundledDir?: string
  exists?: (p: string) => boolean
  /** Test seam. */
  run?: (file: string, args: string[], opts?: { timeoutMs?: number }) => Promise<CaptureResult>
  /** Test seam: the currently selected engine. */
  selected?: AcpAgentId | ''
  /** R101 S2: the person's home folder and the read-only file seams of the agent's own settings (acp/own-config.ts). */
  home?: string
  ownRead?: OwnConfigDeps['read']
  ownList?: OwnConfigDeps['list']
}

/** What detection knows beyond the view (the launch command is resolved from it at run time). */
export interface DetectedAgent {
  view: AcpAgentView
  cliPath?: string
  geminiFlag?: string
  geminiAllowMcpFlag?: boolean
}

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, 120)
}

/** "2.1.119 (Claude Code)" / "codex-cli 0.133.0" / "0.38.1" -> "2.1.119" */
export function versionOf(out: string): string | undefined {
  const m = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.\-]+)?)/.exec(out)
  return m?.[1]
}

/** Claude Code's own `auth status` prints JSON; keep only whether it is signed in and which plan. */
export function parseClaudeStatus(stdout: string): { login: 'signed_in' | 'signed_out' | 'unknown'; plan?: string } {
  try {
    const j = JSON.parse(stdout) as { loggedIn?: unknown; subscriptionType?: unknown }
    if (j.loggedIn === true) return { login: 'signed_in', ...(typeof j.subscriptionType === 'string' && /^[a-z0-9_ -]{1,24}$/i.test(j.subscriptionType) ? { plan: j.subscriptionType } : {}) }
    if (j.loggedIn === false) return { login: 'signed_out' }
  } catch {
    /* not JSON: an older CLI */
  }
  return { login: 'unknown' }
}

/**
 * O5: ONLY the words "Not logged in" mean signed out. Any other non-zero exit, a crash, a timeout or a CLI that does not know the command says nothing about the login: it is "unknown" (which has its own plain
 * sentence: "Acira cannot tell whether you are signed in"), so a working login is never reported as lapsed.
 */
export function parseCodexStatus(r: CaptureResult): { login: 'signed_in' | 'signed_out' | 'unknown'; plan?: string } {
  const text = `${r.stdout}\n${r.stderr}`
  if (/not logged in/i.test(text)) return { login: 'signed_out' }
  if (r.code === 0 && /logged in/i.test(text)) return { login: 'signed_in', ...(/chatgpt/i.test(text) ? { plan: 'ChatGPT' } : /api key/i.test(text) ? { plan: 'API key' } : {}) }
  return { login: 'unknown' }
}

/** Which ACP flag this Gemini CLI understands, from its own --help text. */
export function geminiFlagsFrom(help: string): { flag?: string; allowMcp: boolean } {
  const allowMcp = /--allowed-mcp-server-names/.test(help)
  if (/--acp(?![\w-])/.test(help)) return { flag: '--acp', allowMcp }
  if (/--experimental-acp/.test(help)) return { flag: '--experimental-acp', allowMcp }
  return { allowMcp }
}

function guidanceFor(def: AcpAgentDef, status: AcpAgentStatus, a: { login: AcpAgentView['login']; version?: string }): string {
  switch (status) {
    case 'ready':
      return a.login === 'unknown'
        ? `${def.name} is installed. Acira cannot tell whether you are signed in; if a task does not start, ${def.loginHint.charAt(0).toLowerCase()}${def.loginHint.slice(1)}`
        : `${def.name} is installed and signed in. It uses your own login; Acira never sees it.`
    case 'not_installed':
      return `${def.name} is not installed on this computer. ${def.installHint}`
    case 'needs_login':
      return `${def.name} is installed but not signed in. ${def.loginHint}`
    case 'needs_setup':
      return def.id === 'claude'
        ? `One click to finish: Acira downloads Anthropic's Agent SDK once (about 5 MB, from the npm registry) into its own folder so it can talk to your Claude Code. Nothing is installed globally.`
        : `One click to finish: Acira adds a small connector for ${def.name} in its own folder (nothing is installed globally, and it is removed with Acira).`
    case 'needs_node':
      return `Acira needs Node.js (npm) once to set up the connector for ${def.name}. Install Node.js from nodejs.org, then press Check again.`
    case 'needs_update':
      return `This version of ${def.name}${a.version ? ` (${a.version})` : ''} is too old to be used from another app. Update it, then press Check again.`
  }
}

/**
 * The runner the quick "Found on this computer" scan (providers/detect.ts) uses for a program's own `--version` / status command. It lives here so every
 * process Acira starts for a coding-agent CLI is started from acp/ (test/acp/spawn-argv.test.ts pins the call sites).
 */
export function captureRunner(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): (file: string, args: string[], opts?: { timeoutMs?: number }) => Promise<CaptureResult> {
  return (file, args, opts) => runCapture(file, args, { timeoutMs: opts?.timeoutMs ?? 1_500, env, platform })
}

/** 0.167.0-alpha.3.2 -> [0,167,0]; a release ranks above a pre-release of the same numbers. */
export function versionRank(v: string | undefined): number[] {
  const m = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/.exec(v ?? '')
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1] : [-1, 0, 0, 0]
}
const newer = (a: string | undefined, b: string | undefined): boolean => {
  const x = versionRank(a), y = versionRank(b)
  for (let i = 0; i < 4; i++) if (x[i]! !== y[i]!) return x[i]! > y[i]!
  return false
}

/** Asks each copy of a CLI its own `--version` and says which is the newest one that answered (the first wins a tie, so the PATH order decides between equals). Runs nothing else. */
export async function newestCopy(all: string[], run: (file: string, args: string[], opts: { timeoutMs?: number }) => Promise<CaptureResult>, timeoutMs = 10_000): Promise<{ best: number; results: Array<CaptureResult | undefined>; versions: Array<string | undefined> }> {
  const results = await Promise.all(all.map((p) => run(p, ['--version'], { timeoutMs }).catch(() => undefined)))
  const versions = results.map((r) => (r && !r.timedOut && r.code === 0 ? versionOf(`${r.stdout}\n${r.stderr}`) : undefined))
  let best = 0
  for (let i = 1; i < all.length; i++) if (newer(versions[i], versions[best])) best = i
  return { best, results, versions }
}

/**
 * R101 conn: more than one Codex can be installed (the founder's PATH held an npm shim 0.133.0 from May 2026, which the ChatGPT account refuses every model for, while the Codex desktop app's own,
 * current program sat in its folder). The program on PATH comes first; the one the Codex desktop app ships (Windows: AppData\Local\OpenAI\Codex\bin\<id>\codex.exe) is a candidate too and the NEWEST of
 * them is used. Only a folder the desktop app itself owns is looked at; nothing is read from it but the program's own --version.
 */
export function otherCodexPrograms(o: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; exists: (p: string) => boolean; list?: (dir: string) => string[] }): string[] {
  if (o.platform !== 'win32') return []
  // the person's own local app data (a redirected LOCALAPPDATA, as in a test profile, is looked at too)
  const roots = [...new Set([o.env.LOCALAPPDATA, o.env.USERPROFILE ? join(o.env.USERPROFILE, 'AppData', 'Local') : undefined].filter((x): x is string => !!x))]
  const out: string[] = []
  for (const local of roots) {
    const bin = join(local, 'OpenAI', 'Codex', 'bin')
    try {
      for (const d of (o.list ?? ((x: string) => readdirSync(x)))(bin).slice(0, 8)) {
        const p = join(bin, d, 'codex.exe')
        if (o.exists(p)) out.push(p)
      }
    } catch {
      /* no desktop app here */
    }
  }
  return out
}

/** Looks at all the coding-agent CLIs in parallel. Never throws. */
export async function detectAgents(deps: DetectDeps): Promise<Record<AcpAgentId, DetectedAgent>> {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? existsSync
  const run = deps.run ?? ((file, args, opts) => runCapture(file, args, { timeoutMs: opts?.timeoutMs ?? 8_000, env, platform }))
  const npmPath = findOnPath('npm', { env, platform, ...(deps.exists ? { exists: deps.exists } : {}) })

  const one = async (id: AcpAgentId): Promise<DetectedAgent> => {
    const def = ACP_AGENTS[id]
    const selected = deps.selected === id
    const iso0 = isolationFor(def, undefined)
    const base = { id, name: def.name, label: def.uiLabel, installUrl: def.installUrl, selected, isolation: iso0.level, isolationNote: iso0.note, acknowledged: false } as const
    let cliPath = findOnPath(def.cli, { env, platform, ...(deps.exists ? { exists: deps.exists } : {}) })
    // (Codex only) a newer program of the same CLI that another app of the person ships; its own --version decides
    let preRun: CaptureResult | undefined
    if (id === 'codex') {
      const others = otherCodexPrograms({ env, platform, exists })
      if (others.length > 0) {
        const all = [...(cliPath ? [cliPath] : []), ...others]
        const vers = await Promise.all(all.map((p) => run(p, ['--version'], { timeoutMs: 10_000 })))
        const said = (r: CaptureResult | undefined): string | undefined => versionOf(`${r?.stdout ?? ''}\n${r?.stderr ?? ''}`)
        let best = 0
        for (let i = 1; i < all.length; i++) if (newer(said(vers[i]), said(vers[best]))) best = i
        cliPath = all[best]
        preRun = vers[best]
      }
    }
    // (Claude Code only) more than one copy can be installed: an old npm one on the login shell's PATH and a current native one in ~/.local/bin, which only a terminal's own shell puts on PATH. Each copy is asked its own
    // --version and the newest that answers is used; the others are listed in the view, so Settings can say which copy runs. Nothing but --version is run.
    let otherCopies: Array<{ path: string; version?: string }> | undefined
    if (id === 'claude') {
      const all = findAllOnPath('claude', { env, platform, ...(deps.exists ? { exists: deps.exists } : {}) }).slice(0, 6)
      if (all.length > 1) {
        const n = await newestCopy(all, run)
        cliPath = all[n.best]
        preRun = n.results[n.best]
        otherCopies = all.flatMap((p, i) => (i === n.best ? [] : [{ path: p, ...(n.versions[i] ? { version: n.versions[i]! } : {}) }]))
      }
    }
    if (!cliPath) {
      const status: AcpAgentStatus = 'not_installed'
      // (not installed: nothing to set up yet, the status is `not_installed`, so no setup lines)
      return { view: { ...base, isolationLines: iso0.lines, installed: false, login: 'unknown', adapter: def.adapter.kind === 'native' ? 'not_needed' : 'needs_setup', status, guidance: guidanceFor(def, status, { login: 'unknown' }) } }
    }
    const [ver, auth, help] = await Promise.all([
      preRun ? Promise.resolve(preRun) : run(cliPath, ['--version'], { timeoutMs: 10_000 }),
      id === 'claude' ? run(cliPath, ['auth', 'status'], { timeoutMs: 12_000 }) : id === 'codex' ? run(cliPath, ['login', 'status'], { timeoutMs: 12_000 }) : Promise.resolve(undefined),
      id === 'gemini' ? run(cliPath, ['--help'], { timeoutMs: 12_000 }) : Promise.resolve(undefined),
    ])
    const version = versionOf(`${ver.stdout}\n${ver.stderr}`) ?? (firstLine(ver.stdout) || undefined)
    let login: AcpAgentView['login'] = 'unknown'
    let plan: string | undefined
    if (id === 'claude' && auth) ({ login, plan } = parseClaudeStatus(auth.stdout))
    else if (id === 'codex' && auth) ({ login, plan } = parseCodexStatus(auth))
    else if (id === 'gemini') {
      // Gemini CLI has no status command. An API key in the environment says it can sign in; so does the cached Google login file its docs name
      // (~/.gemini/oauth_creds.json). Only whether that file EXISTS is looked at: it is never opened, so nothing in it is read.
      if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) login = 'signed_in'
      else {
        const home = env.GEMINI_CLI_HOME ?? env.USERPROFILE ?? env.HOME
        if (home && exists(join(home, '.gemini', 'oauth_creds.json'))) login = 'signed_in'
      }
    }

    let adapter: AcpAgentView['adapter']
    let geminiFlag: string | undefined
    let geminiAllowMcpFlag: boolean | undefined
    if (def.adapter.kind === 'native' && id === 'gemini') {
      const f = geminiFlagsFrom(`${help?.stdout ?? ''}\n${help?.stderr ?? ''}`)
      geminiFlag = f.flag
      geminiAllowMcpFlag = f.allowMcp
      adapter = f.flag ? 'not_needed' : 'needs_update'
    } else if (def.adapter.kind === 'native') {
      // opencode / Hermes: the CLI itself speaks ACP through `<cli> acp`; there is nothing to set up (an old version without it fails at start with a plain message)
      adapter = 'not_needed'
    } else {
      const found = findAdapter(def, { adaptersDir: deps.adaptersDir, ...(deps.bundledDir ? { bundledDir: deps.bundledDir } : {}), exists })
      // An adapter that ships in the app but still lacks the Claude Agent SDK is finished by a plain download (no Node, no npm); with nothing shipped, the npm fallback needs npm.
      const bundledEntry = deps.bundledDir ? adapterEntry(def, deps.bundledDir) : undefined
      const shipped = !!bundledEntry && exists(bundledEntry)
      adapter = found ? 'ready' : shipped || npmPath ? 'needs_setup' : 'needs_node'
    }

    const status: AcpAgentStatus =
      adapter === 'needs_update' ? 'needs_update' : adapter === 'needs_node' ? 'needs_node' : adapter === 'needs_setup' ? 'needs_setup' : login === 'signed_out' ? 'needs_login' : 'ready'
    const iso = isolationFor(def, version)
    const view: AcpAgentView = {
      ...base,
      isolation: iso.level,
      isolationNote: iso.note,
      // R101 S2: for an agent that needs the acknowledgement, what ITS OWN settings let it run without asking and where it keeps its own record go before the closing "not verified" line
      ...(iso.lines.length ? { isolationLines: [...iso.lines.slice(0, -1), ...ownSettingsLines(id, def.name, { env, home: deps.home ?? homedir(), ...(deps.ownRead ? { read: deps.ownRead } : {}), ...(deps.ownList ? { list: deps.ownList } : {}) }), ...iso.lines.slice(-1)] } : {}),
      installed: true,
      ...(version ? { version } : {}),
      path: cliPath,
      ...(otherCopies && otherCopies.length ? { otherCopies } : {}),
      login,
      ...(plan ? { plan } : {}),
      adapter,
      status,
      guidance: guidanceFor(def, status, { login, version }),
      ...(status === 'needs_setup' ? { setupLines: setupLinesFor(def) } : {}),
      ...(status === 'needs_login' || login === 'unknown' ? { loginCommand: def.cli } : {}),
    }
    return { view, cliPath, ...(geminiFlag ? { geminiFlag } : {}), ...(geminiAllowMcpFlag !== undefined ? { geminiAllowMcpFlag } : {}) }
  }

  const out = {} as Record<AcpAgentId, DetectedAgent>
  const results = await Promise.all(
    ACP_AGENT_IDS.map(async (id) => {
      try {
        return await one(id)
      } catch {
        const def = ACP_AGENTS[id]
        return { view: { id, name: def.name, label: def.uiLabel, installUrl: def.installUrl, selected: false, isolation: 'limited' as const, isolationNote: def.isolation.limitedNote, isolationLines: isolationFor(def, undefined).lines, acknowledged: false, installed: false, login: 'unknown' as const, adapter: 'not_needed' as const, status: 'not_installed' as const, guidance: guidanceFor(def, 'not_installed', { login: 'unknown' }) } }
      }
    }),
  )
  ACP_AGENT_IDS.forEach((id, i) => {
    out[id] = results[i]!
  })
  return out
}

/** The adapter-launch context of a detected agent (for resolveAdapterLaunch). */
export function adapterContextOf(d: DetectedAgent, adaptersDir: string, platform?: NodeJS.Platform, bundledDir?: string): AdapterContext {
  return {
    adaptersDir,
    ...(bundledDir ? { bundledDir } : {}),
    ...(d.cliPath ? { cliPath: d.cliPath } : {}),
    ...(d.geminiFlag ? { geminiFlag: d.geminiFlag } : {}),
    ...(d.geminiAllowMcpFlag ? { geminiAllowMcp: true } : {}),
    ...(platform ? { platform } : {}),
  }
}

export { resolveAdapterLaunch }
