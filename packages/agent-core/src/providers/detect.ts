// SPDX-License-Identifier: AGPL-3.0-only
// "Found on this computer" (R101 D4): ONE scan that finds what the person already has, so onboarding, the side panel and Settings can all list the
// same thing and connect it in one click:
//   - local model servers on their default ports (Ollama, LM Studio, llama.cpp, vLLM, Jan, KoboldCpp) with their models, and Ollama / LM Studio / Jan
//     installed but not running;
//   - coding-agent programs on PATH and in the usual install folders, with their version and (where the program itself can say) whether it is signed in;
//   - environment variables that hold a provider key: only the variable NAME is reported, never its value, and "use it" is a separate main-process
//     step (providers-service.ts, `providers.useEnvKey`) that reads the value there, so it never crosses to the page.
//
// Nothing here leaves the computer: the probes are GET requests to loopback addresses (an OLLAMA_HOST that points elsewhere is ignored), `--version` /
// status commands of the programs themselves, and file-EXISTENCE checks. No credential file is opened. It never throws: a probe that fails or runs out of
// time is simply missing from the answer (and named in `partial`). All probes run in parallel under one cap (default 1.5 s) and can be cancelled.
//
// The environment-variable names follow pi-mono packages/ai/src/env-api-keys.ts (MIT, Copyright (c) 2025 Mario Zechner), extended with the providers in
// presets.ts; see THIRD_PARTY_NOTICES.md.

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { captureRunner, newestCopy, parseClaudeStatus, parseCodexStatus, versionOf } from '../acp/detect'
import { findAllOnPath, findOnPath, type CaptureResult } from '../acp/launch'
import { ACP_AGENTS, type AcpAgentId } from '../acp/types'
import type { ProviderKind } from '../contracts'
import { agentHidden, presetHidden } from '../ours-only'
import { detectLocalProviders, DEFAULT_OLLAMA_HOST, type LocalModel } from './local-detect'
import { detectLocalPresets } from './local-probes'
import { presetById } from './presets'

export const DETECT_TIMEOUT_MS = 1_500
const CACHE_MS = 20_000

// ---------------------------------------------------------------------------------------------------------------------------------------
// What a scan returns (typed data; the UI decides how to show it)
// ---------------------------------------------------------------------------------------------------------------------------------------

export interface FoundLocalServer {
  type: 'local-server'
  /** 'ollama' | 'lmstudio' | a local preset id ('llamacpp', 'vllm', 'jan', 'koboldcpp'). */
  id: string
  name: string
  /** The provider kind a row for it carries. */
  kind: ProviderKind
  /** The preset id for the servers that are presets (not Ollama / LM Studio). */
  preset?: string
  baseUrl: string
  /** running: answered on its port. installed: found on disk but not answering (start it, then check again). */
  status: 'running' | 'installed'
  models: LocalModel[]
  /** The window the server reports for its running model, when it says (llama.cpp, vLLM). */
  contextWindow?: number
  /** The server answered but wants an API key (Jan). */
  needsKey?: boolean
  note?: string
  /** Set by the provider service: a provider for this server is already in the person's list. */
  added?: boolean
}

export interface FoundCodingAgent {
  type: 'coding-agent'
  /** 'claude' | 'codex' | 'gemini' | 'opencode' | 'hermes' (Acira can run these) or the program's own name (it cannot, yet). */
  id: string
  name: string
  cli: string
  /** Absolute path of the program (not a secret). */
  path: string
  version?: string
  /** signed_in / signed_out only when the program itself (or its documented login file's existence) says so; never an e-mail address. */
  login: 'signed_in' | 'signed_out' | 'unknown'
  plan?: string
  /** Acira can host it for browser tasks over ACP (then `acpId` is its id for `acp.select` / `acp.status`). */
  supported: boolean
  acpId?: AcpAgentId
  note: string
}

export interface FoundApiKey {
  type: 'api-key'
  /** The ENV_KEY_SOURCES id: the preset id, or the core kind ('anthropic', 'openai', 'google', 'openrouter'). */
  id: string
  name: string
  kind: ProviderKind
  preset?: string
  /** The NAMES of the variables that are set. Never a value. */
  envVars: string[]
  /** Acira can create the provider from it with one click (`providers.useEnvKey`). */
  usable: boolean
  /** Why it is only listed (a cloud-wide login, or a key that belongs to another address). */
  reason?: string
  /** Set by the provider service: a provider for this vendor is already in the person's list. */
  added?: boolean
}

