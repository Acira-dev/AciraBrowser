// SPDX-License-Identifier: AGPL-3.0-only
// Scripted backend for `npm run dev` in a normal browser and for component tests. Implements the window.aciraAgent
// bridge: a run with steps, a permission card, an approval, a blocked step, a quarantine line and a cross-profile
// badge. Prompts steer the scenario: "order/buy" -> card + approval, "work/account" -> profile B, "unknown" -> quarantine.
import type { UIMessage, UIMessageChunk } from 'ai'
import type { ApprovalRequest, PermissionCard, ProfileRef, Receipt, Rule, RunEvent, RunState, StepEvent } from '@contracts'
import { setFrameResolver } from './frames'
import type {
  AciraAgentBridge, ChatSnapshot, ChatSummary, ChunkEnvelope, LocalProviderFound, ProviderInfo, ProviderSaveRequest,
  ProviderTestRequest, ProviderTestResult, SendRequest, SendResult, TabsListItem,
} from './types'

const HOME: ProfileRef = { profileId: 'p-home', label: 'A', name: 'Personal', color: '#3B6EEA', home: true }
const WORK: ProfileRef = { profileId: 'p-work', label: 'B', name: 'Work', color: '#B7791F', emailMasked: 'a***@acme.com', home: false }

export interface MockOptions {
  /** Time scale: 1 = real delays, 0 = no delays (tests). */
  speed?: number
  providers?: ProviderInfo[]
  /** Local servers' memory (tokens) as `providers.test` reports it (with R's tooSmall / warning); leave out for "not reported". `prepareFails`: providers.prepare answers an error. */
  localContext?: { ollama?: number; lmstudio?: number; max?: number; prepareFails?: string }
}

type Handler = (payload: any) => unknown | Promise<unknown>

export interface MockBridge extends AciraAgentBridge {
  /** Test hooks. */
  emitEvent(e: RunEvent): void
  emitChunk(e: ChunkEnvelope): void
  /** A shell push (visibility, context ...), as panel.cjs sends it. */
  emitShell(m: { type: string; [k: string]: unknown }): void
  calls: Array<{ channel: string; payload: unknown }>
}

function frameSvg(label: string, box?: { x: number; y: number; width: number; height: number }): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#f6f6f7"/><rect x="0" y="0" width="1280" height="64" fill="#fff"/><text x="32" y="40" font-family="Segoe UI,sans-serif" font-size="22" fill="#25262b">${label}</text><rect x="160" y="140" width="960" height="420" rx="12" fill="#fff" stroke="#eaebee"/><text x="200" y="200" font-family="Segoe UI,sans-serif" font-size="20" fill="#686b73">1 x Whole bean coffee 12 oz · $18.40</text>${box ? `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="6" fill="#3b6eea"/><text x="${box.x + 24}" y="${box.y + 36}" font-family="Segoe UI,sans-serif" font-size="20" fill="#fff">Place order</text>` : ''}</svg>`
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

