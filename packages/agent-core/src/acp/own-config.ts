// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (E2 / E10): what a hosted coding agent's OWN settings let it do without asking, and where it keeps its own record of a task.
// Codex CLI, Gemini CLI and opencode load the person's own configuration (approved commands, trusted tool servers, an approval setting that
// never asks), so a tool they pre-approved never reaches Acira as a question. The person sees that once, on the acknowledgement every one of
// these agents already needs before it can run, as plain lines; the line about the agent's own transcripts comes with it.
// READ-ONLY by construction: this file only reads (size-capped) and never writes, edits or creates anything in an agent's folder.

import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sy } from '../say'
import type { AcpAgentId, AcpIsolationLine } from './types'

export type OwnRead = { text: string } | { missing: true } | { error: true }

export interface OwnConfigDeps {
  env: NodeJS.ProcessEnv
  home: string
  /** One file. `missing`: it is not there (nothing to find); `error`: it is there and cannot be read (Acira says so, it does not guess). */
  read?: (path: string) => OwnRead
  /** The `.rules` / `.toml` files of a folder (names only); an absent folder is an empty list. */
  list?: (dir: string) => string[]
}

const MAX_BYTES = 512 * 1024
const MAX_SHOWN = 6

const defaultRead = (p: string): OwnRead => {
  try {
    const t = readFileSync(p, 'utf8')
    return t.length > MAX_BYTES ? { error: true } : { text: t }
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'ENOENT' || (e as NodeJS.ErrnoException)?.code === 'ENOTDIR' ? { missing: true } : { error: true }
  }
}

const defaultList = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** JSON with comments and trailing commas (Gemini's settings and opencode's config allow both). Strings are left alone. */
export function parseLooseJson(text: string): unknown {
  let out = ''
  let inStr = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (inStr) {
      out += c
      if (c === '\\') out += text[++i] ?? ''
      else if (c === '"') inStr = false
    } else if (c === '"') {
      inStr = true
      out += c
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1').replace(/^﻿/, ''))
}

const plain = (v: unknown, n = 70): string => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

type Item = AcpIsolationLine
interface Found {
  items: Item[]
  unreadable: boolean
}

const tool = (t: unknown): Item => sy('say.acp.own.tool', { tool: plain(t) })
const server = (n: unknown): Item => sy('say.acp.own.server', { name: plain(n, 40) })

// ---- Codex: ~/.codex/config.toml and ~/.codex/rules/*.rules ----------------------------------------------------------------------------------------------------
function codex(d: Required<OwnConfigDeps>): Found {
  const dir = d.env.CODEX_HOME ? d.env.CODEX_HOME : join(d.home, '.codex')
  const items: Item[] = []
  let unreadable = false
  const cfg = d.read(join(dir, 'config.toml'))
  if ('error' in cfg) unreadable = true
  else if ('text' in cfg) {
    let section = ''
    const servers = new Set<string>()
    for (const raw of cfg.text.split(/\r?\n/)) {
      const line = raw.replace(/(^|\s)#.*$/, '').trim()
      const h = /^\[\s*([^\]]+?)\s*\]$/.exec(line)
      if (h) {
        section = h[1] as string
        const m = /^mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))/.exec(section)
        if (m) servers.add((m[1] ?? m[2] ?? m[3]) as string)
        continue
      }
      if (section !== '') continue
      const kv = /^([A-Za-z_]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(line)
      if (!kv) continue
      const v = (kv[2] ?? kv[3] ?? kv[4]) as string
      if (kv[1] === 'approval_policy' && (v === 'never' || v === 'on-failure')) items.push(sy('say.acp.own.approval', { value: plain(v, 30) }))
      if (kv[1] === 'sandbox_mode' && v === 'danger-full-access') items.push(sy('say.acp.own.sandbox', { value: plain(v, 30) }))
    }
    for (const s of servers) items.push(server(s))
  }
  for (const f of d.list(join(dir, 'rules')).filter((n) => /\.rules$/i.test(n)).sort().slice(0, 8)) {
    const r = d.read(join(dir, 'rules', f))
    if ('error' in r) unreadable = true
    else if ('text' in r) {
      for (const m of r.text.matchAll(/prefix_rule\s*\(\s*pattern\s*=\s*\[([^\]]*)\][^)]*?decision\s*=\s*"allow"/g)) {
        const words = [...(m[1] as string).matchAll(/"([^"]*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2] ?? '')
        if (words.length) items.push(tool(words.join(' ')))
      }
    }
  }
  return { items, unreadable }
}

