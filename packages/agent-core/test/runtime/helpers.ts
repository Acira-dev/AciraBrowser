// SPDX-License-Identifier: AGPL-3.0-only
// Test harness for stream R: in-memory Store, fake BrowserHost, fake AciraTools, a fake agent factory (for dispatcher /
// Stop / worker tests) and re-exports of the real agent factory (for the real tool-loop test).

import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import type {
  AciraTool,
  ActionFacts,
  BrowserHost,
  CdpTransport,
  NotifyOptions,
  OpenTabOptions,
  ProfileInfo,
  Repo,
  RunEvent,
  Store,
  TabId,
  TabInfo,
  TargetFacts,
  ToolResult,
} from '../../src/contracts'
import type { AciraAgent, CreateAciraAgentOptions } from '../../src/agent'
import { buildSystemPrompt, createAciraAgent } from '../../src/agent'
import type { AgentRuntimeImpl } from '../../src/runtime/run-manager'
import { createAgentRuntime, type AgentFactory, type AgentRuntime, type RuntimeDeps } from '../../src/runtime'

// ---------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------

export class MemStore implements Store {
  readonly tables = new Map<string, Map<string, { id: string }>>()
  readonly eventLog = new Map<string, RunEvent[]>()
  readonly frameBytes = new Map<string, Uint8Array>()

  repo<T extends { id: string }>(table: string): Repo<T> {
    let t = this.tables.get(table)
    if (!t) {
      t = new Map()
      this.tables.set(table, t)
    }
    const map = t as Map<string, T>
    return {
      get: (id) => (map.has(id) ? structuredClone(map.get(id) as T) : undefined),
      list: (filter) =>
        [...map.values()]
          .filter((row) => !filter || Object.entries(filter).every(([k, v]) => (row as Record<string, unknown>)[k] === v))
          .map((row) => structuredClone(row)),
      put: (row) => {
        map.set(row.id, structuredClone(row))
      },
      delete: (id) => {
        map.delete(id)
      },
    }
  }
  appendEvent(e: RunEvent): void {
    const list = this.eventLog.get(e.runId) ?? []
    list.push(structuredClone(e))
    this.eventLog.set(e.runId, list)
  }
  events(runId: string): RunEvent[] {
    return structuredClone(this.eventLog.get(runId) ?? [])
  }
  saveFrame(runId: string, seq: number, jpeg: Uint8Array): string {
    const path = `mem://${runId}/${seq}.jpg`
    this.frameBytes.set(path, jpeg)
    return path
  }
  transaction<T>(fn: () => T): T {
    return fn()
  }
}

// ---------------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------------

export const PROFILE_A = 'prof-a'
export const PROFILE_B = 'prof-b'

export class FakeHost implements BrowserHost {
  profiles: ProfileInfo[] = [
    { profileId: PROFILE_A, name: 'Personal', isDefault: true, restricted: false, email: 'alice@example.com' },
    { profileId: PROFILE_B, name: 'Work', isDefault: false, restricted: false, email: 'bob@work.test' },
  ]
  tabs = new Map<TabId, TabInfo>()
  active: TabId | undefined
  nextTab = 1
  calls: string[] = []
  captureCount = 0
  captureDelayMs = 0
  captureImpl?: (tabId: TabId) => Promise<Uint8Array>
  notifications: NotifyOptions[] = []
  indicators: Array<{ tabId: TabId; mode: string; help?: string }> = []
  groups: Array<{ runId: string; tabIds: TabId[]; title: string; chatId?: string }> = []
  closed: TabId[] = []
  released: TabId[] = []
  prepared: TabId[] = []
  private userInputHandlers = new Set<(tabId: TabId) => void>()
  private closedHandlers = new Set<(tabId: TabId) => void>()
  private navHandlers = new Set<(e: { tabId: TabId; url: string; kind: 'navigate' | 'redirect' | 'popup' | 'download' }) => boolean | Promise<boolean>>()
  private privateHandlers = new Set<(e: { tabId: TabId; url: string; ip?: string; mainFrame?: boolean }) => void>()
  /** SEC-REAL-1 r2: what the browser resolver answers (tests set it; absent = the host has no resolver). */
  resolveHost?: (hostname: string) => Promise<string[]>

  addTab(url: string, opts: { profileId?: string; active?: boolean; title?: string } = {}): TabInfo {
    const tabId = `tab-${this.nextTab++}`
    const info: TabInfo = { tabId, profileId: opts.profileId ?? PROFILE_A, url, title: opts.title ?? 'Page', visible: opts.active ?? false }
    this.tabs.set(tabId, info)
    if (opts.active) this.active = tabId
    return info
  }