export interface DetectionReport {
  scannedAt: number
  durationMs: number
  servers: FoundLocalServer[]
  agents: FoundCodingAgent[]
  keys: FoundApiKey[]
  /** Sources that failed or ran out of time, in plain words (the rest of the report is still good). */
  partial: string[]
}

export interface DetectOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** The person's home folder (tests). */
  home?: string
  fetch?: typeof fetch
  /** Test seam for running a program's own --version / status command. */
  run?: (file: string, args: string[], opts: { timeoutMs?: number }) => Promise<CaptureResult>
  /** Test seam for file-existence checks. */
  exists?: (p: string) => boolean
  /** Per-probe and overall cap (default 1500 ms). */
  timeoutMs?: number
  /** Caller cancellation: the scan returns at once with what it has. */
  signal?: AbortSignal
  now?: () => number
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Environment variables that hold a provider key
// ---------------------------------------------------------------------------------------------------------------------------------------

export interface EnvKeySource {
  id: string
  name: string
  kind: ProviderKind
  preset?: string
  /** The variables that can hold the key, best first. */
  vars: readonly string[]
  /** Form fields filled from other variables (Azure: the resource address). The provider is only offered when each has one. */
  fieldVars?: Readonly<Record<string, readonly string[]>>
  /** Variables that, when set, mean the key belongs to another address than the vendor's own: the key is listed, not offered. */
  redirectVars?: readonly string[]
}

