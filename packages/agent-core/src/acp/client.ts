// SPDX-License-Identifier: AGPL-3.0-only
// Model and reasoning-effort reading (readModels, splitModelId, modelSwitchFor) ported from BrowserOS apps/server/src/api/services/acpx-probe/probeAgent.ts
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: it reads Acira's own session/new reply and keeps the agent's current model, nothing is chosen for it.
// A small Agent Client Protocol (ACP v1, https://agentclientprotocol.com, Apache-2.0) CLIENT over a child process's stdio (newline-delimited
// JSON-RPC 2.0). Acira plays the "editor" role: it starts the person's coding agent, opens a session with Acira's MCP endpoint as the only tool
// server, sends the task and renders what streams back.
//
// What this client deliberately does NOT do: it advertises no file-system and no terminal capability, answers every `fs/*`, `terminal/*` and
// unknown request from the agent with a JSON-RPC error (and reports it), and never calls `authenticate` (the person signs in with the CLI itself).

import { childProcessSpawner, type AcpProcess, type Spawner } from './proc'

export const ACP_PROTOCOL_VERSION = 1
const MAX_LINE_BYTES = 8 * 1024 * 1024
const MAX_STDERR = 16 * 1024

export type JsonRpcId = number | string

export interface AcpMcpServerHttp {
  type: 'http'
  name: string
  url: string
  headers: Array<{ name: string; value: string }>
}

export interface AcpInitializeResult {
  protocolVersion?: number
  agentCapabilities?: { mcpCapabilities?: { http?: boolean; sse?: boolean }; promptCapabilities?: Record<string, unknown>; loadSession?: boolean; [k: string]: unknown }
  agentInfo?: { name?: string; title?: string; version?: string }
  authMethods?: Array<{ id: string; name?: string }>
  [k: string]: unknown
}

export type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | (string & {})

export interface AcpPermissionRequest {
  sessionId: string
  toolCall: { toolCallId?: string; title?: string; name?: string; kind?: string; rawInput?: unknown; status?: string; [k: string]: unknown }
  options: Array<{ optionId: string; name?: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | (string & {}) }>
  _meta?: unknown
}

/** One streamed update (the `update` of a session/update notification), left loosely typed: adapters add fields. */
export interface AcpSessionUpdate {
  sessionUpdate: string
  content?: { type?: string; text?: string; [k: string]: unknown }
  toolCallId?: string
  title?: string
  name?: string | null
  kind?: string
  status?: string
  rawInput?: unknown
  [k: string]: unknown
}

export type DeniedKind = 'fs' | 'terminal' | 'other'

export interface AcpClientHandlers {
  onUpdate(sessionId: string, update: AcpSessionUpdate): void
  /** The agent asked to run one of ITS tools. Return the option to select, or undefined to cancel. */
  onPermission(req: AcpPermissionRequest): Promise<string | undefined> | string | undefined
  /** The agent asked for something this client never grants (fs / terminal / unknown). The request was refused. */
  onDenied(kind: DeniedKind, method: string): void
  onStderr?(text: string): void
  /** Any other notification from the agent (extensions such as `_claude/sdkMessage`). QA tooling only; the host does not use it. */
  onNotify?(method: string, params: unknown): void
  /** SEC-R110: the agent's own process has really started (its pid). */
  onSpawn?(pid: number): void
  /** SEC-R110: the agent's process started a program (its pid, and the time in epoch ms at which that was seen): kept so that it can still be ended if the agent goes first. */
  onChild?(pid: number, at: number): void
  onExit(info: { code: number | null; signal: string | null; error?: string }): void
}

export class AcpError extends Error {
  constructor(
    readonly code: number | 'exit' | 'timeout' | 'closed',
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
    this.name = 'AcpError'
  }
}

interface Pending {
  resolve(v: unknown): void
  reject(e: unknown): void
  method: string
  timer?: ReturnType<typeof setTimeout>
}

export interface AcpClientOptions {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd: string
  clientInfo: { name: string; title: string; version: string }
  handlers: AcpClientHandlers
  platform?: NodeJS.Platform
  /** How the process is started (Electron's utility process for a Node adapter inside the installed browser). Default: child_process. */
  spawner?: Spawner
  /** A Node script (an ACP adapter) to run: with a utility-process spawner it runs there, else `command` + `args` are used. */
  nodeScript?: string
}