  async listProfiles() {
    return this.profiles
  }
  async activeProfileId() {
    return PROFILE_A
  }
  async listTabs() {
    return [...this.tabs.values()]
  }
  async getTab(tabId: TabId) {
    return this.tabs.get(tabId)
  }
  async activeTab() {
    return this.active ? this.tabs.get(this.active) : undefined
  }
  async openTab(opts: OpenTabOptions) {
    this.calls.push(`openTab:${opts.url}`)
    return this.addTab(opts.url, { profileId: opts.profileId })
  }
  async closeTab(tabId: TabId) {
    this.calls.push(`closeTab:${tabId}`)
    this.closed.push(tabId)
    this.tabs.delete(tabId)
  }
  async activateTab(_tabId: TabId) {}
  async acquireCdp(_tabId: TabId, _owner: string): Promise<CdpTransport | null> {
    return null
  }
  async captureTab(tabId: TabId): Promise<Uint8Array> {
    this.captureCount++
    if (this.captureDelayMs) await new Promise((r) => setTimeout(r, this.captureDelayMs))
    if (this.captureImpl) return this.captureImpl(tabId)
    return new Uint8Array([0xff, 0xd8, 0xff, this.captureCount % 256])
  }
  async prepareAgentTab(tabId: TabId, _runId: string) {
    this.prepared.push(tabId)
  }
  async releaseAgentTab(tabId: TabId) {
    this.released.push(tabId)
  }
  async groupTabs(runId: string, tabIds: TabId[], title: string, opts?: { chatId?: string }) {
    this.groups.push({ runId, tabIds: [...tabIds], title, ...(opts?.chatId ? { chatId: opts.chatId } : {}) })
  }
  async setWorkingIndicator(tabId: TabId, state: Parameters<BrowserHost['setWorkingIndicator']>[1]) {
    this.indicators.push({ tabId, mode: state.mode, ...(state.help ? { help: state.help } : {}) })
  }
  async notify(opts: NotifyOptions) {
    this.notifications.push(opts)
  }
  async openFileDialog() {
    return []
  }
  onUserInput(handler: (tabId: TabId) => void) {
    this.userInputHandlers.add(handler)
    return () => this.userInputHandlers.delete(handler)
  }
  onTabClosed(handler: (tabId: TabId) => void) {
    this.closedHandlers.add(handler)
    return () => this.closedHandlers.delete(handler)
  }
  onPageNavigation(handler: (e: { tabId: TabId; url: string; kind: 'navigate' | 'redirect' | 'popup' | 'download' }) => boolean | Promise<boolean>) {
    this.navHandlers.add(handler)
    return () => this.navHandlers.delete(handler)
  }
  private promptHandlers = new Set<(e: { tabId: TabId; kind: 'client_certificate' | 'passkey' | 'passkey_passive' | 'print' | 'payment' | 'http_auth'; url: string }) => void>()
  onPromptDismissed(handler: (e: { tabId: TabId; kind: 'client_certificate' | 'passkey' | 'passkey_passive' | 'print' | 'payment' | 'http_auth'; url: string }) => void) {
    this.promptHandlers.add(handler)
    return () => this.promptHandlers.delete(handler)
  }
  firePromptDismissed(e: { tabId: TabId; kind: 'client_certificate' | 'passkey' | 'passkey_passive' | 'print' | 'payment' | 'http_auth'; url: string }) {
    for (const h of this.promptHandlers) h(e)
  }
  // R101 DEMO-E: the browser's network part restarted (BrowserHost.onNetworkRestart)
  private networkHandlers = new Set<(phase?: 'restarted' | 'proven' | 'unproven') => void>()
  onNetworkRestart(handler: (phase?: 'restarted' | 'proven' | 'unproven') => void) {
    this.networkHandlers.add(handler)
    return () => this.networkHandlers.delete(handler)
  }
  fireNetworkRestart(phase?: 'restarted' | 'proven' | 'unproven') {
    for (const h of this.networkHandlers) h(phase)
  }
  observePrivateNetwork(handler: (e: { tabId: TabId; url: string; ip?: string; mainFrame?: boolean }) => void) {
    this.privateHandlers.add(handler)
    return () => this.privateHandlers.delete(handler)
  }
  vault = {
    list: async () => [],
    fill: async (): Promise<ToolResult<{ filled: true }>> => ({ ok: true, delivery: 'done', data: { filled: true } }),
  }
  imports = {
    sources: async () => [],
    runBrowserImport: async () => ({ imported: 0, skipped: 0 }),
    passwordsCsv: async () => ({ imported: 0, skipped: 0 }),
  }

