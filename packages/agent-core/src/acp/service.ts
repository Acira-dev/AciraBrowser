// SPDX-License-Identifier: AGPL-3.0-only
// The panel-facing side of "Use your coding agent": detection (cached), which agent the person chose as the engine of new tasks, the one-click
// adapter set-up, and the IPC handlers acp.status / acp.select / acp.setup. The host (host.ts) runs the tasks.

import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ProfileRef, Store } from '../contracts'
import type { McpEndpoint } from '../mcp/server'
import type { Clock, Logger, RuntimePort } from '../mcp/ports'
import { BootstrapError, installClaudeSdk, materializeBundled, readManifest, type SetupFetch } from './bootstrap'
import { detectAgents, type DetectedAgent, type DetectDeps } from './detect'
import { AcpHost, type AcpHostDeps, type AgentModels } from './host'
import { adapterComplete, adapterEntry, agentTreeDir, findOnPath, runCapture, type CaptureResult } from './launch'
import { ownSettingsLines, ownSettingsPrint, type OwnConfigDeps } from './own-config'
import type { PendingKills } from './pending-kills'
import { defaultSpawner, type Spawner } from './proc'
import { ACP_AGENT_IDS, ACP_AGENTS, ACP_POLICY, type AcpAgentId, type AcpAgentView } from './types'

/**
 * The folder of adapters that ships inside the installed app: ACIRA_ACP_BUNDLED_DIR (dev / tests), `<resources>/acp-adapters` (installed build),
 * `<apps/acira-browser>/build/acp-adapters` (what scripts/stage-acp-adapters.mjs writes in a source checkout). The first one with a manifest wins.
 */
export function locateBundledAdapters(o: { env?: NodeJS.ProcessEnv; resourcesPath?: string; agentDir?: string }): string | undefined {
  const candidates = [o.env?.ACIRA_ACP_BUNDLED_DIR, o.resourcesPath ? join(o.resourcesPath, 'acp-adapters') : undefined, o.agentDir ? join(o.agentDir, '..', '..', 'build', 'acp-adapters') : undefined]
  for (const c of candidates) if (c && existsSync(join(c, 'manifest.json'))) return c
  return undefined
}

const CACHE_MS = 30_000
const SETUP_TIMEOUT_MS = 8 * 60 * 1000

interface SettingsRow {
  id: string
  engine?: AcpAgentId | ''
  /** Agents whose LIMITED isolation the person acknowledged (needed before such an agent can run a task). */
  ack?: AcpAgentId[]
  /**
   * R101 SEC-L2b: what the agent's OWN settings pre-approved when the person acknowledged it: only short keys (acp/own-config.ts ownSettingsPrint), never a line or a value.
   * A later setting that is not among them switches the agent off again until the person acknowledges the new list.
   */
  ackPrint?: Partial<Record<AcpAgentId, string[]>>
}

export interface AcpServiceDeps {
  store: Store
  endpoint: McpEndpoint
  runtime: RuntimePort
  /** `<data>/acp-adapters` (writable) and `<data>/acp-workspace`. */
  adaptersDir: string
  workspaceDir: string
  /** The adapters shipped inside the app (see locateBundledAdapters). */
  bundledDir?: string
  /** Test seams: the network for the Agent SDK download; how processes are started. */
  fetch?: SetupFetch
  spawner?: Spawner
  /** SEC-R110: the record of what each hosted agent started (pid + creation time), so a program that outlives its agent can still be ended. */
  pendingKills?: PendingKills
  profile?: () => Promise<ProfileRef | undefined>
  scrub?: (text: string) => string
  /** R1-FEATURES: the notes the person saved, as one labelled block for the hosted agent's turn ('' = none / off for this chat). */
  memoryNotes?: AcpHostDeps['memoryNotes']
  clock?: Clock
  log?: Logger
  version?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** The person's home folder and the read-only file seams of an agent's own settings (default: the real ones). */
  home?: string
  ownRead?: OwnConfigDeps['read']
  ownList?: OwnConfigDeps['list']
  /** Test seams. */
  detect?: DetectDeps['run']
  launchOverride?: AcpHostDeps['launchOverride']
  budgets?: AcpHostDeps['budgets']
  leaseWaitMs?: number
  /** R2-STALL: seconds of silence after a task is sent before the thread says so (default 20 s; tests shorten it) */
  slowAfterMs?: number
  trace?: boolean
  /** Choosing an agent as the engine first greets its connector (see AcpHost.probe). Default on; a test with a stand-in detection and no connector turns it off. */
  probeOnSelect?: boolean
  /** Test seams of the npm set-up: where npm is (default: looked up on the PATH, then in the usual folders: a test must name its stand-in, or this computer's own npm could be found) and how long it may run (default 8 minutes). */
  npmPath?: () => string | undefined
  setupTimeoutMs?: number
}