/** How a session's model is switched: the unstable `session/set_model`, or a `model` config option (`session/set_config_option`). */
export type AcpModelSwitch = { kind: 'model' } | { kind: 'config'; configId: string }

export interface AcpNewSession {
  sessionId: string
  /** The models the agent offered for this session (empty: it offers none). Bare ids: a reasoning effort is never part of one (see `efforts`). */
  models?: Array<{ id: string; name: string; /** the agent's own one-line description (Claude Code: "Sonnet 4.6 · Best for everyday tasks"): what an alias resolves to */ description?: string }>
  /** The (bare) model the session starts on. */
  currentModel?: string
  switch?: AcpModelSwitch
  /** R101 conn (ported from BrowserOS): the reasoning efforts the agent reports (its ids are `model[effort]` / `model/effort`), low to max. Absent: the agent reports none. */
  efforts?: string[]
  currentEffort?: string
  /** The agent's own compound ids (`gpt-5.5[medium]`), the only way to set model and effort together with `session/set_model`. */
  compound?: string[]
  /** MODEL-MENU: the efforts each model takes, read from its compound ids (`gpt-5.5[low|medium|high|xhigh]`): a model absent here takes the agent-wide `efforts`. */
  effortsByModel?: Record<string, string[]>
  /** MODEL-MENU: the agent offers the effort as a config option of its own (the ACP `thought_level` category: Claude Code, opencode, Gemini CLI...): it is set with `session/set_config_option`. */
  effortConfig?: { configId: string }
  /** EFFORT-FIX: the agent offers a "fast mode" switch (config option `fast-mode`): the model it was read for has the faster tier; `note` is the agent's own words ("1.5x speed, increased usage"). */
  fastConfig?: { configId: string; note?: string }
}

const clip = (v: unknown, n: number): string => (typeof v === 'string' ? v.replace(/\p{Cc}/gu, ' ').trim().slice(0, n) : '')

// R101 conn: the model/effort split below is ported from BrowserOS (AGPL-3.0-or-later, Copyright 2025 BrowserOS),
// packages/browseros-agent/apps/server/src/api/services/acpx-probe/probeAgent.ts (COMPOUND_MODEL_PATTERN, splitCompoundModels, normalizeProbeResult), adapted to Acira's session/new reading.
// Codex's ACP versions encode the effort as either model[effort] or model/effort.
const COMPOUND_MODEL = /^(.+?)(?:\[(low|medium|high|xhigh|max|ultra)\]|\/(low|medium|high|xhigh|max|ultra))$/i
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const stripEffortFromName = (name: string): string => name.replace(/\s*\((low|medium|high|xhigh|max|ultra)\)\s*$/i, '').trim()

/** `gpt-5.5[high]` -> `{ model: 'gpt-5.5', effort: 'high' }`; a bare id has no effort. */
export function splitModelId(id: string): { model: string; effort?: string } {
  const m = COMPOUND_MODEL.exec(id)
  return m && m[1] ? { model: m[1], effort: (m[2] ?? m[3])!.toLowerCase() } : { model: id }
}

/**
 * The models a session/new reply offers, the way BrowserOS reads an agent: the `model` config option (a select) when there is one, else `models.availableModels`; compound ids
 * (`gpt-5.5[low|medium|high|xhigh]`) are split into a bare model list plus the agent's reasoning efforts. The agent's own current model is named; nothing is chosen for it. Anything unreadable is "none".
 */
export function readModels(models: unknown, configOptions: unknown): Pick<AcpNewSession, 'models' | 'currentModel' | 'switch' | 'efforts' | 'currentEffort' | 'compound' | 'effortsByModel' | 'effortConfig' | 'fastConfig'> {
  const base = readModelsBase(models, configOptions)
  // EFFORT-FIX: the agent's own "fast mode" switch (Codex: config option `fast-mode`, off | on, "1.5x speed, increased usage"; offered only for a model that has the faster tier)
  if (Array.isArray(configOptions)) {
    for (const o of configOptions as Array<Record<string, unknown> | null>) {
      const id = clip(o?.id, 80)
      if (!/^fast[-_]?mode$/i.test(id)) continue
      const values = (Array.isArray(o?.options) ? (o!.options as Array<Record<string, unknown> | null>) : []).map((x) => clip(x?.value ?? x?.id, 20).toLowerCase())
      if (!values.includes('on')) continue
      const note = clip(o?.description, 90)
      return { ...base, fastConfig: { configId: id, ...(note ? { note } : {}) } }
    }
  }
  return base
}