  // test controls
  fireUserInput(tabId: TabId) {
    for (const h of this.userInputHandlers) h(tabId)
  }
  fireTabClosed(tabId: TabId) {
    for (const h of this.closedHandlers) h(tabId)
  }
  async fireNavigation(e: { tabId: TabId; url: string; kind: 'navigate' | 'redirect' | 'popup' | 'download' }): Promise<boolean> {
    let allowed = true
    for (const h of this.navHandlers) allowed = (await h(e)) && allowed
    return allowed
  }
  firePrivateNetwork(e: { tabId: TabId; url: string; ip?: string; mainFrame?: boolean }) {
    for (const h of this.privateHandlers) h(e)
  }
}

// ---------------------------------------------------------------------------------------------
// Fake tools
// ---------------------------------------------------------------------------------------------

export interface ElementDef {
  role: string
  name: string
  backendNodeId: number
  isCredentialField?: boolean
  isPaymentField?: boolean
  /** A one-time-code field (A's TargetFacts.isOtpField); `inputType` is the HTML type. Added by D for RT-256. */
  isOtpField?: boolean
  inputType?: string
  formAction?: string
  /** R101 LABELFACTS: the method of the form the element submits */
  formMethod?: string
  /** the fingerprint of the form's field set (a real form always has one; a fixture that submits a form gives one) */
  fieldSet?: string
  href?: string
  rect?: { x: number; y: number; width: number; height: number }
  /** S2: frame / document / nearby text / stable attributes (approval-integrity and element-rule tests). */
  frameUrl?: string
  documentId?: string
  nearbyText?: string
  tagName?: string
  attrs?: TargetFacts['attrs']
  /** CARD2: the page declares the control a search field; the form's only visible text control (a GET form of one text field); the form holds a secret / file */
  declaredSearch?: boolean
  formLoneText?: boolean
  formSecret?: boolean
}

export interface RunRecord {
  tool: string
  tabId?: string
  startedAt: number
  endedAt?: number
  args: unknown
  /** `stopFlag.stopped` at the moment run() started. */
  afterStop: boolean
}

export class World {
  elements = new Map<string, ElementDef>()
  pageText = new Map<string, string>()
  /** LEFT1: text the page hides from the person, handed to the runtime scan with the read (never part of the text the model reads) */
  withheldText = new Map<string, string>()
  nextPageText: string | undefined = undefined
  /** R101 finisha: the document address the fake new-tab result reports (a network error page: chrome-error://chromewebdata/) instead of the address asked for */
  nextDocUrl: string | undefined = undefined
  runs: RunRecord[] = []
  /** Delivery the `act` tool reports. */
  actDelivery: 'done' | 'unknown' | 'not_sent' = 'done'
  /** EXEC2: extra result data of the fake act step (for example { effect: 'no_change' }) */
  actData: Record<string, unknown> | undefined
  /** EXEC2: the fake act step fails with this error code instead of doing anything */
  actFailCode: string | undefined
  /** VENDOR2: with actFailCode: the failure came AFTER the input was delivered (delivery 'done') */
  actFailDelivered = false
  /** CREDIT13: the failing tool sets no delivery field at all */
  actFailNoDelivery = false
  /** VENDOR2: called by the fake act step right after it ran (a tab that closes itself after the click) */
  actAfter: (() => void) | undefined
  actDelayMs = 0
  /** HB1: a read that is aborted while it waits ends as cancelled (a real tool listens to its abort signal); off by default so older rows keep their meaning. */
  honourAbort = false
  /** PAGE1: how long a snapshot / read of a page takes when the call names no delay of its own (a big or slow page). */
  readDelayMs = 0
  actThrows = false
  /** Set by tests right after rt.stop() returns. */
  stopFlag = { stopped: false }
  concurrent = 0
  maxConcurrent = 0
  /** Per-tab profile for tabs created by `tabs open`. */
  openProfileId: string | undefined
  constructor(readonly host: FakeHost) {}

  writesAfterStop(): number {
    return this.runs.filter((r) => r.afterStop && r.tool === 'act').length
  }
  ran(tool: string): RunRecord[] {
    return this.runs.filter((r) => r.tool === tool)
  }
}