// ---- Gemini CLI: ~/.gemini/settings.json and ~/.gemini/policies/*.toml ------------------------------------------------------------------------------------------
function gemini(d: Required<OwnConfigDeps>): Found {
  const dir = join(d.env.GEMINI_CLI_HOME || d.home, '.gemini')
  const items: Item[] = []
  let unreadable = false
  const cfg = d.read(join(dir, 'settings.json'))
  if ('error' in cfg) unreadable = true
  else if ('text' in cfg) {
    try {
      const j = parseLooseJson(cfg.text)
      if (isObj(j)) {
        const tools = isObj(j.tools) ? j.tools : {}
        const general = isObj(j.general) ? j.general : {}
        const mode = general.defaultApprovalMode ?? j.defaultApprovalMode
        if (mode === 'yolo' || mode === 'auto_edit') items.push(sy('say.acp.own.approval', { value: plain(mode, 30) }))
        if (tools.autoAccept === true || j.autoAccept === true) items.push(sy('say.acp.own.auto_accept'))
        const allowed = Array.isArray(tools.allowed) ? tools.allowed : Array.isArray(j.allowedTools) ? j.allowedTools : []
        for (const t of allowed) if (typeof t === 'string') items.push(tool(t))
        const mcp = isObj(j.mcpServers) ? j.mcpServers : {}
        for (const [name, v] of Object.entries(mcp)) {
          if (isObj(v) && v.trust === true) items.push(sy('say.acp.own.trusted_server', { name: plain(name, 40) }))
          else items.push(server(name))
        }
      }
    } catch {
      unreadable = true
    }
  }
  for (const f of d.list(join(dir, 'policies')).filter((n) => /\.toml$/i.test(n)).sort().slice(0, 8)) {
    const r = d.read(join(dir, 'policies', f))
    if ('error' in r) unreadable = true
    else if ('text' in r) {
      for (const block of r.text.split(/\[\[\s*rule\s*\]\]/).slice(1)) {
        if (!/decision\s*=\s*"allow"/.test(block)) continue
        const name = /toolName\s*=\s*"([^"]*)"/.exec(block)?.[1] ?? 'a tool'
        const prefix = /commandPrefix\s*=\s*"([^"]*)"/.exec(block)?.[1]
        items.push(tool(prefix ? `${name}: ${prefix}` : name))
      }
    }
  }
  return { items, unreadable }
}

// ---- opencode: ~/.config/opencode/opencode.json[c] (or OPENCODE_CONFIG) ------------------------------------------------------------------------------------------
function opencode(d: Required<OwnConfigDeps>): Found {
  const base = join(d.env.XDG_CONFIG_HOME || join(d.home, '.config'), 'opencode')
  const files = d.env.OPENCODE_CONFIG ? [d.env.OPENCODE_CONFIG] : [join(base, 'opencode.json'), join(base, 'opencode.jsonc'), join(base, 'config.json')]
  const items: Item[] = []
  let unreadable = false
  for (const f of files) {
    const r = d.read(f)
    if ('error' in r) {
      unreadable = true
      continue
    }
    if (!('text' in r)) continue
    try {
      const j = parseLooseJson(r.text)
      if (!isObj(j)) continue
      const perm = j.permission
      if (perm === 'allow') items.push(sy('say.acp.own.approval', { value: 'allow' }))
      else if (isObj(perm)) {
        for (const [key, v] of Object.entries(perm)) {
          if (v === 'allow') items.push(tool(key))
          else if (isObj(v)) for (const [pattern, decision] of Object.entries(v)) if (decision === 'allow') items.push(tool(`${key}: ${pattern}`))
        }
      }
      const mcp = isObj(j.mcp) ? j.mcp : {}
      for (const [name, v] of Object.entries(mcp)) if (!(isObj(v) && v.enabled === false)) items.push(server(name))
    } catch {
      unreadable = true
    }
  }
  return { items, unreadable }
}