function readModelsBase(models: unknown, configOptions: unknown): Pick<AcpNewSession, 'models' | 'currentModel' | 'switch' | 'efforts' | 'currentEffort' | 'compound' | 'effortsByModel' | 'effortConfig'> {
  const m = models && typeof models === 'object' ? (models as { availableModels?: unknown; currentModelId?: unknown }) : undefined
  // 1. availableModels, split into bare models and efforts
  const bare = new Map<string, { id: string; name: string; description?: string }>()
  const efforts = new Set<string>()
  const compound: string[] = []
  const byModel = new Map<string, Set<string>>()
  if (m && Array.isArray(m.availableModels)) {
    for (const x of (m.availableModels as Array<Record<string, unknown> | null>).slice(0, 120)) {
      const id = clip(x?.modelId ?? x?.id, 120)
      if (!id) continue
      const name = clip(x?.name, 80) || id
      const description = clip(x?.description, 160)
      const s = splitModelId(id)
      if (s.effort) {
        efforts.add(s.effort)
        compound.push(id)
        byModel.set(s.model, (byModel.get(s.model) ?? new Set<string>()).add(s.effort))
        if (!bare.has(s.model)) bare.set(s.model, { id: s.model, name: stripEffortFromName(name) || s.model, ...(description ? { description } : {}) })
      } else if (!bare.has(id)) bare.set(id, { id, name, ...(description ? { description } : {}) })
    }
  }
  const cur = splitModelId(clip(m?.currentModelId, 120))
  const orderedEfforts = EFFORT_ORDER.filter((e) => efforts.has(e)).concat([...efforts].filter((e) => !EFFORT_ORDER.includes(e)))
  const order = (set: Iterable<string>): string[] => { const all = new Set(set); return EFFORT_ORDER.filter((e) => all.has(e)).concat([...all].filter((e) => !EFFORT_ORDER.includes(e))) }
  const effortsByModel = Object.fromEntries([...byModel].map(([k, v]) => [k, order(v)]))
  let effortPart: Partial<Pick<AcpNewSession, 'efforts' | 'currentEffort' | 'compound' | 'effortsByModel' | 'effortConfig'>> = orderedEfforts.length > 0 ? { efforts: orderedEfforts, ...(cur.effort && efforts.has(cur.effort) ? { currentEffort: cur.effort } : orderedEfforts.includes('medium') ? { currentEffort: 'medium' } : {}), compound, effortsByModel } : {}
  // MODEL-MENU: an agent that offers its effort as a config option of its own (ACP category `thought_level`) is read the same way and set through that option; the agent's own compound ids win when it has both
  if (Array.isArray(configOptions) && orderedEfforts.length === 0) {
    for (const o of configOptions as Array<Record<string, unknown> | null>) {
      const id = clip(o?.id, 80)
      if (!id || !(o?.category === 'thought_level' || /^(effort|reasoning_effort|thought_level|thinking_level|reasoning)$/.test(id))) continue
      const values = (Array.isArray(o?.options) ? (o!.options as Array<Record<string, unknown> | null>) : []).map((x) => clip(x?.value ?? x?.id, 40).toLowerCase()).filter(Boolean)
      if (values.length < 2) continue
      const levels = order(values)
      const now = clip(o?.currentValue, 40).toLowerCase()
      effortPart = { efforts: levels, ...(levels.includes(now) ? { currentEffort: now } : {}), effortConfig: { configId: id } }
      break
    }
  }
  // 2. the `model` config option wins for the list (it names the model the agent runs on now, even one its own list does not offer)
  if (Array.isArray(configOptions)) {
    for (const o of configOptions as Array<Record<string, unknown> | null>) {
      const id = clip(o?.id, 80)
      if (!id || !(o?.category === 'model' || id === 'model')) continue
      const options = Array.isArray(o?.options) ? (o!.options as Array<Record<string, unknown> | null>) : []
      const list = options.map((x) => ({ id: clip(x?.value ?? x?.id, 120), name: clip(x?.name, 80), description: clip(x?.description, 160) })).filter((x) => x.id).map((x) => ({ id: x.id, name: x.name || x.id, ...(x.description ? { description: x.description } : {}) })).slice(0, 40)
      if (list.length > 0) return { models: list, ...(clip(o?.currentValue, 120) ? { currentModel: clip(o?.currentValue, 120) } : cur.model ? { currentModel: cur.model } : {}), switch: { kind: 'config', configId: id }, ...effortPart }
    }
  }
  if (bare.size > 0) return { models: [...bare.values()].slice(0, 40), ...(cur.model ? { currentModel: cur.model } : {}), switch: { kind: 'model' }, ...effortPart }
  return effortPart.efforts ? { ...effortPart } : {}
}