function targetOf(ref: string, el: ElementDef): TargetFacts {
  return {
    ref,
    role: el.role,
    name: el.name,
    backendNodeId: el.backendNodeId,
    documentId: el.documentId ?? 'doc-1',
    ...(el.frameUrl ? { frameUrl: el.frameUrl } : {}),
    ...(el.nearbyText ? { nearbyText: el.nearbyText } : {}),
    ...(el.tagName ? { tagName: el.tagName } : {}),
    ...(el.attrs ? { attrs: el.attrs } : {}),
    isCredentialField: el.isCredentialField === true,
    isPaymentField: el.isPaymentField === true,
    ...(el.isOtpField ? { isOtpField: true } : {}),
    ...(el.inputType ? { inputType: el.inputType } : {}),
    ...(el.formAction ? { formAction: el.formAction } : {}),
    ...(el.formMethod ? { formMethod: el.formMethod } : {}),
    ...(el.fieldSet ? { fieldSet: el.fieldSet } : {}),
    ...(el.declaredSearch ? { declaredSearch: true } : {}),
    ...(el.formLoneText ? { formLoneText: true } : {}),
    ...(el.formSecret ? { formSecret: true } : {}),
    ...(el.href ? { href: el.href } : {}),
    ...(el.rect ? { rect: el.rect } : {}),
  }
}