export function createMockBridge(opts: MockOptions = {}): MockBridge {
  const speed = opts.speed ?? 1
  const listeners = new Map<string, Set<(p: any) => void>>()
  const calls: MockBridge['calls'] = []
  const providers: ProviderInfo[] = [...(opts.providers ?? [])]
  const settings: Record<string, unknown> = {}
  type MockChat = { summary: ChatSummary; messages: UIMessage[]; events: RunEvent[]; buffered: ChunkEnvelope[]; activeRunId?: string }
  const chats = new Map<string, MockChat>()
  const runs = new Map<string, { chatId: string; seq: number; cancelled: boolean; stopReason?: string; ending?: boolean; chunkSeq: number; waiters: Map<string, (v: any) => void> }>()
  let counter = 0
  const id = (p: string) => `${p}-${++counter}`
  const sleep = (ms: number) => (speed === 0 ? Promise.resolve() : new Promise<void>(r => setTimeout(r, ms / speed)))

  setFrameResolver((_run, seq) => frameSvgFor(seq))
  const frameSvgFor = (seq: number) => frameSvg('bluebottle.com - checkout', seq === 2 ? { x: 780, y: 480, width: 260, height: 56 } : undefined)

  const emit = (channel: string, payload: unknown) => { for (const fn of [...(listeners.get(channel) ?? [])]) fn(payload) }

  function ev(runId: string, type: RunEvent['type'], rest: Record<string, unknown>): RunEvent {
    const r = runs.get(runId)!
    const chat = chats.get(r.chatId)!
    const e = { type, runId, chatId: r.chatId, seq: ++r.seq, at: Date.now(), ...rest } as unknown as RunEvent
    chat.events.push(e)
    emit('acira-agent:event', e)
    return e
  }
  const chunk = (runId: string, c: UIMessageChunk) => {
    const r = runs.get(runId)!
    const env: ChunkEnvelope = { chatId: r.chatId, runId, seq: ++r.chunkSeq, chunk: c }
    chats.get(r.chatId)!.buffered.push(env)
    emit('acira-agent:chunk', env)
  }
  const state = (runId: string, s: RunState, reason?: string) => { ev(runId, 'run.state', { state: s, reason }); const c = chats.get(runs.get(runId)!.chatId)!; c.summary.state = s }
  const step = (runId: string, s: Partial<StepEvent> & Pick<StepEvent, 'tool' | 'kind' | 'summary'>) =>
    ev(runId, 'step', { step: { workerId: 'w0', profile: HOME, delivery: 'done', ...s } satisfies StepEvent })
  const waitFor = <T,>(runId: string, key: string) => new Promise<T>(res => { runs.get(runId)!.waiters.set(key, res as (v: any) => void) })
  const alive = (runId: string) => !runs.get(runId)!.cancelled

  async function streamText(runId: string, text: string) {
    const mid = id('m')
    chunk(runId, { type: 'start', messageId: mid } as UIMessageChunk)
    chunk(runId, { type: 'text-start', id: 't1' } as UIMessageChunk)
    for (const part of text.match(/.{1,18}/gs) ?? []) {
      if (!alive(runId)) return
      chunk(runId, { type: 'text-delta', id: 't1', delta: part } as UIMessageChunk)
      await sleep(30)
    }
    chunk(runId, { type: 'text-end', id: 't1' } as UIMessageChunk)
    chunk(runId, { type: 'finish' } as UIMessageChunk)
    chats.get(runs.get(runId)!.chatId)!.messages.push({ id: mid, role: 'assistant', parts: [{ type: 'text', text }] } as UIMessage)
  }

  const rule = (actionClass: Rule['actionClass'], decision: Rule['decision'], extra: Partial<Rule> = {}): Rule => ({
    id: id('rule'), revision: 1, layer: 'task', scope: 'general', actionClass, decision, locked: false, source: 'acira_default', createdAt: Date.now(), ...extra,
  })

  async function runScenario(runId: string, text: string) {
    const lower = text.toLowerCase()
    const buy = /order|buy|pay|checkout|coffee/.test(lower)
    const cross = /work|account|profile/.test(lower)
    const quarantine = /unknown|quarantine/.test(lower)
    state(runId, 'planning')
    await sleep(300)
    if (!alive(runId)) return // a stopped run says nothing more (a late "running" after "stopped" made the panel follow it and show it running for good)
    if (buy) {
      const card: PermissionCard = {
        cardId: id('card'), runId, revision: 1, sites: ['bluebottle.com', 'checkout.stripe.com'], profiles: [HOME], hiddenDefaults: 3, state: 'draft',
        rows: [
          { rule: rule('read', 'allow', { source: 'from_message', scope: 'website', origin: 'https://bluebottle.com' }), provenance: 'from_message', suggested: false },
          { rule: rule('input_text', 'allow'), provenance: 'your_default', suggested: false },
          { rule: rule('submit_form', 'ask'), provenance: 'acira_default', suggested: false },
          { rule: rule('purchase', 'ask', { locked: true }), provenance: 'acira_default', suggested: false, lockedReason: "Pay, delete, change settings: asked every time. Can’t be set to Always." },
          { rule: rule('credential_entry', 'block', { locked: true, layer: 'floor' }), provenance: 'acira_default', suggested: false, lockedReason: 'Always on. Never shown to the AI.' },
        ],
      }
      state(runId, 'awaiting_rules')
      ev(runId, 'card', { card })
      const applied = await waitFor<{ cardId: string }>(runId, `card:${card.cardId}`)
      if (!alive(runId)) return
      void applied
      ev(runId, 'card', { card: { ...card, revision: card.revision, state: 'applied' } })
    }
    state(runId, 'running')
    ev(runId, 'tab.claimed', { tabId: 't-agent-1', profile: cross ? WORK : HOME, workerId: 'w0', mode: 'owned' })
    ev(runId, 'progress', { items: [{ text: 'Open the store', status: 'in_progress' }, { text: buy ? 'Add the coffee and check out' : 'Compare prices', status: 'pending' }, { text: 'Summarize', status: 'pending' }] })
    await sleep(500)
    if (!alive(runId)) return
    step(runId, { tool: 'navigate', kind: 'navigate', actionClass: 'navigate', verdict: 'allow', decidedBy: 'rule', summary: 'Browsed bluebottle.com', tabId: 't-agent-1' })
    await sleep(500)
    if (cross) {
      const requestId = id('grant')
      state(runId, 'awaiting_approval')
      ev(runId, 'grant.requested', { request: { requestId, runId, target: WORK, sites: ['https://acme.com'], ops: ['read', 'interact'], flows: [], inUserRequest: true, source: 'agent' } })
      const answer = await waitFor<{ allow: boolean }>(runId, `grant:${requestId}`)
      if (!alive(runId)) return
      if (answer.allow) {
        ev(runId, 'grant.changed', { change: 'created', grant: { id: id('gr'), revision: 1, createdAt: Date.now(), expiresAt: Date.now() + 3_600_000, scope: 'task', runId, home: HOME, target: WORK, sites: ['https://acme.com'], ops: ['read', 'interact'], flows: [], maxTabs: 2, createdVia: 'consent_card', digest: 'mock' } })
      }
      state(runId, 'running')
      step(runId, { tool: 'read', kind: 'read', profile: WORK, actionClass: 'read', verdict: 'allow', decidedBy: 'rule', summary: 'Read the page as Work (B)', tabId: 't-agent-2' })
      await sleep(400)
      if (!alive(runId)) return
    }
    step(runId, { tool: 'snapshot', kind: 'snapshot', actionClass: 'read', verdict: 'allow', decidedBy: 'rule', summary: 'Read the page', tabId: 't-agent-1' })
    ev(runId, 'progress', { items: [{ text: 'Open the store', status: 'done' }, { text: buy ? 'Add the coffee and check out' : 'Compare prices', status: 'in_progress' }, { text: 'Summarize', status: 'pending' }] })
    await sleep(500)
    if (!alive(runId)) return
    if (quarantine) {
      ev(runId, 'quarantine.opened', { caseId: 'case-1', workerId: 'w0', profile: HOME, triggers: ['unknown_action'], stage: 'evidence' })
      await sleep(900)
      if (!alive(runId)) return
      ev(runId, 'quarantine.decided', { summary: { caseId: 'case-1', workerId: 'w0', profile: HOME, triggers: ['unknown_action'], decision: { outcome: 'allow', ruleIds: ['A3'], tpl: 'quarantine.cleared', caseId: 'case-1' }, decidedBy: 'engine', latencyMs: 1800 } })
    }
    step(runId, { tool: 'act', kind: 'type', actionClass: 'payment_entry', verdict: 'block', decidedBy: 'rule', ruleIds: ['floor.payment_entry'], delivery: 'not_sent', summary: 'Typing a card number', tabId: 't-agent-1' })
    await sleep(300)
    if (!alive(runId)) return
    if (buy) {
      const approval: ApprovalRequest = {
        id: id('appr'), runId, workerId: 'w0', principal: { kind: 'agent', chatId: runs.get(runId)!.chatId }, profile: HOME, actionClass: 'purchase',
        tpl: 'approval.purchase', values: { tool: 'act', kind: 'click', role: 'button', name: 'Place order', destination: 'https://bluebottle.com/checkout/confirm', page: 'https://bluebottle.com', account: 'A' }, origin: 'https://bluebottle.com',
        frameSeq: 2, box: { x: 780, y: 480, width: 260, height: 56 }, ruleIds: ['floor.purchase'], whyTpl: 'why.default.purchase', digest: 'sha256:mock',
        choices: ['allow_once', 'deny', 'allow_task', 'deny_note', 'ask_element', 'never_element'], notInRequest: false, agentSays: 'Ready to place the order for your usual coffee.',
      }
      state(runId, 'awaiting_approval')
      ev(runId, 'approval.requested', { approval })
      const answer = await waitFor<{ choice: string }>(runId, `approval:${approval.id}`)
      if (!alive(runId)) return
      ev(runId, 'approval.resolved', { id: approval.id, choice: answer.choice, via: 'panel' })
      state(runId, 'running')
      if (answer.choice === 'deny' || answer.choice === 'deny_note') {
        step(runId, { tool: 'act', kind: 'click', actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', delivery: 'not_sent', summary: 'Place order (you said no)' })
      } else {
        step(runId, { tool: 'act', kind: 'click', actionClass: 'purchase', verdict: 'ask', decidedBy: 'user', summary: 'Clicked "Place order"', frameSeq: 3 })
      }
    }
    await sleep(300)
    if (!alive(runId)) return
    ev(runId, 'progress', { items: [{ text: 'Open the store', status: 'done' }, { text: buy ? 'Add the coffee and check out' : 'Compare prices', status: 'done' }, { text: 'Summarize', status: 'done' }] })
    const reply = buy ? 'Your order for the usual coffee is placed: $18.40, shipping to Home. I stopped before typing any card number.' : 'Cheapest is **Store B** at $212 (free shipping).\n\n- A: $229\n- B: $212\n- C: $219\n\n[Store B](https://store-b.example/cart)'
    await streamText(runId, reply)
    if (!alive(runId)) return
    const receipt: Receipt = { durationMs: 72_000, steps: 14, approvals: buy ? 1 : 0, blocked: 1, autoCleared: quarantine ? 1 : 0, asked: buy ? 1 : 0, profilesUsed: cross ? [HOME, WORK] : [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 0 }
    ev(runId, 'receipt', { receipt })
    state(runId, 'done')
    const c = chats.get(runs.get(runId)!.chatId)!
    c.activeRunId = undefined
    c.buffered = []
  }

  const handlers: Record<string, Handler> = {
    send: (req: SendRequest): SendResult => {
      const chat = chats.get(req.chatId) ?? (() => {
        const summary: ChatSummary = { id: req.chatId, title: req.text.slice(0, 48) || 'New chat', updatedAt: Date.now(), state: 'idle' }
        const c: MockChat = { summary, messages: [], events: [], buffered: [] }
        chats.set(req.chatId, c)
        return c
      })()
      if (req.queued && chat.activeRunId) return { chatId: req.chatId, runId: chat.activeRunId, queued: true }
      const runId = id('run')
      runs.set(runId, { chatId: req.chatId, seq: 0, cancelled: false, chunkSeq: 0, waiters: new Map() })
      chat.activeRunId = runId
      chat.buffered = []
      // Files and the selection are persisted the way main does: file parts on the user message, the selection preview as metadata.
      const fileParts = (req.files ?? []).map(f => ({ type: 'file', mediaType: f.mediaType, filename: f.name, url: `data:${f.mediaType};base64,${f.data}` }))
      const metadata = req.selection ? { selection: { preview: req.selection.text.slice(0, 160), chars: req.selection.text.length, url: req.selection.url } } : undefined
      chat.messages.push({ id: id('u'), role: 'user', parts: [...fileParts, { type: 'text', text: req.text }], ...(metadata ? { metadata } : {}) } as UIMessage)
      chat.summary.updatedAt = Date.now()
      void runScenario(runId, req.text)
      return { chatId: req.chatId, runId }
    },
    stop: (p: { runId?: string; chatId?: string; reason?: string }) => {
      const runId = p.runId ?? [...chats.values()].find(c => c.summary.id === p.chatId)?.activeRunId
      const r = runId ? runs.get(runId) : undefined
      // as the core: the word of the state event "stopping" names who stopped the run ('edit' only when the plan card's edit asked for it); the last event, "stopped", carries none
      const why = p.reason === 'edit' ? 'edit' : 'user'
      if (runId && r && r.cancelled && r.ending && r.stopReason === 'edit' && why !== 'edit') { r.stopReason = why; state(runId, 'stopping', why); return { ok: true } } // the person's Stop while an edit's Stop is ending the run is theirs
      if (!runId || !r || r.cancelled) return { ok: true }
      r.cancelled = true
      r.stopReason = why
      r.ending = true
      state(runId, 'stopping', why)
      setTimeout(() => { r.ending = false; state(runId, 'stopped') }, 80 / Math.max(speed, 0.01))
      const c = chats.get(r.chatId)!
      c.activeRunId = undefined
      return { ok: true }
    },
    stopAll: () => { for (const [runId, r] of runs) if (!r.cancelled && chats.get(r.chatId)?.activeRunId === runId) handlers.stop!({ runId }); return { ok: true } },
    'approval.answer': (a: { id: string; choice: string }) => {
      for (const r of runs.values()) { const w = r.waiters.get(`approval:${a.id}`); if (w) { r.waiters.delete(`approval:${a.id}`); w(a); return { ok: true, status: 'applied' } } }
      return { ok: false, status: 'stale' }
    },
    'card.apply': (a: { cardId: string }) => { for (const r of runs.values()) { const w = r.waiters.get(`card:${a.cardId}`); if (w) { r.waiters.delete(`card:${a.cardId}`); w(a); return { ok: true } } } return { ok: false } },
    'card.edit': (a: { cardId: string }) => ({ ok: true, cardId: a.cardId }),
    'card.discuss': () => ({ ok: true }),
    'providers.list': () => providers,
    // I6: a small preset table and model list for browser dev mode (the real ones come from main: providers.presets / providers.catalog)
    'providers.presets': () => ({
      catalogFetchedAt: 0, catalogStale: false,
      presets: [
        { id: 'groq', name: 'Groq', group: 'hosted', groupLabel: 'Model providers', description: 'Very fast open models on Groq hardware.', recipient: 'Groq', needsKey: true, local: false, fields: [{ key: 'apiKey', label: 'API key', kind: 'secret', secret: true, required: true }], baseUrlEditable: false, modelLabel: 'Model', liveModels: true, hasCatalog: true, verified: true, verification: { verified: true, checkedAt: '2026-11-16', docs: 'https://console.groq.com/docs/openai' } },
        { id: 'azure', name: 'Azure OpenAI', group: 'cloud', groupLabel: 'Cloud platforms', description: 'Your own Azure OpenAI resource.', recipient: 'Microsoft Azure (your resource)', needsKey: true, local: false, fields: [{ key: 'endpoint', label: 'Endpoint', kind: 'url', secret: false, required: true }, { key: 'apiKey', label: 'API key', kind: 'secret', secret: true, required: true }], baseUrlEditable: false, modelLabel: 'Deployment name', liveModels: false, hasCatalog: true, verified: true, verification: { verified: true, checkedAt: '2026-11-16', docs: 'https://learn.microsoft.com/azure/ai-foundry/openai/' } },
      ],
    }),
    'providers.catalog': () => ({
      ok: true, source: 'catalog', defaultModel: 'openai/gpt-oss-120b',
      models: [
        { id: 'openai/gpt-oss-120b', name: 'GPT OSS 120B', contextWindow: 131072, vision: false, reasoning: true, tools: 'yes', agentUsable: true, known: true, inPerM: 0.15, outPerM: 0.6, recommended: true },
        { id: 'meta-llama/llama-prompt-guard-2-22m', name: 'Prompt Guard 2', contextWindow: 512, vision: false, reasoning: false, tools: 'no', agentUsable: false, known: true },
      ],
    }),
    'providers.detectLocal': (): LocalProviderFound[] => [{ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: ['llama3.1:8b', 'qwen2.5:14b'] }],
    'providers.test': (r: ProviderTestRequest): ProviderTestResult => {
      if (r.apiKey && /bad/i.test(r.apiKey)) return { ok: false, error: 'invalid x-api-key' }
      const lc = opts.localContext
      const row = r.providerId ? providers.find(p => p.id === r.providerId) : undefined
      const model = r.model ?? row?.model ?? ''
      const served = r.kind === 'ollama' ? (model.startsWith('acira-') ? 16384 : lc?.ollama) : r.kind === 'lmstudio' ? lc?.lmstudio : undefined
      const tooSmall = served !== undefined && served < (r.kind === 'ollama' ? 12288 : 8192)
      const warning = !tooSmall ? undefined : r.kind === 'ollama'
        ? `Ollama is serving this model with ${served!.toLocaleString('en-US')} tokens; Acira needs at least 12,288. Press "Prepare model" to make a copy with a larger window (nothing is downloaded).`
        : `LM Studio is serving this model with ${served!.toLocaleString('en-US')} tokens. Acira needs at least 8,192: raise the context length when you load the model in LM Studio.`
      return { ok: true, models: ['model-a', 'model-b'], ...(served !== undefined ? { context: { served, ...(lc?.max ? { max: lc.max } : {}), tooSmall, ...(warning ? { warning } : {}) } } : {}) }
    },
    // R's providers.prepare: a derived model with a 16k window; the provider row is switched to it by main.
    'providers.prepare': (r: { providerId: string; numCtx?: number }) => {
      const row = providers.find(p => p.id === r.providerId)
      if (!row) return { ok: false, error: 'Choose a provider first.' }
      if (opts.localContext?.prepareFails) return { ok: false, error: opts.localContext.prepareFails }
      const numCtx = r.numCtx ?? 16384
      const model = `acira-${row.model.replace(/:latest$/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').toLowerCase()}-${Math.round(numCtx / 1024)}k`
      const previousModel = row.model
      row.model = model
      row.contextWindow = numCtx
      return { ok: true, model, numCtx, created: true, ...(previousModel !== model ? { previousModel } : {}) }
    },
    'providers.save': (r: ProviderSaveRequest): ProviderInfo => {
      const info: ProviderInfo = { id: r.id ?? id('prov'), kind: r.kind, model: r.model, baseUrl: r.baseUrl, label: r.label, hasKey: !!r.apiKey, keyLast4: r.apiKey?.slice(-4), local: r.kind === 'ollama' || r.kind === 'lmstudio' }
      const i = providers.findIndex(p => p.id === info.id)
      if (i >= 0) providers[i] = info
      else providers.push(info)
      return info
    },
    'providers.remove': (r: { id: string }) => { const i = providers.findIndex(p => p.id === r.id); if (i >= 0) providers.splice(i, 1); return { ok: true } },
    'chats.list': (): ChatSummary[] => [...chats.values()].map(c => c.summary).sort((a, b) => b.updatedAt - a.updatedAt),
    'chats.get': (r: { chatId: string; withBuffer?: boolean }): ChatSnapshot | null => {
      const c = chats.get(r.chatId)
      return c ? { chat: c.summary, messages: c.messages, events: c.events, activeRunId: c.activeRunId, buffered: r.withBuffer ? c.buffered : undefined } : null
    },
    'chats.delete': (r: { chatId: string }) => { chats.delete(r.chatId); return { ok: true } },
    'chats.rename': (r: { chatId: string; title: string }) => { const c = chats.get(r.chatId); if (c) c.summary.title = r.title; return { ok: true } },
    // R101 UI-6: a fork copies the conversation only (new message ids, no events, no run), like the core's chats.fork
    'chats.fork': (r: { chatId: string; uptoMessageId?: string }) => {
      const src = chats.get(r.chatId)
      if (!src) throw new Error('not_found: That chat does not exist.')
      const at = r.uptoMessageId ? src.messages.findIndex(m => m.id === r.uptoMessageId) : src.messages.length - 1
      if (r.uptoMessageId && at < 0) throw new Error('not_found: That message is not in this chat.')
      const copy = src.messages.slice(0, at + 1).map(m => ({ ...JSON.parse(JSON.stringify(m)), id: id('msg') }) as UIMessage)
      const forkId = id('fork')
      chats.set(forkId, { summary: { id: forkId, title: src.summary.title, updatedAt: Date.now(), state: 'idle', forkOf: src.summary.id, forkOfTitle: src.summary.title, forkedAt: Date.now() }, messages: copy, events: [], buffered: [] })
      return { chatId: forkId }
    },
    'tabs.list': (): TabsListItem[] => [
      { tabId: 't1', profileId: 'p-home', url: 'https://mail.example.com/inbox', title: 'Inbox - Gmail', visible: true, active: true },
      { tabId: 't2', profileId: 'p-home', url: 'https://bluebottle.com/', title: 'Blue Bottle Coffee', visible: false },
      { tabId: 't3', profileId: 'p-home', url: 'https://en.wikipedia.org/wiki/Coffee', title: 'Coffee - Wikipedia', visible: false },
    ],
    'settings.get': (r: { key: string }) => settings[r.key] ?? null,
    'settings.set': (r: { key: string; value: unknown }) => { settings[r.key] = r.value; return { ok: true } },
    'rules.list': () => [],
    'skills.list': (r?: { library?: boolean }) => (r?.library ? { ok: true, groups: [], cards: [{ library: true, id: 'inbox-triage', title: 'Inbox triage', tagline: 'Sort my inbox and flag what needs me' }] } : []),
    'takeover.handback': () => ({ ok: true }),
    'takeover.hold': () => ({ ok: true }),
    'open-link': () => ({ ok: true }),
    // Redacted, template-only ledger of one run (the real one comes from main).
    'audit.export': (r: { runId: string }) => ({ runId: r.runId, redacted: true, events: [...chats.values()].flatMap(c => c.events).filter(e => e.runId === r.runId) }),
    'grants.list': () => ({ pending: [], grants: [] }),
    'grants.answer': (a: { requestId: string; allow: boolean }) => { for (const r of runs.values()) { const w = r.waiters.get(`grant:${a.requestId}`); if (w) { r.waiters.delete(`grant:${a.requestId}`); w(a); return { ok: true } } } return { ok: false } },
    'grants.revoke': () => ({ ok: true }),
    'shell.info': () => ({ expanded: false, open: true, context: { url: 'https://mail.example.com/inbox', title: 'Inbox - Gmail', tabId: 't1' }, echo: false, version: 'mock' }),
    'shell.expand': () => ({ ok: true }),
    'shell.notify': () => ({ ok: true }),
    'diagnostics.preview': () => ({ ok: true, fileName: 'acira-diagnostics-20261116-1730Z.zip', bytes: 48_000, files: [{ name: 'manifest.json', bytes: 900 }, { name: 'versions.json', bytes: 700 }, { name: 'settings.json', bytes: 1200 }, { name: 'providers.json', bytes: 400 }, { name: 'runs.json', bytes: 9000 }, { name: 'counts.json', bytes: 300 }, { name: 'logs/agent.log', bytes: 35_500 }], excluded: ['task text and titles', 'chat messages', 'page content and addresses beyond a host name', 'screenshots and recorded frames', 'saved memories', 'the password vault', 'API keys, tokens, cookies and pairing codes'] }),
    'diagnostics.export': () => ({ ok: true, path: 'C:/Users/you/Downloads/acira-diagnostics-20261116-1730Z.zip', files: 7, bytes: 48_000 }),
    'about.info': () => ({ name: 'Acira Agentic', version: '0.1.0-mock', packaged: false, platform: 'win32', arch: 'x64', engine: { electron: '44.9.3', chrome: '142.0.0.0' }, license: { id: 'AGPL-3.0-only', name: 'GNU Affero General Public License, version 3 only', url: 'https://www.gnu.org/licenses/agpl-3.0.html' }, files: { license: true, notices: true, source: true }, links: { terms: null, privacy: null, refund: null, support: null, supportEmail: null, source: null } }),
    'about.openLegal': () => ({ ok: true }),
    'files.saveAs': (r: { suggestedName: string }) => ({ ok: true, path: `C:/Users/you/Downloads/${r.suggestedName}` }),
    'files.open': () => ({ ok: true }),
    'files.reveal': () => ({ ok: true }),
    'files.folder': () => ({ path: 'C:/Users/you/Downloads/Acira', isDefault: true, overridden: false, defaultPath: 'C:/Users/you/Downloads/Acira' }),
    'files.chooseFolder': (r?: { reset?: boolean }) => ({ ok: true, path: r?.reset ? 'C:/Users/you/Downloads/Acira' : 'D:/Reports', isDefault: !!r?.reset, overridden: false, defaultPath: 'C:/Users/you/Downloads/Acira' }),
    'shell.close': () => ({ ok: true }),
  }

  return {
    calls,
    async invoke(channel, payload) {
      calls.push({ channel, payload })
      const name = channel.replace(/^acira-agent:/, '')
      const h = handlers[name]
      if (!h) return { ok: true, mock: true }
      return h(payload)
    },
    on(channel, cb) {
      let set = listeners.get(channel)
      if (!set) listeners.set(channel, (set = new Set()))
      set.add(cb)
      return () => set!.delete(cb)
    },
    emitEvent: e => emit('acira-agent:event', e),
    emitChunk: e => emit('acira-agent:chunk', e),
    emitShell: m => emit('acira-agent:shell', m),
  }
}

/** Dev entry: install on window when there is no real bridge. */
export function installMockBridge(opts?: MockOptions): MockBridge {
  const bridge = createMockBridge(opts)
  ;(window as Window).aciraAgent = bridge
  return bridge
}