export interface AcpStatus {
  agents: AcpAgentView[]
  /** The agent chosen as the engine of new tasks ('' = Acira's own agent with the person's model). */
  engine: AcpAgentId | ''
  /** Exactly what a hosted agent may touch. Shown in the panel so the person knows. */
  policy: { files: false; terminal: false; browser: 'through_acira_gate'; note: string }
  running: Array<{ runId: string; chatId: string; agent: AcpAgentId }>
  settingUp?: AcpAgentId
}

export interface AcpService {
  host: AcpHost
  status(refresh?: boolean, quick?: boolean): Promise<AcpStatus>
  engine(): AcpAgentId | ''
  select(id: AcpAgentId | '', opts?: { acknowledge?: boolean }): Promise<AcpStatus>
  setup(id: AcpAgentId): Promise<{ ok: boolean; code?: string; message?: string; status: AcpStatus }>
  ipc: Record<'acp.status' | 'acp.select' | 'acp.setup', (payload: unknown, ctx?: { senderIsPanel?: boolean }) => Promise<unknown>>
  dispose(): Promise<void>
}

const POLICY_NOTE = 'A coding agent you pick here only works through Acira\'s browser tools, under the same rules, approvals and Stop as Acira\'s own agent. It gets no access to your files or a terminal. Browser tasks only.'

/** The model facts of a status row (R101 conn): the agent's models, its own default and its reasoning efforts. */
function modelFields(m: AgentModels): Pick<AcpAgentView, 'models' | 'currentModel' | 'efforts' | 'currentEffort' | 'effortsByModel'> {
  // EFFORT-FIX: a model the agent offers its fast mode for carries `fast` (the agent's own words as the note)
  return { models: m.fastModels?.length ? m.models.map((x) => (m.fastModels!.includes(x.id) ? { ...x, fast: { ...(m.fastNote ? { note: m.fastNote } : {}) } } : x)) : m.models, ...(m.current ? { currentModel: m.current } : {}), ...(m.efforts && m.efforts.length > 0 ? { efforts: m.efforts, ...(m.currentEffort ? { currentEffort: m.currentEffort } : {}), ...(m.effortsByModel && Object.keys(m.effortsByModel).length > 0 ? { effortsByModel: m.effortsByModel } : {}) } : {}) }
}

function obj(p: unknown): Record<string, unknown> {
  return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {}
}

/**
 * Why the connector could not be set up through npm, in the app's own words (R101: a failure says what is wrong and what to do; it never blames the connection when the connection is fine).
 * The sentence comes from this fixed list: npm's own text holds folders, addresses and a proxy's password, so none of it is shown. `code` is for the log and the panel; the first rule that matches wins.
 * (Order matters: a 404 says "you do not have permission to access it", so "not found" is read before "permission".)
 */