/** What to send to switch a session to `model` (bare) and/or `effort`: the agent's compound id when its list has one, else the plain model through its own switch. Undefined: nothing to send. */
export function modelSwitchFor(s: Pick<AcpNewSession, 'switch' | 'compound' | 'currentModel' | 'currentEffort' | 'efforts'>, model: string | undefined, effort: string | undefined): { how: AcpModelSwitch; id: string } | undefined {
  const bare = model ?? s.currentModel
  if (!bare) return undefined
  if (s.compound && s.compound.length > 0) {
    const want = `${bare}[${effort ?? s.currentEffort ?? 'medium'}]`
    const hit = s.compound.find((c) => c.toLowerCase() === want.toLowerCase()) ?? s.compound.find((c) => splitModelId(c).model === bare && splitModelId(c).effort === (effort ?? s.currentEffort))
    if (hit) return { how: { kind: 'model' }, id: hit }
  }
  if (model && s.switch) return { how: s.switch, id: model }
  return undefined
}

/**
 * MODEL-MENU3: an agent that switches its model through a config option and offers its effort as another (Claude Code: `model` and `effort`) takes different levels per model (Haiku none, Sonnet and
 * Opus their own). Its session/new reply names the levels of the CURRENT model only, so each model is switched to in the throwaway probe session and the options the agent answers with are read
 * (nothing is sent to a model). Undefined when the agent does not work that way or any model cannot be read: the agent-wide list then stands.
 */
export async function readEffortsByModel(
  client: Pick<AcpClient, 'setConfigOptionRead'>,
  s: Pick<AcpNewSession, 'sessionId' | 'models' | 'switch' | 'effortConfig' | 'effortsByModel'>,
  timeoutMs = 8_000,
): Promise<Record<string, string[]> | undefined> {
  if (!s.models || s.models.length < 2 || s.switch?.kind !== 'config' || !s.effortConfig || s.effortsByModel) return undefined
  const out: Record<string, string[]> = {}
  for (const m of s.models.slice(0, 12)) {
    try {
      const options = await client.setConfigOptionRead(s.sessionId, s.switch.configId, m.id, timeoutMs)
      if (!Array.isArray(options)) return undefined
      out[m.id] = readModels(undefined, options).efforts ?? []
    } catch {
      return undefined
    }
  }
  return out
}

export class AcpClient {
  private proc?: AcpProcess
  private nextId = 1
  private readonly pending = new Map<JsonRpcId, Pending>()
  private buffer = ''
  private exited = false
  private stderrTail = ''
  private readonly platform: NodeJS.Platform
  /** Resolves when the process has exited. */
  readonly exit: Promise<{ code: number | null; signal: string | null; error?: string }>
  private resolveExit!: (v: { code: number | null; signal: string | null; error?: string }) => void

  constructor(private readonly o: AcpClientOptions) {
    this.platform = o.platform ?? process.platform
    this.exit = new Promise((resolve) => {
      this.resolveExit = resolve
    })
  }

  get pid(): number | undefined {
    return this.proc?.pid
  }

  get hasExited(): boolean {
    return this.exited
  }

  /** The tail of what the process wrote to stderr (for failure messages; never shown raw to the person). */
  get stderr(): string {
    return this.stderrTail
  }