export function makeTools(world: World): AciraTool[] {
  const { host } = world
  const base = (tool: string, kind: ActionFacts['kind'], effect: ActionFacts['effect'], tab?: TabInfo): ActionFacts => ({
    tool,
    kind,
    effect,
    ...(tab ? { tabId: tab.tabId, profileId: tab.profileId, url: tab.url, origin: new URL(tab.url).origin } : {}),
  })
  const record = (tool: string, tabId: string | undefined, args: unknown): RunRecord => {
    const rec: RunRecord = { tool, tabId, startedAt: Date.now(), args, afterStop: world.stopFlag.stopped }
    world.runs.push(rec)
    return rec
  }

  const tabsTool: AciraTool = {
    name: 'tabs',
    description: 'tabs',
    inputSchema: z.object({ action: z.enum(['list', 'open', 'close']), url: z.string().optional(), tab: z.string().optional() }).strict(),
    effect: 'write',
    async facts(_ctx, args: { action: string; url?: string }) {
      if (args.action === 'list') return base('tabs', 'tabs', 'read')
      if (args.action === 'close') return base('tabs', 'tab_close', 'write') // VENDOR2: a tab close (the dispatcher refuses it while the tab has verification debt)
      return { ...base('tabs', 'tab_open', 'write'), profileId: world.openProfileId ?? PROFILE_A, destinationUrl: args.url }
    },
    async run(ctx, args: { action: string; url?: string; tab?: string }) {
      record('tabs', undefined, args)
      if (args.action === 'close') {
        await ctx.host.closeTab(args.tab ?? ctx.defaultTabId?.() ?? '')
        return { ok: true, delivery: 'done', data: { text: 'Closed' } }
      }
      if (args.action === 'list') {
        const tabs = (await ctx.host.listTabs()).filter((t) => ctx.canUseTab(t.tabId))
        return { ok: true, delivery: 'done', data: { text: tabs.map((t) => `${t.tabId} ${t.url}`).join('\n') || 'none' } }
      }
      const opened = await ctx.host.openTab({ url: args.url ?? 'about:blank', profileId: world.openProfileId ?? PROFILE_A, background: true })
      ctx.claimTab(opened.tabId, 'owned')
      // ENGINE8f: a test may have the new tab's own result carry the page it shows (like the real tool: the destination's snapshot, its tab and its address)
      if (world.nextPageText !== undefined) {
        const shown = world.nextPageText
        world.nextPageText = undefined
        world.pageText.set(opened.tabId, shown)
        return { ok: true, delivery: 'done', data: { text: `Opened tab ${opened.tabId}: ${args.url}
${shown}`, tab: opened.tabId, url: world.nextDocUrl ?? args.url } }
      }
      return { ok: true, delivery: 'done', data: { text: `Opened ${opened.tabId}`, tab: opened.tabId } }
    },
  }

  const snapshot: AciraTool = {
    name: 'snapshot',
    description: 'snapshot',
    inputSchema: z.object({ tab: z.string().optional(), delayMs: z.number().optional() }).strict(),
    effect: 'read',
    async facts(ctx, args: { tab?: string }) {
      const id = args.tab ?? [...(await ctx.host.listTabs())].find((t) => ctx.canUseTab(t.tabId))?.tabId
      const tab = id ? await ctx.host.getTab(id) : undefined
      if (!tab) throw Object.assign(new Error('No tab'), { code: 'invalid_args' })
      return base('snapshot', 'snapshot', 'read', tab)
    },
    async run(ctx, args: { tab?: string; delayMs?: number }, facts) {
      const rec = record('snapshot', facts.tabId, args)
      world.concurrent++
      world.maxConcurrent = Math.max(world.maxConcurrent, world.concurrent)
      try {
        if (args.delayMs ?? world.readDelayMs) await new Promise<void>((resolve) => { const t = setTimeout(resolve, args.delayMs ?? world.readDelayMs); ctx.signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true }) })
      } finally {
        world.concurrent--
        rec.endedAt = Date.now()
      }
      if (world.honourAbort && ctx.signal.aborted) return { ok: false, delivery: 'not_sent', code: 'cancelled', message: 'aborted', retryable: false }
      const text = world.pageText.get(facts.tabId ?? '') ?? `page ${facts.url}`
      const withheld = world.withheldText.get(facts.tabId ?? '')
      return { ok: true, delivery: 'done', data: { text, ...(withheld ? { withheldText: withheld } : {}) } }
    },
  }

  const act: AciraTool = {
    name: 'act',
    description: 'act',
    inputSchema: z
      .object({ tab: z.string().optional(), kind: z.enum(['click', 'type', 'fill', 'press']), ref: z.string(), text: z.string().optional(), key: z.string().optional(), clear: z.boolean().optional(), reason: z.string().optional() }) // FIX31: press (a key) and clear (type sets the value) as the real act tool has them
      .strict(),
    effect: 'write',
    async facts(ctx, args: { tab?: string; kind: 'click' | 'type' | 'fill' | 'press'; ref: string; text?: string; key?: string }) {
      const id = args.tab ?? [...(await ctx.host.listTabs())].find((t) => ctx.canUseTab(t.tabId))?.tabId
      const tab = id ? await ctx.host.getTab(id) : undefined
      if (!tab) throw Object.assign(new Error('No tab'), { code: 'invalid_args' })
      const el = world.elements.get(args.ref)
      if (!el) throw Object.assign(new Error('Element not found'), { code: 'element_not_found' })
      return { ...base('act', args.kind, 'write', tab), target: targetOf(args.ref, el), ...(args.text !== undefined ? { text: args.text } : {}), ...(args.key !== undefined ? { keys: args.key } : {}) }
    },
    async run(ctx, args: { kind: string; ref: string; text?: string }, facts) {
      const rec = record('act', facts.tabId, args)
      world.concurrent++
      world.maxConcurrent = Math.max(world.maxConcurrent, world.concurrent)
      try {
        // the tool's own gate: refuse to write when the call was aborted (what A's makeGate does)
        if (ctx.signal.aborted) return { ok: false, delivery: 'not_sent', code: 'cancelled', message: 'aborted', retryable: false }
        if (world.actDelayMs) await new Promise<void>((r) => { const t = setTimeout(r, world.actDelayMs); ctx.signal.addEventListener('abort', () => { if (world.honourAbort) { clearTimeout(t); r() } }, { once: true }) })
        if (world.honourAbort && ctx.signal.aborted) return { ok: false, delivery: 'not_sent', code: 'cancelled', message: 'aborted', retryable: false } // HB1: a real tool listens to its abort signal
        if (world.actThrows) throw new Error('connection lost')
        if (world.actDelivery === 'unknown') return { ok: false, delivery: 'unknown', code: 'timeout', message: 'timed out', retryable: true }
        if (world.actFailCode && world.actFailNoDelivery) return { ok: false, code: world.actFailCode as never, message: 'the step failed', retryable: false } as never
        if (world.actFailCode && world.actFailDelivered) return { ok: false, delivery: 'done', code: world.actFailCode as never, message: 'the step failed after it was sent', retryable: false }
        if (world.actFailCode) return { ok: false, delivery: 'not_sent', code: world.actFailCode as never, message: 'the step failed', retryable: false }
        world.actAfter?.()
        return { ok: true, delivery: world.actDelivery, data: { text: `did ${args.kind} ${args.ref}`, ...(world.actData ?? {}) } }
      } finally {
        world.concurrent--
        rec.endedAt = Date.now()
      }
    },
  }

  return [tabsTool, snapshot, act]
}

// ---------------------------------------------------------------------------------------------
// Agent factories
// ---------------------------------------------------------------------------------------------

export type AgentBehavior = (opts: CreateAciraAgentOptions, input: { prompt?: string; messages?: unknown }) => Promise<string | void> | string | void

/**
 * A fake B: `streamUI` runs `behavior` (which may call opts.dispatch) and closes the stream when it returns or the run
 * is aborted. `generate` (workers) does the same and returns the behavior's text.
 */