/** Where the agent keeps its own record of a task (shown with the person's home folder as ~). */
export function transcriptDir(id: AcpAgentId, d: Pick<OwnConfigDeps, 'env' | 'home'>): string | undefined {
  const dir =
    id === 'codex' ? join(d.env.CODEX_HOME || join(d.home, '.codex'), 'sessions')
    : id === 'gemini' ? join(d.env.GEMINI_CLI_HOME || d.home, '.gemini', 'tmp')
    : id === 'opencode' ? join(d.env.XDG_DATA_HOME || join(d.home, '.local', 'share'), 'opencode')
    : undefined
  if (!dir) return undefined
  const home = d.home.replace(/[\\/]+$/, '')
  return (home && dir.toLowerCase().startsWith(home.toLowerCase()) ? `~${dir.slice(home.length)}` : dir).slice(0, 80)
}

/** A short stable key of one pre-approval line (never the line itself: what is kept with the acknowledgement is only these). */
const keyOf = (sentence: string): string => createHash('sha256').update(sentence).digest('hex').slice(0, 12)
const UNREADABLE_KEY = keyOf('<unreadable>')

function collect(id: AcpAgentId, deps: OwnConfigDeps): Found | undefined {
  const reader = id === 'codex' ? codex : id === 'gemini' ? gemini : id === 'opencode' ? opencode : undefined
  if (!reader) return undefined
  const d: Required<OwnConfigDeps> = { read: defaultRead, list: defaultList, ...deps }
  let found: Found
  try {
    found = reader(d)
  } catch {
    found = { items: [], unreadable: true }
  }
  // the same entry twice (a rule in two files) is one line
  const seen = new Set<string>()
  return { items: found.items.filter((i) => !seen.has(i.sentence) && !!seen.add(i.sentence)), unreadable: found.unreadable }
}

/**
 * R101 SEC-L2b (S2 item 1): the fingerprint of what the acknowledgement showed: one short key per pre-approval line (ALL of them, not only the six shown) and one for "its settings
 * could not be read". Read-only, and only keys: no line, no value, no secret is kept. `undefined` for an agent this does not cover (Claude Code, Hermes).
 */
export function ownSettingsPrint(id: AcpAgentId, deps: OwnConfigDeps): string[] | undefined {
  const f = collect(id, deps)
  if (!f) return undefined
  return [...f.items.map((i) => keyOf(i.sentence)), ...(f.unreadable ? [UNREADABLE_KEY] : [])]
}

/**
 * The lines of the acknowledgement that are about the agent's own settings, in order: the heading and what it pre-approves (at most six, then "and n more"),
 * or that nothing is pre-approved, or that its file could not be read; then where it keeps its own record. Empty for an agent this does not cover (Claude Code
 * is checked another way; Hermes has no settings Acira reads). Never throws.
 *
 * `since` (R101 SEC-L2b): the keys the person already acknowledged. When something now pre-approved is not among them, the list is the DIFFERENCES only: what was added since
 * they said yes (same cap), then one line saying the rest is as they accepted. Entries that went away are not a risk and are never shown.
 */
export function ownSettingsLines(id: AcpAgentId, name: string, deps: OwnConfigDeps, since?: readonly string[]): AcpIsolationLine[] {
  const found = collect(id, deps)
  if (!found) return []
  const { items } = found
  const out: AcpIsolationLine[] = []
  const added = since ? items.filter((i) => !since.includes(keyOf(i.sentence))) : []
  const unreadableNow = !!since && found.unreadable && !since.includes(UNREADABLE_KEY)
  if (since && (added.length > 0 || unreadableNow)) {
    if (added.length > 0) {
      out.push(sy('say.acp.own.changed'), ...added.slice(0, MAX_SHOWN))
      if (added.length > MAX_SHOWN) out.push(sy('say.acp.own.more', { n: added.length - MAX_SHOWN }))
    }
    if (unreadableNow) out.push(sy('say.acp.own.unreadable'))
    out.push(sy('say.acp.own.same'))
  } else if (items.length > 0) {
    out.push(sy('say.acp.own.head'), ...items.slice(0, MAX_SHOWN))
    if (items.length > MAX_SHOWN) out.push(sy('say.acp.own.more', { n: items.length - MAX_SHOWN }))
    if (found.unreadable) out.push(sy('say.acp.own.unreadable'))
  } else out.push(found.unreadable ? sy('say.acp.own.unreadable') : sy('say.acp.own.none'))
  const where = transcriptDir(id, { env: deps.env, home: deps.home })
  if (where) out.push(sy(id === 'codex' ? 'say.acp.own.transcripts_codex' : 'say.acp.own.transcripts', { name: plain(name, 40), path: where }))
  return out
}