/** Cloud-wide logins (AWS, Google Cloud). Their presence is reported; Acira never copies them: make a key just for the model service and paste it. */
export const AMBIENT_LOGINS: ReadonlyArray<{ id: string; name: string; preset: string; any: ReadonlyArray<readonly string[]>; reason: string }> = [
  {
    id: 'bedrock',
    name: 'Amazon Bedrock',
    preset: 'bedrock',
    any: [['AWS_BEARER_TOKEN_BEDROCK'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'], ['AWS_PROFILE']],
    reason: 'These are AWS logins that reach more than Bedrock, so Acira does not copy them. Create a key that only does Bedrock and paste it in Add an AI.',
  },
  {
    id: 'vertex',
    name: 'Google Vertex AI',
    preset: 'vertex',
    any: [['GOOGLE_APPLICATION_CREDENTIALS'], ['GOOGLE_CLOUD_API_KEY']],
    reason: 'This is a Google Cloud login that reaches more than Vertex AI, so Acira does not copy it. Use Vertex in Add an AI with a key or service account made for it.',
  },
]

export const ENV_KEY_SOURCES: readonly EnvKeySource[] = [
  { id: 'anthropic', name: 'Claude (Anthropic API)', kind: 'anthropic', vars: ['ANTHROPIC_API_KEY'], redirectVars: ['ANTHROPIC_BASE_URL'] },
  { id: 'openai', name: 'OpenAI', kind: 'openai', vars: ['OPENAI_API_KEY'], redirectVars: ['OPENAI_BASE_URL', 'OPENAI_API_BASE'] },
  { id: 'google', name: 'Google Gemini', kind: 'google', vars: ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'GOOGLE_API_KEY'] },
  { id: 'openrouter', name: 'OpenRouter', kind: 'openrouter', vars: ['OPENROUTER_API_KEY'] },
  { id: 'azure', name: 'Azure OpenAI', kind: 'openai-compatible', preset: 'azure', vars: ['AZURE_OPENAI_API_KEY'], fieldVars: { endpoint: ['AZURE_OPENAI_ENDPOINT'] } },
  { id: 'mistral', name: 'Mistral', kind: 'openai-compatible', preset: 'mistral', vars: ['MISTRAL_API_KEY'] },
  { id: 'groq', name: 'Groq', kind: 'openai-compatible', preset: 'groq', vars: ['GROQ_API_KEY'] },
  { id: 'xai', name: 'xAI (Grok)', kind: 'openai-compatible', preset: 'xai', vars: ['XAI_API_KEY'] },
  { id: 'deepseek', name: 'DeepSeek', kind: 'openai-compatible', preset: 'deepseek', vars: ['DEEPSEEK_API_KEY'] },
  { id: 'together', name: 'Together AI', kind: 'openai-compatible', preset: 'together', vars: ['TOGETHER_API_KEY', 'TOGETHERAI_API_KEY'] },
  { id: 'fireworks', name: 'Fireworks AI', kind: 'openai-compatible', preset: 'fireworks', vars: ['FIREWORKS_API_KEY'] },
  { id: 'cerebras', name: 'Cerebras', kind: 'openai-compatible', preset: 'cerebras', vars: ['CEREBRAS_API_KEY'] },
  { id: 'perplexity', name: 'Perplexity', kind: 'openai-compatible', preset: 'perplexity', vars: ['PERPLEXITY_API_KEY'] },
  { id: 'baseten', name: 'Baseten', kind: 'openai-compatible', preset: 'baseten', vars: ['BASETEN_API_KEY'] },
  { id: 'nvidia', name: 'NVIDIA', kind: 'openai-compatible', preset: 'nvidia', vars: ['NVIDIA_API_KEY'] },
  { id: 'moonshot', name: 'Moonshot AI (Kimi)', kind: 'openai-compatible', preset: 'moonshot', vars: ['MOONSHOT_API_KEY'] },
  { id: 'zai', name: 'Z.ai (GLM)', kind: 'openai-compatible', preset: 'zai', vars: ['ZAI_API_KEY'] },
  { id: 'minimax', name: 'MiniMax', kind: 'openai-compatible', preset: 'minimax', vars: ['MINIMAX_API_KEY'] },
  { id: 'qwen', name: 'Qwen (Alibaba)', kind: 'openai-compatible', preset: 'qwen', vars: ['DASHSCOPE_API_KEY'] },
  { id: 'cohere', name: 'Cohere', kind: 'openai-compatible', preset: 'cohere', vars: ['COHERE_API_KEY', 'CO_API_KEY'] },
  { id: 'deepinfra', name: 'DeepInfra', kind: 'openai-compatible', preset: 'deepinfra', vars: ['DEEPINFRA_API_KEY'] },
  { id: 'nebius', name: 'Nebius Token Factory', kind: 'openai-compatible', preset: 'nebius', vars: ['NEBIUS_API_KEY'] },
  { id: 'huggingface', name: 'Hugging Face', kind: 'openai-compatible', preset: 'huggingface', vars: ['HF_TOKEN'] },
  { id: 'vercel', name: 'Vercel AI Gateway', kind: 'openai-compatible', preset: 'vercel', vars: ['AI_GATEWAY_API_KEY'] },
  { id: 'ollama-cloud', name: 'Ollama Cloud', kind: 'openai-compatible', preset: 'ollama-cloud', vars: ['OLLAMA_API_KEY'] },
  { id: 'sambanova', name: 'SambaNova', kind: 'openai-compatible', preset: 'sambanova', vars: ['SAMBANOVA_API_KEY'] },
  { id: 'poe', name: 'Poe', kind: 'openai-compatible', preset: 'poe', vars: ['POE_API_KEY'] },
  { id: 'novita', name: 'Novita AI', kind: 'openai-compatible', preset: 'novita', vars: ['NOVITA_API_KEY'] },
  // R101 parity: the variable names Aside's provider table (pi-ai) reads for the providers it lists
  { id: 'ant-ling', name: 'Ant Ling', kind: 'openai-compatible', preset: 'ant-ling', vars: ['ANT_LING_API_KEY'] },
  { id: 'kimi-coding', name: 'Kimi Code', kind: 'openai-compatible', preset: 'kimi-coding', vars: ['KIMI_API_KEY'] },
  { id: 'opencode', name: 'OpenCode Zen', kind: 'openai-compatible', preset: 'opencode', vars: ['OPENCODE_API_KEY'] },
  { id: 'xiaomi', name: 'Xiaomi MiMo', kind: 'openai-compatible', preset: 'xiaomi', vars: ['XIAOMI_API_KEY'] },
  { id: 'meta', name: 'Meta Muse', kind: 'openai-compatible', preset: 'meta', vars: ['META_API_KEY', 'META_MODEL_API_KEY'] },
]

export function envKeySource(id: string): EnvKeySource | undefined {
  return ENV_KEY_SOURCES.find((s) => s.id === id)
}

/** A real value, not an empty string or an obvious placeholder. Only its shape is looked at here; callers never print it. */
function hasValue(env: NodeJS.ProcessEnv, name: string): boolean {
  const v = env[name]
  if (typeof v !== 'string') return false
  const t = v.trim()
  return t.length >= 8 && !/^(your[_-]|<|xxx|changeme|replace|todo|none$|null$|undefined$)/i.test(t)
}

/** What the environment holds for one source: the variable names that are set, and whether one-click use is safe (see `redirectVars`). */
export function envKeyState(src: EnvKeySource, env: NodeJS.ProcessEnv): { envVars: string[]; usable: boolean; reason?: string } {
  const envVars = src.vars.filter((v) => hasValue(env, v))
  if (envVars.length === 0) return { envVars, usable: false }
  const redirect = (src.redirectVars ?? []).find((v) => typeof env[v] === 'string' && env[v]!.trim() !== '' && !/^https:\/\/api\.(anthropic|openai)\.com\/?(v1\/?)?$/i.test(env[v]!.trim()))
  if (redirect) return { envVars, usable: false, reason: `${redirect} is also set, so this key is probably for another address. Acira will not guess where to send it: add it in Add an AI as an OpenAI-compatible provider with that address.` }
  for (const [field, names] of Object.entries(src.fieldVars ?? {})) {
    if (!names.some((n) => hasValue(env, n))) return { envVars, usable: false, reason: `Acira also needs the ${field} (${names.join(' or ')}); add it in Add an AI.` }
  }
  return { envVars, usable: true }
}

/** The value Acira would use (main process only: the caller must never send it to a page, a log or a model). */
export function envKeyValue(src: EnvKeySource, env: NodeJS.ProcessEnv): { key: string; fields: Record<string, string> } | undefined {
  const name = src.vars.find((v) => hasValue(env, v))
  if (!name) return undefined
  const fields: Record<string, string> = {}
  for (const [field, names] of Object.entries(src.fieldVars ?? {})) {
    const n = names.find((x) => hasValue(env, x))
    if (n) fields[field] = env[n]!.trim()
  }
  return { key: env[name]!.trim(), fields }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Local servers
// ---------------------------------------------------------------------------------------------------------------------------------------

const isLoopback = (host: string): boolean => /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(host)

/** Ollama's own OLLAMA_HOST ("127.0.0.1:11435", ":11435", "http://localhost:11435", "0.0.0.0"): this computer only, else the default address. */
export function ollamaHostFrom(env: NodeJS.ProcessEnv): string {
  const raw = (env.OLLAMA_HOST ?? '').trim()
  if (!raw) return DEFAULT_OLLAMA_HOST
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw.startsWith(':') ? '127.0.0.1' : ''}${raw}`
    const u = new URL(withScheme)
    let host = u.hostname
    if (host === '0.0.0.0' || host === '' || host === '[::]' || host === '::') host = '127.0.0.1'
    if (!isLoopback(host)) return DEFAULT_OLLAMA_HOST
    return `${u.protocol === 'https:' ? 'https' : 'http'}://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${u.port || '11434'}`
  } catch {
    return DEFAULT_OLLAMA_HOST
  }
}

