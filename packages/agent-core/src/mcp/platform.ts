// SPDX-License-Identifier: AGPL-3.0-only
// Composition root of Stream G. The lead's `createAgentApp` builds this once:
//
//   const hub = new EventHub()
//   const runtime = createAgentRuntime({ ..., tools: [...browserTools, ...platform.metaTools()], emit: (e) => { panel(e); hub.publish(e) } })
//   const port = createRuntimePort({ runtime, hub, pushToPanel: panel })
//   const platform = createPlatform({ store, runtime: port, registry: runtime, browserTools, host, secrets, guard, ... })
//   await platform.start()
//   // IPC: for names in IPC_INVOKE starting with mcp. connectors. schedules. skills. memory. -> platform.invoke(name, payload, ctx)
//   // Prompt slot for B: platform.memoryForPrompt(chatId)
//
// Nothing in here executes a tool or touches CDP: external agents and connectors go through R's dispatcher.

import type { AciraTool, ContentGuard, SecretBox, Store } from '../contracts'
import { MemoryService } from '../memory/service'
import { createProposeMemoryTool } from '../memory/tools'
import { Scheduler, type LoginItemPort, type SchedulerLimits } from '../scheduler/scheduler'
import { createPreviousResultTool, createProposeScheduleTool } from '../scheduler/tools'
import { SkillService } from '../skills/service'
import { TeachService, type TeachHost } from '../skills/teach'
import { ConnectorManager, type OAuthHostDeps } from './client'
import { DirectoryService, localServersForbidden, type DirectoryCacheDoc } from './directory'
import { defaultPathContext, retargetAddress, type BridgeLaunch, type ConnectPlan, type HarnessId, type PathContext } from './config-writer'
import { DiscoveryFile } from './discovery'
import { createPlatformInvoke, type IpcContext, type IpcReply, NOT_HANDLED } from './ipc'
import type { ConnectorTrustRules } from './connector-rules'
import { createIntegrations, type Integrations } from './integrations/hub'
import { loadIntegrationsConfig, type IntegrationsConfig } from './integrations/config'
import type { BrokerPort } from './integrations/broker'
import type { TransportFactory } from './integrations/channels/types'
import type { Clock, Logger, McpHost, RuntimePort, StructuredPort } from './ports'
import { McpEndpoint } from './server'