export interface SetupProblem {
  code: 'offline' | 'not_found' | 'permission' | 'disk_full' | 'tls' | 'timeout' | 'needs_node' | 'install_failed'
  message: string
}
const PROBLEMS: Record<SetupProblem['code'], string> = {
  offline: 'The npm registry could not be reached, so the connector was not downloaded. Check your internet connection, then press Set up again.',
  not_found: 'The connector was not found on the npm registry (this version may not be published). Update Acira, or press Set up again later.',
  permission: 'Acira is not allowed to write the connector into its own folder. Check that your account can write there, then press Set up again.',
  disk_full: 'There is not enough free space to install the connector. Free some space, then press Set up again.',
  tls: 'A secure connection to the npm registry could not be made. A proxy, or a wrong date on this computer, can cause this. Fix that, then press Set up again.',
  timeout: 'Setting up took too long and was stopped. Press Set up again; if it keeps happening, check your internet connection.',
  needs_node: 'Node.js (npm) could not be started. Reinstall it from nodejs.org, then press Set up again.',
  install_failed: 'The connector could not be installed because npm stopped with an error. Press Set up again.',
}
const PROBLEM_RULES: Array<[SetupProblem['code'], RegExp]> = [
  ['not_found', /\bE404\b|404 Not Found|is not in this registry|\bETARGET\b|No matching version/i],
  ['disk_full', /\b(?:ENOSPC|EDQUOT)\b|no space left|disk quota/i],
  ['permission', /\b(?:EACCES|EPERM|EROFS)\b|permission denied|operation not permitted|read-only file system/i],
  ['tls', /\b(?:CERT_[A-Z_]+|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|ERR_TLS_[A-Z_]+)\b|certificate has expired/i],
  ['offline', /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ERR_SOCKET_TIMEOUT|FETCH_ERROR)\b|npm (?:error|ERR!) network\b|network request to|getaddrinfo|socket hang up/i],
]
/** What a finished `npm install` that did not succeed says went wrong. Never throws; an unknown failure is "npm stopped", never "the connection". */
export function setupProblemOf(r: Pick<CaptureResult, 'code' | 'stderr' | 'timedOut' | 'error'>): SetupProblem {
  const pick = (code: SetupProblem['code']): SetupProblem => ({ code, message: PROBLEMS[code] })
  if (r.timedOut) return pick('timeout')
  // npm itself could not be started (not there any more, not runnable, refused): nothing it printed can be read
  if (r.code === null && r.error) return pick('needs_node')
  const text = `${r.stderr ?? ''}\n${r.error ?? ''}`
  for (const [code, re] of PROBLEM_RULES) if (re.test(text)) return pick(code)
  return pick('install_failed')
}