export function fakeAgentFactory(behavior: AgentBehavior): AgentFactory & { created: CreateAciraAgentOptions[] } {
  const created: CreateAciraAgentOptions[] = []
  return {
    created,
    buildSystemPrompt: () => 'system',
    createAciraAgent(opts: CreateAciraAgentOptions): AciraAgent {
      created.push(opts)
      const controller = new AbortController()
      opts.signal?.addEventListener('abort', () => controller.abort(), { once: true })
      let stopReason: 'completed' | 'aborted' | 'error' | undefined
      const budgetSnap = () => ({ steps: 0, maxSteps: 60, tokensIn: 0, tokensOut: 0, maxTokens: 1, elapsedMs: 0, maxWallMs: 1 })
      return {
        runId: opts.runId,
        workerId: opts.workerId,
        toolNames: opts.tools.map((t) => t.name),
        signal: controller.signal,
        async streamUI(input: any) {
          const stream = new ReadableStream({
            async start(c) {
              c.enqueue({ type: 'start' })
              c.enqueue({ type: 'text-start', id: 't1' })
              let said = 'ok' // LAND28: what the agent said is what is stored (EXEC3's answer verifier reads the stored final answer)
              try {
                const text = (await behavior(opts, { messages: input.uiMessages })) ?? 'ok'
                c.enqueue({ type: 'text-delta', id: 't1', delta: String(text) })
                said = String(text)
                stopReason = controller.signal.aborted ? 'aborted' : 'completed'
              } catch (e) {
                stopReason = 'error'
                c.enqueue({ type: 'error', errorText: e instanceof Error ? e.message : String(e) })
              }
              c.enqueue({ type: 'text-end', id: 't1' })
              c.enqueue({ type: 'finish' })
              const responseMessage = { id: `resp_${Math.random().toString(16).slice(2)}`, role: 'assistant', parts: [{ type: 'text', text: said }] } as never
              await input.onFinish?.({ messages: [...input.uiMessages, responseMessage], responseMessage, isAborted: controller.signal.aborted })
              c.close()
            },
          })
          return stream as never
        },
        async generate(input: any) {
          try {
            const text = (await behavior(opts, { prompt: input.prompt, messages: input.messages })) ?? 'worker done'
            stopReason = controller.signal.aborted ? 'aborted' : 'completed'
            return { text: String(text), stopReason: stopReason, budget: budgetSnap(), responseMessages: [] }
          } catch (e) {
            stopReason = 'error'
            return { text: '', stopReason: 'error', budget: budgetSnap(), responseMessages: [], error: e instanceof Error ? e.message : String(e) }
          }
        },
        abort() {
          controller.abort()
        },
        getBudget: budgetSnap,
        getStopReason: () => stopReason,
      } as unknown as AciraAgent
    },
  }
}

/** The real B factory (for the end-to-end tool-loop test). */
export const realAgentFactory: AgentFactory = { createAciraAgent, buildSystemPrompt }

// scripted AI SDK mock model (same shape as B's test helper)
export interface ScriptedStep {
  text?: string
  toolCalls?: Array<{ name: string; args: unknown; id?: string }>
  usage?: { input: number; output: number }
  /** Never finishes; only an abort ends it. */
  hang?: boolean
  /** Resolve this promise before answering. */
  waitFor?: Promise<void>
  /** review O3: the provider's finish reason for this step (default tool-calls / stop): 'content-filter' (the model declined) or 'length' (cut off). */
  finishReason?: 'content-filter' | 'length' | 'stop' | 'tool-calls'
}

const usage = (u: { input: number; output: number } = { input: 10, output: 5 }) => ({
  inputTokens: { total: u.input, noCache: u.input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: u.output, text: u.output, reasoning: undefined },
})

/** The chunks a streamed turn of `step` is made of (the lead: `streamUI` goes through doStream). */
function streamChunks(step: ScriptedStep, n: string | number, u: ReturnType<typeof usage>) {
  const chunks: any[] = [{ type: 'stream-start', warnings: [] }]
  if (step.text !== undefined) chunks.push({ type: 'text-start', id: `t${n}` }, { type: 'text-delta', id: `t${n}`, delta: step.text }, { type: 'text-end', id: `t${n}` })
  for (const [i, c] of (step.toolCalls ?? []).entries()) chunks.push({ type: 'tool-call', toolCallId: c.id ?? `call_${n}_${i}`, toolName: c.name, input: JSON.stringify(c.args) })
  return { chunks, finish: { type: 'finish', finishReason: { unified: step.finishReason ?? (step.toolCalls?.length ? 'tool-calls' : 'stop'), raw: undefined }, usage: u } }
}