export interface PlatformDeps {
  store: Store
  runtime: RuntimePort
  /** K37-1: the person's coding agent is working in this chat (the lead's composition knows; the runtime only knows that a run is going). For the sentence of a refused skill start. */
  codingAgentIn?: (chatId: string) => boolean
  /** R's AgentRuntime (registerTool/unregisterTool): connector tools are registered live. */
  registry?: { registerTool(tool: AciraTool, opts?: { replace?: boolean }): void; unregisterTool(name: string): void }
  /** A's browserTools: what external agents see (same names). */
  browserTools: () => AciraTool[]
  /** G2: D2's create_file / file_spec_help / read_file for outside agents (offered while their lease allows actions). Absent: none. */
  fileTools?: () => AciraTool[]
  /** R1-ACTSAFE: the saved-login / saved-card tools, offered ONLY to the person's own hosted coding agent (see GatewayDeps.hostedTools). */
  hostedTools?: () => AciraTool[]
  /** G2: the attachments folder (<agent data>/uploads): read_file may read what the person attached to the run's own chat. */
  uploadsRoot?: () => string | undefined
  host?: McpHost
  /** F's BrowserHost, for "Teach by showing" (acquireCdp, activeTab, onTabClosed). Absent => teaching is unavailable. */
  teachHost?: TeachHost
  secrets?: SecretBox
  /** C's saved rules for the "trust reads" toggle of a connector (see connector-rules.ts; compose: `createConnectorTrustRules(policyService.rules)`). Absent => trust only changes the class. */
  connectorRules?: ConnectorTrustRules
  /** C's content guard (taint check for memory proposals). */
  guard?: Pick<ContentGuard, 'checkFlow'> & Partial<Pick<ContentGuard, 'scrub'>>
  /** SEC-REAL-2 (round 2): the exact-match scrub of secrets that were USED (vault fills, typed credentials), applied on top of the guard's own to notes, skills and scheduled tasks. */
  noteScrub?: (text: string) => string
  /** SEC-REAL-2 (round 2): the sentence that refuses a note / skill / schedule text that looks like a secret (key, card, long random string); undefined = fine. */
  noteRefusal?: (text: string) => string | undefined
  /** S3 / SC-12: did the proposing run have untrusted content in context (or does the text carry tainted page text)? Absent => every proposal is 'untrusted'. */
  scheduleUntrusted?: (runId: string, text: string) => boolean
  profileIdFor?: (runId: string) => string
  /** One structured model call (compose: B's generateStructured bound to a role). Enables the model step of "Tidy memories". */
  structured?: StructuredPort
  /** R101 SEC-L1: which notes the model of "Tidy memories" may be sent (compose resolves the model and asks the content gate per note). */
  modelMaySee?: () => Promise<(m: import('../contracts').Memory) => boolean>
  activeProfileId: () => Promise<string> | string
  /** F: host.setLoginItem. */
  loginItem?: LoginItemPort
  /** Plan cap on schedules turned on at once (compose, from the account's entitlements). */
  schedulerLimits?: SchedulerLimits
  confirmConfigWrite?: (plan: ConnectPlan) => Promise<boolean>
  pathCtx?: PathContext
  clock?: Clock
  log?: Logger
  /** Hold window for calls waiting on approval/lease (default 50 s). */
  holdMs?: number
  cardTtlMs?: number
  cardOrphanMs?: number
  /** Test seam: ports for the MCP server. */
  ports?: number[]
  version?: string
  /** AC-15c: where the current address is published for launchers (default off; compose passes ~/.acira/mcp.json). */
  discoveryFile?: string
  /** How a stdio client (Claude Desktop) launches the Acira bridge program. Absent: those clients cannot be connected. */
  bridge?: BridgeLaunch
  /** Sign-in for web-address connectors (OAuth): where the authorization page opens. Absent => such connectors cannot start a sign-in. */
  oauth?: OAuthHostDeps
  /** R101 MARKET: the connector directory. `baseUrl` is the registry's address (tests only; the product uses the official one). */
  directory?: { baseUrl?: string; fetch?: (url: string | URL, init?: RequestInit) => Promise<Response> }
  /** I3: connector platforms, Google / Microsoft accounts and remote channels (mcp/integrations). Absent => unconfigured defaults (no managed platforms, no app OAuth client). */
  integrations?: {
    config?: IntegrationsConfig
    broker?: BrokerPort
    fetch?: (url: string, init?: RequestInit) => Promise<Response>
    makeTransport?: TransportFactory
    renderApprovalImage?: (a: import('../contracts').ApprovalRequest) => Promise<{ bytes: Uint8Array; mime: string; name: string } | undefined>
    audit?: (e: Record<string, unknown>) => void
    /** The evidence page (audit export) of a finished run: "Send this to ..." with the evidence file. */
    evidence?: (runId: string) => Promise<{ name: string; mime: string; bytes: Uint8Array } | undefined>
  }
}

export interface Platform {
  endpoint: McpEndpoint
  connectors: ConnectorManager
  /** I3: connector platforms, accounts and remote channels. */
  integrations: Integrations
  scheduler: Scheduler
  memory: MemoryService
  skills: SkillService
  teach?: TeachService
  /** Meta tools for R's registry: propose_schedule, propose_memory, previous_result. (Connector tools are registered by the manager.) */
  metaTools(): AciraTool[]
  invoke(name: string, payload: unknown, ctx?: IpcContext): Promise<IpcReply | typeof NOT_HANDLED>
  /** Prompt slot for B (user-approved memory). */
  memoryForPrompt(chatId: string): string
  start(): Promise<void>
  dispose(): Promise<void>
}