export function createAcpService(deps: AcpServiceDeps): AcpService {
  const now = (): number => (deps.clock ?? { now: () => Date.now() }).now()
  let cache: { at: number; value: Record<AcpAgentId, DetectedAgent> } | undefined
  let inflight: Promise<Record<AcpAgentId, DetectedAgent>> | undefined
  let settingUp: AcpAgentId | undefined
  const settings = () => deps.store.repo<SettingsRow>('settings')
  const ownDeps = (): OwnConfigDeps => ({ env: deps.env ?? process.env, home: deps.home ?? homedir(), ...(deps.ownRead ? { read: deps.ownRead } : {}), ...(deps.ownList ? { list: deps.ownList } : {}) })
  /**
   * Has the person acknowledged this agent AND is what they acknowledged still all there is? R101 SEC-L2b (S2): the agent's own settings are read again each time this is asked (a few
   * small files); a pre-approved tool or program that was not among the keys kept at the acknowledgement makes it "not acknowledged" again, with `since` = what they accepted (the lines
   * then show only the differences). An acknowledgement made before the keys were kept adopts what is there now as its baseline (nothing to compare it with, and no new question).
   */
  const ackCheck = (id: AcpAgentId): { acknowledged: boolean; since?: string[] } => {
    const row = settings().get('acp.engine')
    if (!(row?.ack ?? []).includes(id)) return { acknowledged: false }
    const now = ownSettingsPrint(id, ownDeps())
    if (!now) return { acknowledged: true } // Claude Code and Hermes: no settings of theirs are read
    const stored = row?.ackPrint?.[id]
    if (!stored) {
      settings().put({ ...(row as SettingsRow), ackPrint: { ...(row?.ackPrint ?? {}), [id]: now } })
      return { acknowledged: true }
    }
    if (now.some((k) => !stored.includes(k))) {
      deps.log?.('warn', 'acp: own settings of the agent changed since the person acknowledged it', { agent: id })
      return { acknowledged: false, since: stored }
    }
    return { acknowledged: true }
  }
  const acknowledged = (id: AcpAgentId): boolean => ackCheck(id).acknowledged
  const engine = (): AcpAgentId | '' => {
    const e = settings().get('acp.engine')?.engine
    return e && (ACP_AGENT_IDS as readonly string[]).includes(e) ? e : ''
  }

  const detect = async (refresh = false): Promise<Record<AcpAgentId, DetectedAgent>> => {
    if (!refresh && cache && now() - cache.at < CACHE_MS) return cache.value
    if (!inflight) {
      inflight = detectAgents({ adaptersDir: deps.adaptersDir, ...(deps.bundledDir ? { bundledDir: deps.bundledDir } : {}), ...(deps.env ? { env: deps.env } : {}), ...(deps.platform ? { platform: deps.platform } : {}), ...(deps.detect ? { run: deps.detect } : {}), ...(deps.home ? { home: deps.home } : {}), ...(deps.ownRead ? { ownRead: deps.ownRead } : {}), ...(deps.ownList ? { ownList: deps.ownList } : {}), selected: engine() })
        .then((value) => {
          cache = { at: now(), value }
          return value
        })
        .finally(() => {
          inflight = undefined
        })
    }
    return inflight
  }

  const host = new AcpHost({
    endpoint: deps.endpoint,
    runtime: deps.runtime,
    store: deps.store,
    detect: () => detect(false),
    isAcknowledged: acknowledged,
    adaptersDir: deps.adaptersDir,
    ...(deps.bundledDir ? { bundledDir: deps.bundledDir } : {}),
    // inside the installed browser a Node adapter runs in an Electron utility process (the RunAsNode fuse is off); elsewhere in a plain child process
    spawner: deps.spawner ?? defaultSpawner(deps.adaptersDir),
    workspaceDir: deps.workspaceDir,
    ...(deps.profile ? { profile: deps.profile } : {}),
    ...(deps.scrub ? { scrub: deps.scrub } : {}),
    ...(deps.memoryNotes ? { memoryNotes: deps.memoryNotes } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.budgets ? { budgets: deps.budgets } : {}),
    ...(deps.version ? { version: deps.version } : {}),
    ...(deps.launchOverride ? { launchOverride: deps.launchOverride } : {}),
    ...(deps.leaseWaitMs ? { leaseWaitMs: deps.leaseWaitMs } : {}),
    ...(deps.slowAfterMs ? { slowAfterMs: deps.slowAfterMs } : {}),
    ...(deps.trace ? { trace: true } : {}),
    ...(deps.pendingKills ? { pendingKills: deps.pendingKills } : {}),
  })

  // R101 MODEL-MENU2: the chosen agent is ready but never reported its models (connected by an older build, or its saved list was lost): they are read once in the background (the same greeting +
  // session/new as at connect: nothing is sent to a model), so the menu lists them without a task having been run. `true` while that read runs; a read that found nothing is not repeated for 3 minutes.
  const modelReads = new Map<AcpAgentId, Promise<void>>()
  const modelReadAt = new Map<AcpAgentId, number>()
  const readingModels = (id: AcpAgentId, view: AcpAgentView): boolean => {
    // (a test seam's own launch command stands in for the connector: nothing real to read, and no stray process of a test)
    if (view.status !== 'ready' || deps.probeOnSelect === false || deps.launchOverride?.(id) || host.modelsOf(id)) return false
    if (view.isolation === 'limited' && !acknowledged(id)) return false
    if (modelReads.has(id)) return true
    const last = modelReadAt.get(id)
    if (last !== undefined && now() - last < 3 * 60_000) return false
    modelReadAt.set(id, now())
    modelReads.set(id, host.probe(id).then(() => undefined, () => undefined).finally(() => { modelReads.delete(id) }))
    return true
  }

  // `quick`: the panel and the New Tab only want to know whether the chosen coding agent can run a task. With none chosen that is "no" and nothing is looked up (a first
  // run must not wait for three CLI probes); with one chosen the normal (cached) detection runs.
  const status = async (refresh = false, quick = false): Promise<AcpStatus> => {
    const chosen = engine()
    if (quick && chosen === '') return { agents: [], engine: '', policy: { files: ACP_POLICY.fs, terminal: ACP_POLICY.terminal, browser: 'through_acira_gate', note: POLICY_NOTE }, running: [] }
    const d = await detect(refresh)
    return {
      // (a test seam's own launch command for an agent stands in for its program and connector: it is ready, as select() and start() already treat it)
      agents: ACP_AGENT_IDS.map((id) => {
        const check = ackCheck(id)
        const baseView = d[id].view
        // an agent whose own settings pre-approved something new since the person said yes: its lines are the differences only, read now (not the cached look)
        const base = (baseView.isolationLines ?? []).filter((l) => !l.say.id.startsWith('say.acp.own.'))
        const lines = check.since && base.length > 0 ? { isolationLines: [...base.slice(0, -1), ...ownSettingsLines(id, baseView.name, ownDeps(), check.since), ...base.slice(-1)] } : {}
        const view: AcpAgentView = { ...baseView, ...lines, ...(deps.launchOverride?.(id) ? { installed: true, adapter: 'ready' as const, status: 'ready' as const, guidance: '' } : {}) }
        return { ...view, selected: chosen === id, acknowledged: check.acknowledged, ...(host.modelsOf(id) ? modelFields(host.modelsOf(id)!) : {}), ...(chosen === id && readingModels(id, view) ? { loadingModels: true } : {}) }
      }),
      engine: chosen,
      policy: { files: ACP_POLICY.fs, terminal: ACP_POLICY.terminal, browser: 'through_acira_gate', note: POLICY_NOTE },
      running: host.list().map((r) => ({ runId: r.runId, chatId: r.chatId, agent: r.agent })),
      ...(settingUp ? { settingUp } : {}),
    }
  }

  const select = async (id: AcpAgentId | '', opts: { acknowledge?: boolean } = {}): Promise<AcpStatus> => {
    if (id !== '' && !(ACP_AGENT_IDS as readonly string[]).includes(id)) throw new Error('invalid_agent: That coding agent is not supported.')
    const ack = new Set(settings().get('acp.engine')?.ack ?? [])
    const prints = { ...(settings().get('acp.engine')?.ackPrint ?? {}) }
    if (id !== '') {
      // R101 final (founder P0): "Connected · Using X" is only true when X can run a task right now, so the rule the host applies when a task starts is applied here, on a fresh look
      // (the person may have just signed in): installed, signed in, its connector set up and current. What is missing is said in the agent's own guidance, never answered with a tick.
      const view = (await detect(true))[id].view
      if (view.status !== 'ready' && !deps.launchOverride?.(id)) throw new Error(`not_ready: ${view.guidance}`) // (a test seam's own launch command for THIS agent stands in for its connector, as when a task starts)
      // an agent whose own tools cannot be fully kept off (or whose version was not checked) runs only after the person said they understand
      // (and one whose own settings pre-approved something new since the person said yes: SEC-L2b, the same refusal until they acknowledge the new list)
      if (view.isolation === 'limited' && !(ack.has(id) && ackCheck(id).acknowledged)) {
        if (opts.acknowledge !== true) throw new Error(`needs_ack: ${view.isolationNote}`)
        ack.add(id)
        const now = ownSettingsPrint(id, ownDeps())
        if (now) prints[id] = now
      }
      // and its connector must really come up (a greeting only: no session, no prompt, nothing spent)
      if (deps.probeOnSelect !== false) {
        const hello = await host.probe(id)
        if (!hello.ok) throw new Error(`not_ready: ${hello.why}`)
      }
    }
    settings().put({ id: 'acp.engine', engine: id, ack: [...ack], ackPrint: prints })
    return status(false)
  }

  const setup = async (id: AcpAgentId): Promise<{ ok: boolean; code?: string; message?: string; status: AcpStatus }> => {
    const def = ACP_AGENTS[id]
    if (!def || def.adapter.kind !== 'npm') return { ok: true, status: await status(true) }
    if (settingUp) return { ok: false, code: 'busy', message: 'Another set-up is running. Wait for it to finish.', status: await status(false) }
    const env = deps.env ?? process.env
    const platform = deps.platform ?? process.platform

    // The adapter ships in the app: nothing to install for Codex; for Claude Code copy the shipped tree and download the one package Acira may not ship.
    const shippedEntry = deps.bundledDir ? adapterEntry(def, deps.bundledDir) : undefined
    if (deps.bundledDir && shippedEntry && existsSync(shippedEntry)) {
      if (adapterComplete(def, deps.bundledDir)) return { ok: true, status: await status(true) }
      const manifest = readManifest(deps.bundledDir)
      if (!manifest) return { ok: false, code: 'no_manifest', message: 'This build is missing its connector list. Reinstall Acira.', status: await status(true) }
      settingUp = id
      try {
        await materializeBundled(deps.bundledDir, deps.adaptersDir)
        const doFetch: SetupFetch = deps.fetch ?? ((url, init) => fetch(url, init as RequestInit) as never)
        await installClaudeSdk(manifest, deps.adaptersDir, doFetch)
        return { ok: true, status: await status(true) }
      } catch (e) {
        const code = e instanceof BootstrapError ? e.code : 'install_failed'
        deps.log?.('warn', 'acp: adapter set-up failed', { agent: id, code })
        return { ok: false, code, message: e instanceof BootstrapError ? e.message : 'The connector could not be set up because something unexpected stopped it. Press Set up again.', status: await status(true) }
      } finally {
        settingUp = undefined
        cache = undefined
      }
    }

    // Nothing shipped (a source checkout without the staged folder): the npm fallback, which needs npm on PATH.
    const npm = deps.npmPath ? deps.npmPath() : findOnPath('npm', { env, platform })
    if (!npm) return { ok: false, code: 'needs_node', message: 'Node.js (npm) was not found. Install it from nodejs.org, then press Set up again.', status: await status(true) }
    settingUp = id
    try {
      const tree = agentTreeDir(def, deps.adaptersDir)
      mkdirSync(tree, { recursive: true })
      const pkgJson = join(tree, 'package.json')
      if (!existsSync(pkgJson)) writeFileSync(pkgJson, JSON.stringify({ name: 'acira-acp-adapters', private: true, description: 'Connectors that let Acira talk to your own coding agent (Agent Client Protocol).' }, null, 2))
      const exact = def.adapter.range.replace(/^[\^~]/, '')
      // Into Acira's own folder (one tree per agent), no scripts, no optional (platform) packages: the connector drives YOUR installed CLI, it does not bring its own.
      const r = await runCapture(npm, ['install', '--prefix', tree, '--no-audit', '--no-fund', '--omit=optional', '--ignore-scripts', '--loglevel=error', `${def.adapter.pkg}@${exact}`], { timeoutMs: deps.setupTimeoutMs ?? SETUP_TIMEOUT_MS, env, platform, maxBytes: 16 * 1024 })
      const ok = r.code === 0 && !r.timedOut
      const problem = ok ? undefined : setupProblemOf(r)
      if (problem) deps.log?.('warn', 'acp: adapter set-up failed', { agent: id, code: r.code ?? -1, timedOut: r.timedOut, reason: problem.code }) // (a fixed word: npm's own text is never logged)
      const st = await status(true)
      return problem ? { ok: false, code: problem.code, message: problem.message, status: st } : { ok: true, status: st }
    } finally {
      settingUp = undefined
      cache = undefined
    }
  }

  const panelOnly = (name: string, ctx: { senderIsPanel?: boolean } | undefined): void => {
    if (ctx?.senderIsPanel !== true) throw new Error(`forbidden: ${name} can only be used from the Acira panel`)
  }

  return {
    host,
    status,
    engine,
    select,
    setup,
    ipc: {
      'acp.status': async (p) => status(obj(p).refresh === true, obj(p).quick === true),
      'acp.select': async (p, ctx) => {
        panelOnly('acp.select', ctx)
        const id = obj(p).id
        return select(typeof id === 'string' ? (id as AcpAgentId | '') : '', { acknowledge: obj(p).acknowledge === true })
      },
      'acp.setup': async (p, ctx) => {
        panelOnly('acp.setup', ctx)
        const id = obj(p).id
        if (typeof id !== 'string' || !(ACP_AGENT_IDS as readonly string[]).includes(id)) throw new Error('invalid_agent: That coding agent is not supported.')
        return setup(id as AcpAgentId)
      },
    },
    async dispose() {
      await host.dispose()
    },
  }
}