interface InstallMarkers {
  id: 'ollama' | 'lmstudio' | 'jan'
  name: string
  kind: ProviderKind
  preset?: string
  baseUrl: string
  cli?: string
  paths: (c: PathCtx) => string[]
}

interface PathCtx {
  platform: NodeJS.Platform
  home: string
  env: NodeJS.ProcessEnv
  /** Joins path parts the way the scanned platform does (a fake Linux computer on a Windows build machine, in tests). */
  j: (...parts: string[]) => string
}

const joinFor = (platform: NodeJS.Platform) => (platform === 'win32' ? win32.join : posix.join)

const localAppData = (c: PathCtx): string => c.env.LOCALAPPDATA ?? c.j(c.home, 'AppData', 'Local')

const INSTALLED_APPS: readonly InstallMarkers[] = [
  {
    id: 'ollama',
    name: 'Ollama',
    kind: 'ollama',
    baseUrl: `${DEFAULT_OLLAMA_HOST}/v1`,
    cli: 'ollama',
    paths: (c) => (c.platform === 'win32' ? [c.j(localAppData(c), 'Programs', 'Ollama', 'ollama.exe')] : c.platform === 'darwin' ? ['/Applications/Ollama.app'] : ['/usr/local/bin/ollama', '/usr/bin/ollama']),
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    kind: 'lmstudio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    cli: 'lms',
    paths: (c) => (c.platform === 'win32' ? [c.j(localAppData(c), 'Programs', 'LM Studio', 'LM Studio.exe'), c.j(c.home, '.lmstudio')] : c.platform === 'darwin' ? ['/Applications/LM Studio.app', c.j(c.home, '.lmstudio')] : [c.j(c.home, '.lmstudio')]),
  },
  {
    id: 'jan',
    name: 'Jan',
    kind: 'lmstudio',
    preset: 'jan',
    baseUrl: 'http://127.0.0.1:1337/v1',
    paths: (c) => (c.platform === 'win32' ? [c.j(localAppData(c), 'Programs', 'Jan')] : c.platform === 'darwin' ? ['/Applications/Jan.app'] : [c.j(c.home, 'jan')]),
  },
]