/** The one result a non-streamed turn of `step` is (a parallel helper: `agent.generate()` goes through doGenerate). */
function generateResult(step: ScriptedStep, n: string | number, u: ReturnType<typeof usage>) {
  const content: any[] = []
  if (step.text) content.push({ type: 'text', text: step.text })
  for (const [i, c] of (step.toolCalls ?? []).entries()) content.push({ type: 'tool-call', toolCallId: c.id ?? `call_${n}_${i}`, toolName: c.name, input: JSON.stringify(c.args) })
  return { content, finishReason: { unified: step.finishReason ?? (step.toolCalls?.length ? 'tool-calls' : 'stop'), raw: undefined }, usage: u, warnings: [] } as any
}

/** `hang`: never answers; only an abort ends it (the same for a streamed and a non-streamed turn). */
function hangUntilAbort(options: any): Promise<never> {
  const signal: AbortSignal | undefined = options.abortSignal
  return new Promise<never>((_, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'))
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })
}

/**
 * The shared scripted model. The lead's turns are streamed (doStream) and walk `steps`. PARALLEL HELPERS call the model through `agent.generate()`, which is
 * doGenerate, a different method: before R101 WORKERS-PROOF this model implemented only doStream, so in any rig built on it every helper ended at once with
 * "Not implemented" (worker.state error, zero model calls) before it claimed a tab, and a test that only counted `running` events passed while proving nothing.
 * doGenerate now serves `opts.helpers` (one shared cursor over them); with no helper script it FAILS LOUDLY instead of pretending: a test with helpers must say
 * what they do. For helpers that need their own scripts (different sites, a hold, a late answer) use `routedModel`.
 */
export function scriptedModel(steps: ScriptedStep[], opts: { helpers?: ScriptedStep[] } = {}) {
  const calls: Array<Record<string, any>> = []
  const helperCalls: Array<Record<string, any>> = []
  let n = 0
  let h = 0
  const model = new MockLanguageModelV4({
    doStream: async (options: any) => {
      calls.push(options)
      const step = steps[Math.min(n, steps.length - 1)]
      n++
      if (step.waitFor) await step.waitFor
      const { chunks, finish } = streamChunks(step, n, usage(step.usage))
      if (step.hang) {
        const signal: AbortSignal | undefined = options.abortSignal
        const stream = new ReadableStream<any>({
          start(controller) {
            for (const c of chunks) controller.enqueue(c)
            signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
          },
        })
        return { stream } as any
      }
      chunks.push(finish)
      return { stream: simulateReadableStream({ chunks, chunkDelayInMs: 0, initialDelayInMs: 0 }) } as any
    },
    doGenerate: async (options: any) => {
      if (!opts.helpers) throw new Error('scriptedModel: a generate() turn (a parallel helper) arrived but this model has no helper script. Pass scriptedModel(steps, { helpers }) or use routedModel(): a helper test that never runs its helper proves nothing.')
      helperCalls.push(options)
      const step = opts.helpers[Math.min(h, opts.helpers.length - 1)]
      h++
      if (step.waitFor) await step.waitFor
      if (step.hang) await hangUntilAbort(options)
      return generateResult(step, `h${h}`, usage(step.usage))
    },
  })
  return { model, calls, helperCalls }
}

/**
 * A model that answers by ROLE, so the lead and each parallel helper walk their own script (one shared cursor would hand a helper the lead's step). `match`
 * is a string the role's prompt contains (a helper cannot see the conversation: its brief, the goal the lead gave it, carries the marker); roles are tried in
 * declaration order, so declare the LEAD FIRST (its history later contains the helpers' goals), and a role with no `match` is the fallback. doGenerate and doStream
 * walk the same per-role cursor, so a helper really runs (model calls > 0, tools dispatched, a tab claimed). `waitFor` lands late whatever happened meanwhile
 * (it ignores the abort signal, like a provider answer in flight); `hang` ends only on abort.
 */
export function routedModel<R extends string>(roles: Record<R, { match?: string; steps: ScriptedStep[] }>) {
  const names = Object.keys(roles) as R[]
  const cursor = Object.fromEntries(names.map((r) => [r, 0])) as Record<R, number>
  const calls = Object.fromEntries(names.map((r) => [r, [] as Array<Record<string, any>>])) as Record<R, Array<Record<string, any>>>
  const route = (options: any): R => {
    const text = JSON.stringify(options.prompt)
    const hit = names.find((r) => roles[r].match !== undefined && text.includes(roles[r].match as string)) ?? names.find((r) => roles[r].match === undefined)
    if (!hit) throw new Error('routedModel: no role matches this prompt and no role is the fallback')
    return hit
  }
  const next = async (options: any) => {
    const role = route(options)
    calls[role].push(options)
    const steps = roles[role].steps
    const step = steps[Math.min(cursor[role], steps.length - 1)]
    cursor[role]++
    if (step.waitFor) await step.waitFor
    if (step.hang) await hangUntilAbort(options)
    return { step, n: `${role}${cursor[role]}` }
  }
  const model = new MockLanguageModelV4({
    doGenerate: async (options: any) => {
      const { step, n } = await next(options)
      return generateResult(step, n, usage(step.usage))
    },
    doStream: async (options: any) => {
      const { step, n } = await next(options)
      const { chunks, finish } = streamChunks(step, n, usage(step.usage))
      chunks.push(finish)
      return { stream: simulateReadableStream({ chunks, chunkDelayInMs: 0, initialDelayInMs: 0 }) } as any
    },
  })
  return { model, calls, cursor }
}