  start(): void {
    const spawner = this.o.spawner ?? childProcessSpawner
    let proc: AcpProcess
    try {
      proc = spawner({ command: this.o.command, args: this.o.args, env: this.o.env, cwd: this.o.cwd, platform: this.platform, ...(this.o.nodeScript ? { nodeScript: this.o.nodeScript } : {}) })
    } catch (e) {
      this.onExit({ code: null, signal: null, error: e instanceof Error ? e.message : 'spawn failed' })
      return
    }
    this.proc = proc
    proc.onSpawn?.((pid) => { try { this.o.handlers.onSpawn?.(pid) } catch { /* a listener must not break the client */ } })
    proc.onChild?.((pid, at) => { try { this.o.handlers.onChild?.(pid, at) } catch { /* a listener must not break the client */ } })
    proc.onStdout((chunk) => this.onData(chunk))
    proc.onStderr((chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-MAX_STDERR)
      try {
        this.o.handlers.onStderr?.(chunk)
      } catch {
        /* a listener must not break the client */
      }
    })
    proc.onExit((info) => this.onExit(info))
  }

  private onExit(info: { code: number | null; signal: string | null; error?: string }): void {
    if (this.exited) return
    this.exited = true
    const why = info.error ? `The agent could not be started (${info.error}).` : `The agent process ended${info.code !== null ? ` (exit code ${info.code})` : info.signal ? ` (${info.signal})` : ''}.`
    for (const [id, p] of [...this.pending]) {
      this.pending.delete(id)
      if (p.timer) clearTimeout(p.timer)
      p.reject(new AcpError('exit', why))
    }
    try {
      this.o.handlers.onExit(info)
    } catch {
      /* ignore */
    }
    this.resolveExit(info)
  }

  /**
   * Kill the process tree now. Pending requests reject with `exit`.
   * The agent's stdin is NOT closed here: an adapter that ends when its stdin closes (most do) would then be gone within a few milliseconds, before the tree kill (a taskkill, which needs the
   * live root to find the tree) has looked, and its own helper programs would stay behind for good (found with the real Electron utility process, tests/agent-shell/kill-tree-real-electron.mjs).
   */
  kill(): void {
    this.proc?.kill()
  }

  // ---- wire ----------------------------------------------------------------------------------------------

  private write(msg: Record<string, unknown>): boolean {
    if (!this.proc || this.exited) return false
    return this.proc.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.exited) return reject(new AcpError('closed', 'The agent is not running.'))
      const id = this.nextId++
      const entry: Pending = { resolve: resolve as (v: unknown) => void, reject, method }
      if (timeoutMs) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new AcpError('timeout', `The agent did not answer ${method} in time.`))
        }, timeoutMs)
      }
      this.pending.set(id, entry)
      if (!this.write({ id, method, params })) {
        this.pending.delete(id)
        if (entry.timer) clearTimeout(entry.timer)
        reject(new AcpError('closed', 'The agent is not running.'))
      }
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params })
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > MAX_LINE_BYTES * 2) {
      // a runaway line: the agent is misbehaving; end it rather than grow without bound
      this.buffer = ''
      this.kill()
      return
    }
    let idx: number
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim()
      this.buffer = this.buffer.slice(idx + 1)
      if (!line) continue
      if (line.length > MAX_LINE_BYTES) continue
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        continue // adapters sometimes print log lines on stdout: not protocol
      }
      if (typeof msg === 'object' && msg !== null && !Array.isArray(msg)) void this.onMessage(msg as Record<string, unknown>)
    }
  }

  private async onMessage(m: Record<string, unknown>): Promise<void> {
    const id = m.id as JsonRpcId | undefined
    const method = typeof m.method === 'string' ? m.method : undefined
    if (method === undefined) {
      // a response
      if (id === undefined || id === null) return
      const p = this.pending.get(id)
      if (!p) return
      this.pending.delete(id)
      if (p.timer) clearTimeout(p.timer)
      const err = m.error as { code?: number; message?: string; data?: unknown } | undefined
      if (err) p.reject(new AcpError(typeof err.code === 'number' ? err.code : -32000, typeof err.message === 'string' ? err.message : `${p.method} failed`, err.data))
      else p.resolve(m.result)
      return
    }
    const params = (m.params ?? {}) as Record<string, any>
    if (id === undefined || id === null) {
      if (method === 'session/update') {
        const update = params.update
        if (update && typeof update === 'object' && typeof params.sessionId === 'string') {
          try {
            this.o.handlers.onUpdate(params.sessionId, update as AcpSessionUpdate)
          } catch {
            /* rendering must not break the protocol loop */
          }
        }
      } else {
        try {
          this.o.handlers.onNotify?.(method, m.params)
        } catch {
          /* a listener must not break the client */
        }
      }
      return
    }
    // a request FROM the agent
    try {
      if (method === 'session/request_permission') {
        const req = params as unknown as AcpPermissionRequest
        let optionId: string | undefined
        try {
          optionId = await this.o.handlers.onPermission({ sessionId: String(params.sessionId ?? ''), toolCall: (req.toolCall ?? {}) as AcpPermissionRequest['toolCall'], options: Array.isArray(req.options) ? req.options : [], ...(params._meta !== undefined ? { _meta: params._meta } : {}) })
        } catch {
          optionId = undefined
        }
        this.write({ id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } })
        return
      }
      const kind: DeniedKind = method.startsWith('fs/') ? 'fs' : method.startsWith('terminal/') ? 'terminal' : 'other'
      try {
        this.o.handlers.onDenied(kind, method)
      } catch {
        /* ignore */
      }
      this.write({ id, error: { code: -32601, message: kind === 'other' ? `Acira does not support ${method}.` : 'Acira does not give coding agents access to files or a terminal during a browser task.' } })
    } catch {
      this.write({ id, error: { code: -32603, message: 'Internal error' } })
    }
  }

  // ---- protocol -------------------------------------------------------------------------------------------

  async initialize(timeoutMs = 90_000): Promise<AcpInitializeResult> {
    // an agent that answers with nothing, text or a list has said nothing about itself: an empty answer (the host reads the capabilities from it)
    const r = await this.request<AcpInitializeResult | null>(
      'initialize',
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        // No fs, no terminal: this is a browser task. (The agent's own built-in tools are limited separately, see policy.ts.)
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: this.o.clientInfo,
      },
      timeoutMs,
    )
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {}
  }

  async newSession(params: { cwd: string; mcpServers: AcpMcpServerHttp[]; _meta?: Record<string, unknown>; /** ACP `systemPrompt` (an agent that advertises `sessionCapabilities.systemPrompt`): text added to the agent's own system prompt */ systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> } }, timeoutMs = 90_000): Promise<AcpNewSession> {
    const r = await this.request<{ sessionId?: string; models?: unknown; configOptions?: unknown }>('session/new', params, timeoutMs)
    if (!r || typeof r.sessionId !== 'string' || !r.sessionId) throw new AcpError(-32603, 'The agent did not open a session.')
    return { sessionId: r.sessionId, ...readModels(r.models, r.configOptions) }
  }

  /**
   * MDL-1 (audit 99): switch the session's model. ACP agents that offer models say so in the session/new reply (`models`, the unstable session/set_model call, or a `model`
   * config option, session/set_config_option). The agent keeps its own login and plan: only which of ITS models answers changes.
   */
  /** MODEL-MENU: set one of the agent's own config options (its effort: `thought_level`). */
  async setConfigOption(sessionId: string, configId: string, value: string, timeoutMs = 30_000): Promise<void> {
    await this.request('session/set_config_option', { sessionId, configId, value }, timeoutMs)
  }

  /** MODEL-MENU3: the same call, answering with the options the agent offers AFTER the change (ACP: the reply carries the whole `configOptions` list; a model's own effort levels change with the model). */
  async setConfigOptionRead(sessionId: string, configId: string, value: string, timeoutMs = 30_000): Promise<unknown> {
    const r = await this.request<{ configOptions?: unknown } | undefined>('session/set_config_option', { sessionId, configId, value }, timeoutMs)
    return r && typeof r === 'object' ? r.configOptions : undefined
  }

  async setModel(sessionId: string, how: AcpModelSwitch, modelId: string, timeoutMs = 30_000): Promise<void> {
    if (how.kind === 'config') await this.request('session/set_config_option', { sessionId, configId: how.configId, value: modelId }, timeoutMs)
    else await this.request('session/set_model', { sessionId, modelId }, timeoutMs)
  }

  async prompt(sessionId: string, text: string): Promise<{ stopReason: StopReason }> {
    const r = await this.request<{ stopReason?: unknown } | null>('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
    // the turn ended; an agent that does not say why (nothing, an empty object, a stop reason that is not text) simply ended it
    return { stopReason: typeof r?.stopReason === 'string' && r.stopReason ? r.stopReason : 'end_turn' }
  }

  /** Ask the agent to stop the turn (best effort); Stop does not wait for it, it kills the process. */
  cancel(sessionId: string): void {
    this.notify('session/cancel', { sessionId })
  }
}