const SERVER_NAMES: Record<string, string> = { ollama: 'Ollama', lmstudio: 'LM Studio', llamacpp: 'llama.cpp', vllm: 'vLLM', jan: 'Jan', koboldcpp: 'KoboldCpp' }

async function findLocalServers(o: Resolved, partial: string[], found: FoundLocalServer[]): Promise<void> {
  const probe = { timeoutMs: o.probeMs, signal: o.signal, ...(o.fetch ? { fetch: o.fetch } : {}) }
  const [core, presets] = await Promise.all([
    detectLocalProviders({ ollamaHost: ollamaHostFrom(o.env), ...probe }),
    detectLocalPresets(probe),
  ])
  for (const d of core) {
    if (d.reachable) found.push({ type: 'local-server', id: d.kind, name: SERVER_NAMES[d.kind] ?? d.kind, kind: d.kind, baseUrl: d.baseUrl, status: 'running', models: d.models })
  }
  for (const d of presets) {
    // R101 parity: local servers neither BrowserOS nor Aside lists (llama.cpp, vLLM, Jan, KoboldCpp) are not surfaced (ours-only.ts)
    if (d.reachable && !presetHidden(d.preset)) {
      found.push({
        type: 'local-server',
        id: d.preset,
        name: SERVER_NAMES[d.preset] ?? presetById(d.preset)?.name ?? d.preset,
        kind: d.kind,
        preset: d.preset,
        baseUrl: d.baseUrl,
        status: 'running',
        models: d.models,
        ...(d.contextWindow ? { contextWindow: d.contextWindow } : {}),
        ...(d.needsKey ? { needsKey: true } : {}),
      })
    }
  }
  const running = new Set(found.map((f) => f.id))
  if (o.signal?.aborted) {
    partial.push('local model servers (cancelled)')
    return
  }
  const ctx: PathCtx = { platform: o.platform, home: o.home, env: o.env, j: joinFor(o.platform) }
  for (const app of INSTALLED_APPS) {
    if (running.has(app.id)) continue
    const onDisk = (app.cli ? findOnPath(app.cli, { env: o.env, platform: o.platform, exists: o.exists }) : undefined) ?? app.paths(ctx).find((p) => o.exists(p))
    if (!onDisk) continue
    found.push({
      type: 'local-server',
      id: app.id,
      name: app.name,
      kind: app.kind,
      ...(app.preset ? { preset: app.preset } : {}),
      baseUrl: app.baseUrl,
      status: 'installed',
      models: [],
      note: `${app.name} is installed but not running. Start it, then check again.`,
    })
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Coding agents
// ---------------------------------------------------------------------------------------------------------------------------------------

interface CliDef {
  id: string
  name: string
  cli: string
  /** The ACP agent Acira hosts for it. */
  acp?: AcpAgentId
  /** Extra folders its installer uses that are not always on PATH. */
  dirs?: (c: PathCtx) => string[]
  /** Takes seconds to start (Hermes is a Python program: `hermes --version` took 4.9 s here), so the quick scan lists it without running it; Settings' full check reads its version. */
  slowStart?: boolean
}

const userBin = (c: PathCtx): string[] =>
  c.platform === 'win32'
    ? [c.j(c.env.APPDATA ?? c.j(c.home, 'AppData', 'Roaming'), 'npm'), c.j(c.home, '.local', 'bin'), c.j(c.home, '.bun', 'bin'), c.j(c.home, '.cargo', 'bin')]
    : [c.j(c.home, '.local', 'bin'), c.j(c.home, '.bun', 'bin'), c.j(c.home, '.cargo', 'bin'), c.j(c.home, '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']

/** Acira can host the first five; the rest are listed so the person sees Acira noticed them (BrowserOS's popular custom agents and others). */
const CODING_CLIS: readonly CliDef[] = [
  { id: 'claude', name: ACP_AGENTS.claude.name, cli: 'claude', acp: 'claude', dirs: (c) => [...userBin(c), c.j(c.home, '.claude', 'local')] },
  { id: 'codex', name: ACP_AGENTS.codex.name, cli: 'codex', acp: 'codex', dirs: userBin },
  { id: 'gemini', name: ACP_AGENTS.gemini.name, cli: 'gemini', acp: 'gemini', dirs: userBin },
  { id: 'opencode', name: ACP_AGENTS.opencode.name, cli: 'opencode', acp: 'opencode', dirs: (c) => [...userBin(c), c.j(c.home, '.opencode', 'bin')] },
  { id: 'hermes', name: ACP_AGENTS.hermes.name, cli: 'hermes', acp: 'hermes', slowStart: true, dirs: (c) => [...userBin(c), c.platform === 'win32' ? c.j(localAppData(c), 'hermes', 'bin') : c.j(c.home, '.hermes', 'bin')] },
  { id: 'openclaw', name: 'OpenClaw', cli: 'openclaw', dirs: userBin },
  { id: 'pi', name: 'pi coding agent', cli: 'pi', dirs: userBin },
  { id: 'cursor-agent', name: 'Cursor Agent', cli: 'cursor-agent', dirs: userBin },
  { id: 'goose', name: 'Goose', cli: 'goose', dirs: userBin },
  { id: 'qwen', name: 'Qwen Code', cli: 'qwen', dirs: userBin },
  { id: 'kimi', name: 'Kimi CLI', cli: 'kimi', dirs: userBin },
  { id: 'copilot', name: 'GitHub Copilot CLI', cli: 'copilot', dirs: userBin },
  { id: 'aider', name: 'Aider', cli: 'aider', dirs: userBin },
  { id: 'amp', name: 'Amp', cli: 'amp', dirs: userBin },
  { id: 'crush', name: 'Crush', cli: 'crush', dirs: userBin },
]

function cliNote(def: CliDef, login: FoundCodingAgent['login']): string {
  if (!def.acp) return `${def.name} is installed. Acira cannot run it for browser tasks yet.`
  if (login === 'signed_in') return `${def.name} is installed and signed in. Acira uses your own login; it never sees it.`
  if (login === 'signed_out') return `${def.name} is installed but not signed in. ${ACP_AGENTS[def.acp].loginHint}`
  return `${def.name} is installed. Acira cannot tell whether you are signed in; if a task does not start, sign in with the program first.`
}

async function findCodingAgents(o: Resolved, partial: string[], out: FoundCodingAgent[]): Promise<void> {
  const ctx: PathCtx = { platform: o.platform, home: o.home, env: o.env, j: joinFor(o.platform) }
  const one = async (def: CliDef): Promise<FoundCodingAgent | undefined> => {
    const extra = (def.dirs?.(ctx) ?? []).filter(Boolean)
    const sep = o.platform === 'win32' ? ';' : ':'
    const pathKey = Object.keys(o.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
    const env = { ...o.env, [pathKey]: [o.env[pathKey] ?? '', ...extra].filter(Boolean).join(sep) }
    let path = findOnPath(def.cli, { env, platform: o.platform, exists: o.exists })
    // Claude Code: an old npm copy on the login shell's PATH can sit next to a current one in ~/.local/bin; the newest that answers its own --version is the one shown (and the one Acira hosts, acp/detect.ts)
    if (path && def.id === 'claude') {
      const all = findAllOnPath(def.cli, { env, platform: o.platform, exists: o.exists }).slice(0, 6)
      if (all.length > 1) path = all[(await newestCopy(all, o.run, o.probeMs)).best] ?? path
    }
    if (!path) return undefined
    const base = { type: 'coding-agent' as const, id: def.id, name: def.name, cli: def.cli, path, supported: !!def.acp, ...(def.acp ? { acpId: def.acp } : {}) }
    if (!def.acp || def.slowStart) return { ...base, login: 'unknown', note: cliNote(def, 'unknown') }
    // Programs Acira hosts are asked for their own version (and, for Claude Code and Codex, their own sign-in status). Others are listed without being run.
    const [ver, auth] = await Promise.all([
      o.run(path, ['--version'], { timeoutMs: o.probeMs }),
      def.id === 'claude' ? o.run(path, ['auth', 'status'], { timeoutMs: o.probeMs }) : def.id === 'codex' ? o.run(path, ['login', 'status'], { timeoutMs: o.probeMs }) : Promise.resolve(undefined),
    ])
    if (ver.timedOut || (auth && auth.timedOut)) partial.push(`${def.name} did not answer in time (its version or sign-in is not shown)`)
    const version = versionOf(`${ver.stdout}\n${ver.stderr}`)
    let login: FoundCodingAgent['login'] = 'unknown'
    let plan: string | undefined
    if (def.id === 'claude' && auth) ({ login, plan } = parseClaudeStatus(auth.stdout))
    else if (def.id === 'codex' && auth) ({ login, plan } = parseCodexStatus(auth))
    else if (def.id === 'gemini') {
      if (hasValue(o.env, 'GEMINI_API_KEY') || hasValue(o.env, 'GOOGLE_API_KEY') || o.exists(ctx.j(o.env.GEMINI_CLI_HOME ?? o.home, '.gemini', 'oauth_creds.json'))) login = 'signed_in'
    } else if (def.id === 'opencode') {
      // opencode keeps its provider logins in auth.json under its data folder; only whether the file exists is looked at
      const data = o.env.XDG_DATA_HOME ?? ctx.j(o.home, '.local', 'share')
      if (o.exists(ctx.j(data, 'opencode', 'auth.json'))) login = 'signed_in'
    }
    return { ...base, ...(version ? { version } : {}), login, ...(plan ? { plan } : {}), note: cliNote(def, login) }
  }
  await Promise.all(
    // R101 parity: only the agents BrowserOS builds in (Claude Code, Codex) are looked for; the others are neither found, run nor listed (ours-only.ts)
    CODING_CLIS.filter((d) => !agentHidden(d.acp ?? d.id)).map((d) =>
      one(d).then(
        (x) => {
          if (x) out.push(x)
        },
        () => {
          partial.push(`${d.name} (could not be checked)`)
        },
      ),
    ),
  )
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Keys in the environment
// ---------------------------------------------------------------------------------------------------------------------------------------

function findEnvKeys(o: Resolved): FoundApiKey[] {
  const out: FoundApiKey[] = []
  for (const src of ENV_KEY_SOURCES) {
    if (presetHidden(src.preset)) continue // R101 parity: a key for a provider neither BrowserOS nor Aside offers is not surfaced (ours-only.ts)
    const st = envKeyState(src, o.env)
    if (st.envVars.length === 0) continue
    out.push({ type: 'api-key', id: src.id, name: src.name, kind: src.kind, ...(src.preset ? { preset: src.preset } : {}), envVars: st.envVars, usable: st.usable, ...(st.reason ? { reason: st.reason } : {}) })
  }
  for (const a of AMBIENT_LOGINS) {
    const set = a.any.find((names) => names.every((n) => hasValue(o.env, n)))
    if (!set) continue
    out.push({ type: 'api-key', id: a.id, name: a.name, kind: presetById(a.preset)?.kind ?? 'openai-compatible', preset: a.preset, envVars: [...set], usable: false, reason: a.reason })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The scan
// ---------------------------------------------------------------------------------------------------------------------------------------

interface Resolved {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  home: string
  fetch?: typeof fetch
  run: (file: string, args: string[], opts: { timeoutMs?: number }) => Promise<CaptureResult>
  exists: (p: string) => boolean
  timeoutMs: number
  probeMs: number
  signal?: AbortSignal
}

function resolve(opts: DetectOptions): Resolved {
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  return {
    env,
    platform,
    home: opts.home ?? env.USERPROFILE ?? env.HOME ?? homedir(),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    run: opts.run ?? captureRunner(env, platform),
    exists: opts.exists ?? existsSync,
    timeoutMs: opts.timeoutMs ?? DETECT_TIMEOUT_MS,
    // each probe gives up a little before the overall cap, so stopping a slow program (which takes a moment on Windows) still ends inside it
    probeMs: Math.max(50, Math.round((opts.timeoutMs ?? DETECT_TIMEOUT_MS) * 0.8)),
    ...(opts.signal ? { signal: opts.signal } : {}),
  }
}

/**
 * Waits for `work`, but no longer than the cap or the caller's cancellation. `work` adds what it finds to a list the caller owns as it goes, so
 * what was found before the cap is kept (one slow program does not hide the others).
 */
function bounded(work: Promise<void>, ms: number, signal: AbortSignal | undefined, onLate: () => void): Promise<void> {
  return new Promise<void>((resolveBounded) => {
    let done = false
    const finish = (late: boolean): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (late) onLate()
      resolveBounded()
    }
    const timer = setTimeout(() => finish(true), ms)
    const onAbort = (): void => finish(true)
    if (signal?.aborted) return finish(true)
    signal?.addEventListener('abort', onAbort, { once: true })
    work.then(
      () => finish(false),
      () => finish(true),
    )
  })
}

/** One scan of this computer. Never throws, never sends anything off the computer. */
export async function detectOnComputer(options: DetectOptions = {}): Promise<DetectionReport> {
  const now = options.now ?? Date.now
  const started = now()
  const o = resolve(options)
  const partial: string[] = []
  const servers: FoundLocalServer[] = []
  const agents: FoundCodingAgent[] = []
  await Promise.all([
    bounded(findLocalServers(o, partial, servers), o.timeoutMs, o.signal, () => partial.push('local model servers (no answer in time)')),
    bounded(findCodingAgents(o, partial, agents), o.timeoutMs, o.signal, () => partial.push('coding agents (no answer in time)')),
  ])
  let keys: FoundApiKey[] = []
  try {
    keys = findEnvKeys(o)
  } catch {
    partial.push('keys in the environment')
  }
  const finished = now()
  // copies: a probe that finishes after the cap must not change a report that was already handed out
  const order = (id: string): number => CODING_CLIS.findIndex((c) => c.id === id)
  return { scannedAt: finished, durationMs: Math.max(0, finished - started), servers: [...servers], agents: [...agents].sort((a, b) => order(a.id) - order(b.id)), keys, partial: [...new Set(partial)] }
}

export interface Detector {
  /** The same report for every caller within a few seconds (onboarding, the side panel and Settings can all ask at once); `refresh` forces a new scan. */
  scan(opts?: { refresh?: boolean; signal?: AbortSignal }): Promise<DetectionReport>
  invalidate(): void
}

export function createDetector(base: DetectOptions & { ttlMs?: number } = {}): Detector {
  const ttl = base.ttlMs ?? CACHE_MS
  const now = base.now ?? Date.now
  let cache: DetectionReport | undefined
  let inflight: Promise<DetectionReport> | undefined
  return {
    async scan(opts = {}) {
      if (!opts.refresh && cache && now() - cache.scannedAt < ttl) return cache
      // a caller that can cancel gets its own scan (cancelling must not cancel everyone else's)
      if (opts.signal) return detectOnComputer({ ...base, signal: opts.signal })
      if (!inflight) {
        inflight = detectOnComputer(base)
          .then((r) => {
            cache = r
            return r
          })
          .finally(() => {
            inflight = undefined
          })
      }
      return inflight
    },
    invalidate() {
      cache = undefined
    },
  }
}