// ---------------------------------------------------------------------------------------------
// Runtime harness
// ---------------------------------------------------------------------------------------------

export interface Harness {
  rt: AgentRuntimeImpl
  host: FakeHost
  store: MemStore
  world: World
  events: RunEvent[]
  chunks: Array<{ chatId: string; runId: string; seq: number; chunk: any }>
  eventsOf(type: RunEvent['type'], runId?: string): RunEvent[]
  steps(runId?: string): Array<Extract<RunEvent, { type: 'step' }>['step']>
  waitFor(cond: () => boolean, ms?: number): Promise<void>
  runObj(runId: string): import('../../src/runtime').Run
}

export function makeHarness(opts: {
  agent?: AgentFactory
  tools?: AciraTool[]
  extraTools?: AciraTool[]
  overrides?: Partial<RuntimeDeps>
  host?: FakeHost
  store?: MemStore
  model?: ReturnType<typeof scriptedModel>['model']
} = {}): Harness {
  const host = opts.host ?? new FakeHost()
  const store = opts.store ?? new MemStore()
  const world = new World(host)
  const events: RunEvent[] = []
  const chunks: Harness['chunks'] = []
  const tools = opts.tools ?? [...makeTools(world), ...(opts.extraTools ?? [])]
  const model = opts.model ?? scriptedModel([{ text: 'ok' }]).model
  const rt = createAgentRuntime({
    host,
    store,
    secrets: { available: () => true, encrypt: (s) => s, decrypt: (s) => s },
    providers: () => ({ id: 'p1', kind: 'anthropic', model: 'mock' }),
    tools,
    agent: opts.agent ?? realAgentFactory,
    emit: (e) => events.push(e),
    emitChunk: (c) => chunks.push(c as never),
    models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind: 'anthropic', model: 'mock' } }),
    // R101 W-GAPS-B: the harness model is a double that sends nothing anywhere; tests that are about where page content goes say 'not here' themselves (content-gate.test.ts)
    contentPolicy: { isLocal: () => true },
    ...opts.overrides,
  }) as AgentRuntimeImpl

  const waitFor = async (cond: () => boolean, ms = 2000) => {
    const start = Date.now()
    while (!cond()) {
      if (Date.now() - start > ms) throw new Error('waitFor timed out')
      await new Promise((r) => setTimeout(r, 2))
    }
  }
  return {
    rt,
    host,
    store,
    world,
    events,
    chunks,
    eventsOf: (type, runId) => events.filter((e) => e.type === type && (!runId || e.runId === runId)),
    steps: (runId) => events.filter((e): e is Extract<RunEvent, { type: 'step' }> => e.type === 'step' && (!runId || e.runId === runId)).map((e) => e.step),
    waitFor,
    runObj: (runId) => {
      const r = (rt as unknown as { runs: Map<string, import('../../src/runtime').Run> }).runs.get(runId)
      if (!r) throw new Error(`no run ${runId}`)
      return r
    },
  }
}

export type { AgentRuntime }

/** Starts an external (MCP-principal) run: no agent loop, so tests can drive the dispatcher directly. */
export async function startExternal(h: Harness, over: Partial<Parameters<AgentRuntime['startExternalRun']>[0]> = {}) {
  return h.rt.startExternalRun({
    principal: { kind: 'mcp', pairingId: 'pair1', client: 'test-client' },
    title: 'External test',
    origins: ['https://shop.test'],
    allowActions: true,
    ...over,
  })
}

/** An agent-principal run whose loop just waits until Stop (the dispatcher can then be driven directly). */
export async function startIdleAgentRun(h: Harness, over: { chatId?: string; text?: string; posture?: 'ask_first' | 'skip_confirmations' | 'read_only' } = {}) {
  const started = await h.rt.send({ chatId: over.chatId ?? 'chat-1', text: over.text ?? 'Use shop.test please', ...(over.posture ? { posture: over.posture } : {}) })
  return { ...started, run: h.runObj(started.runId) }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const tick = () => new Promise<void>((r) => setImmediate(r))