export function createPlatform(deps: PlatformDeps): Platform {
  const pathCtx: PathContext = { ...(deps.pathCtx ?? defaultPathContext()), ...(deps.bridge ? { bridge: deps.bridge } : {}) }
  const discovery = deps.discoveryFile ? new DiscoveryFile(deps.discoveryFile, deps.clock ? () => deps.clock!.now() : undefined) : undefined
  // The agent configs the person let Acira keep current (their address only) when the port changes: remembered at Connect.
  type ConfigsRow = { id: string; harnesses: HarnessId[] }
  const configsRepo = () => deps.store.repo<ConfigsRow>('settings')
  const consented = (): HarnessId[] => configsRepo().get('mcp.configs')?.harnesses ?? []
  const configs = {
    add(id: HarnessId): void {
      if (!consented().includes(id)) configsRepo().put({ id: 'mcp.configs', harnesses: [...consented(), id] })
    },
    remove(id: HarnessId): void {
      configsRepo().put({ id: 'mcp.configs', harnesses: consented().filter((h) => h !== id) })
    },
  }
  const endpoint: McpEndpoint = new McpEndpoint({
    store: deps.store,
    runtime: deps.runtime,
    tools: deps.browserTools,
    ...(deps.fileTools ? { fileTools: deps.fileTools } : {}),
    ...(deps.hostedTools ? { hostedTools: deps.hostedTools } : {}),
    ...(deps.uploadsRoot ? { uploadsRoot: deps.uploadsRoot } : {}),
    host: deps.host,
    clock: deps.clock,
    log: deps.log,
    ports: deps.ports,
    holdMs: deps.holdMs,
    ...(deps.cardTtlMs !== undefined ? { cardTtlMs: deps.cardTtlMs } : {}),
    ...(deps.cardOrphanMs !== undefined ? { cardOrphanMs: deps.cardOrphanMs } : {}),
    version: deps.version,
    ...(discovery ? { discovery } : {}),
    onPortChanged: (_previous, current) => {
      const url = `http://127.0.0.1:${current}/mcp`
      for (const h of consented()) {
        void retargetAddress(h, url, (t) => !!endpoint.pairings.peek(t), pathCtx)
          .then((r) => r.changed && deps.log?.('info', 'agent config address updated', { agent: h }))
          .catch(() => undefined)
      }
    },
  })
  // I3: the integrations hub is built right after the connector manager; the manager asks it for per-request headers of platform-made connectors.
  let integrationsRef: Integrations | undefined
  // R101 MARKET: the advanced switch for programs on this computer (off until the person turns it on; the organisation can forbid it) and the directory's small cache.
  const settingsRepo = () => deps.store.repo<{ id: string; value: unknown }>('settings')
  const localServers = {
    get: (): boolean => {
      try {
        return settingsRepo().get('connectors.localServers')?.value === true
      } catch {
        return false
      }
    },
    set: (on: boolean): void => settingsRepo().put({ id: 'connectors.localServers', value: on === true }),
  }
  const connectors = new ConnectorManager({
    localServers: () => ({ enabled: localServers.get(), forbidden: localServersForbidden() }),
    dynamicHeaders: (row) => integrationsRef?.dynamicHeaders(row),
    store: deps.store,
    secrets: deps.secrets,
    registry: deps.registry,
    selfEndpoint: () => endpoint.endpoint,
    ...(deps.connectorRules ? { trustRules: deps.connectorRules } : {}),
    ...(deps.oauth ? { oauth: deps.oauth } : {}),
    // A tool call found a connector signed out: a warning in the chat of that run (or, with no run, a note to the panel). Fixed template,
    // the connector's name only; nothing the server said.
    onAuthNeeded: (n) => {
      try {
        const chatId = n.runId ? deps.runtime.chatIdOf(n.runId) : undefined
        deps.runtime.emit({ type: 'notice', runId: n.runId ?? '', chatId: chatId ?? '', level: 'warn', tpl: 'connector.auth_required', values: { connector: n.name } })
      } catch {
        /* the panel may not be listening */
      }
    },
    clock: deps.clock,
    log: deps.log,
  })
  const integrations = createIntegrations({
    store: deps.store,
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    connectors,
    ...(deps.registry ? { registry: deps.registry } : {}),
    ...(deps.connectorRules ? { trustRules: deps.connectorRules } : {}),
    runtime: deps.runtime,
    activeProfileId: deps.activeProfileId,
    config: deps.integrations?.config ?? loadIntegrationsConfig({}),
    ...(deps.integrations?.broker ? { broker: deps.integrations.broker } : {}),
    ...(deps.oauth?.openUrl ? { openUrl: deps.oauth.openUrl } : {}),
    ...(deps.integrations?.fetch ? { fetch: deps.integrations.fetch } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.integrations?.makeTransport ? { makeTransport: deps.integrations.makeTransport } : {}),
    ...(deps.integrations?.renderApprovalImage ? { renderApprovalImage: deps.integrations.renderApprovalImage } : {}),
    ...(deps.integrations?.audit ? { audit: deps.integrations.audit } : {}),
    ...(deps.integrations?.evidence ? { evidence: deps.integrations.evidence } : {}),
  })
  integrationsRef = integrations
  // notes, skills and scheduled tasks are shown to the AI: what was used as a secret in this profile never goes in them
  const noteGuard = deps.guard
    ? { checkFlow: deps.guard.checkFlow.bind(deps.guard), ...(deps.guard.scrub ? { scrub: (t: string) => (deps.noteScrub ? deps.noteScrub(deps.guard!.scrub!(t)) : deps.guard!.scrub!(t)) } : {}) }
    : undefined
  const memory = new MemoryService({ store: deps.store, runtime: deps.runtime, guard: noteGuard as never, profileIdFor: deps.profileIdFor, clock: deps.clock, ...(deps.structured ? { structured: deps.structured } : {}), ...(deps.modelMaySee ? { modelMaySee: deps.modelMaySee } : {}) })
  // C's scrub (registered secrets) for every text a page or the model can influence and a later run will read as the user's words.
  const scrub = deps.guard?.scrub ? (text: string) => (deps.noteScrub ? deps.noteScrub(deps.guard!.scrub!(text)) : deps.guard!.scrub!(text)) : undefined
  const skills = new SkillService({
    store: deps.store,
    runtime: deps.runtime,
    activeProfileId: deps.activeProfileId,
    clock: deps.clock,
    ...(scrub ? { scrub } : {}),
  })
  const teach = deps.teachHost ? new TeachService({ host: deps.teachHost, skills, clock: deps.clock, log: deps.log }) : undefined
  const scheduler = new Scheduler({
    store: deps.store,
    runtime: deps.runtime,
    clock: deps.clock,
    skills,
    ...(scrub ? { scrub } : {}),
    loginItem: deps.loginItem,
    canOpenPages: () => (deps.host as { hasUsableWindow?(): boolean } | undefined)?.hasUsableWindow?.() !== false,
    ...(deps.schedulerLimits ? { limits: deps.schedulerLimits } : {}),
    log: deps.log,
  })
  const directory = new DirectoryService({
    localEnabled: () => localServers.get(),
    ...(deps.directory?.baseUrl ? { baseUrl: deps.directory.baseUrl } : {}),
    ...(deps.directory?.fetch ? { fetch: deps.directory.fetch } : {}),
    cache: {
      read: () => {
        const v = settingsRepo().get('connectors.directoryCache')?.value
        return v && typeof v === 'object' ? (v as DirectoryCacheDoc) : undefined
      },
      write: (doc) => settingsRepo().put({ id: 'connectors.directoryCache', value: doc }),
    },
    connected: () => connectors.list().map((c) => ({ id: c.id, ...(c.catalogId ? { catalogId: c.catalogId } : {}), ...(c.origin ? { origin: { key: c.origin.key } } : {}) })),
  })
  const invoke = createPlatformInvoke({
    directory,
    localServers,
    endpoint,
    connectors,
    scheduler,
    memory,
    skills,
    teach,
    // K37-1: read when a skill is started, never kept (the runtime's own answer at that moment)
    chatBusy: (chatId) => deps.runtime.chatBusy?.(chatId) === true,
    ...(deps.codingAgentIn ? { codingAgentIn: deps.codingAgentIn } : {}),
    pathCtx,
    ...(deps.bridge ? { bridge: deps.bridge } : {}),
    ...(discovery ? { discovery } : {}),
    configs,
    ...(deps.version ? { version: deps.version } : {}),
    confirmConfigWrite: deps.confirmConfigWrite,
    activeProfileId: deps.activeProfileId,
    ...(deps.noteRefusal ? { noteRefusal: deps.noteRefusal } : {}),
  })

  // I3: `integrations.*` channels are answered by the integrations hub; everything else by the platform handlers above.
  const invokeAll: Platform['invoke'] = async (name, payload, ctx) => {
    if (name.startsWith('integrations.')) {
      const out = await integrations.invoke(name, payload, ctx)
      return out === undefined ? NOT_HANDLED : out
    }
    return invoke(name, payload, ctx)
  }

  return {
    endpoint,
    connectors,
    integrations,
    scheduler,
    memory,
    skills,
    teach,
    metaTools: () => [
      createProposeScheduleTool({ scheduler, runtime: deps.runtime, ...(deps.profileIdFor ? { profileId: deps.profileIdFor } : {}), ...(deps.scheduleUntrusted ? { untrusted: deps.scheduleUntrusted } : {}) }),
      createProposeMemoryTool(memory),
      createPreviousResultTool(scheduler),
    ],
    invoke: invokeAll,
    memoryForPrompt: (chatId) => memory.memoryForPrompt(chatId),
    async start() {
      await endpoint.startIfEnabled().catch((e) => deps.log?.('warn', 'mcp server did not start', { error: e instanceof Error ? e.name : 'unknown' }))
      await scheduler.start()
      // Connectors start on first use: re-list tools of the confirmed ones from the cache so they are registered.
      connectors.syncTools()
      // I3: Google / Microsoft tools of signed-in accounts, and channel windows that are still open.
      await integrations.start()
    },
    async dispose() {
      scheduler.stop()
      teach?.dispose()
      await integrations.dispose()
      await endpoint.dispose()
      await connectors.dispose()
    },
  }
}
