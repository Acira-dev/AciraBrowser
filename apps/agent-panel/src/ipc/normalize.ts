// SPDX-License-Identifier: AGPL-3.0-only
// Main-side rows differ slightly between the echo runtime, the store and the final composition. These normalizers
// accept every shape seen so far and return what the panel renders, so a backend change never blanks the UI.
import type { UIMessage } from 'ai'
import type { ProviderKind } from '@contracts'
import type { ChatSnapshot, ChatSummary, ProviderInfo } from './types'

import { tr } from '../ui/tr'
type Row = Record<string, unknown>
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object'

export function normalizeMessage(raw: unknown): { message: UIMessage; runId?: string } | undefined {
  if (!isRow(raw)) return undefined
  const runId = typeof raw.runId === 'string' ? raw.runId : undefined
  const src = isRow(raw.ui) ? raw.ui : raw
  const role = src.role === 'user' || src.role === 'assistant' || src.role === 'system' ? src.role : undefined
  const id = typeof src.id === 'string' ? src.id : typeof raw.id === 'string' ? raw.id : undefined
  if (!role || !id) return undefined
  let parts: unknown[] | undefined = Array.isArray(src.parts) ? src.parts : undefined
  if (!parts) {
    const text = typeof src.text === 'string' ? src.text : typeof src.content === 'string' ? src.content : undefined
    if (text === undefined) return undefined
    parts = [{ type: 'text', text }]
  }
  const message = { id, role, parts, ...(src.metadata !== undefined ? { metadata: src.metadata } : {}) } as UIMessage
  return { message, runId }
}

/** I5-B: the import marker of an archived chat; anything that is not a well-formed marker is ignored (the chat then simply is not badged). */
function normalizeImport(raw: unknown): ChatSummary['aiHistoryImport'] | undefined {
  if (!isRow(raw) || (raw.source !== 'claude-code' && raw.source !== 'codex')) return undefined
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  return {
    source: raw.source,
    batchId: typeof raw.batchId === 'string' ? raw.batchId : '',
    sourceId: typeof raw.sourceId === 'string' ? raw.sourceId : '',
    importedAt: num(raw.importedAt) ?? 0,
    ...(num(raw.messages) !== undefined ? { messages: num(raw.messages) } : {}),
    ...(num(raw.toolCalls) !== undefined ? { toolCalls: num(raw.toolCalls) } : {}),
    ...(typeof raw.project === 'string' && raw.project ? { project: raw.project } : {}),
    ...(raw.truncated === true ? { truncated: true } : {}),
    ...(raw.partialHistory === true ? { partialHistory: true } : {}),
    ...(num(raw.redacted) ? { redacted: num(raw.redacted) } : {}),
  }
}

export function normalizeChat(raw: unknown): ChatSummary | undefined {
  if (!isRow(raw) || typeof raw.id !== 'string') return undefined
  const updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : typeof raw.createdAt === 'number' ? raw.createdAt : 0
  const imported = normalizeImport(raw.aiHistoryImport)
  return {
    id: raw.id,
    title: typeof raw.title === 'string' && raw.title ? raw.title : tr("agent.chats.newChat"),
    updatedAt,
    state: (typeof raw.state === 'string' ? raw.state : 'idle') as ChatSummary['state'],
    ...(typeof raw.runId === 'string' ? { runId: raw.runId } : {}),
    ...(Array.isArray(raw.sites) ? { sites: raw.sites.filter((s): s is string => typeof s === 'string') } : {}),
    ...(typeof raw.agentChip === 'string' ? { agentChip: raw.agentChip } : {}),
    ...(typeof raw.needsYou === 'boolean' ? { needsYou: raw.needsYou } : {}),
    ...(raw.failedUnseen === true ? { failedUnseen: true } : {}),
    ...(raw.ended === 'needs_you' || raw.ended === 'limit' || raw.ended === 'away' ? { ended: raw.ended } : {}),
    // an imported chat is read-only whenever it carries the marker, even if an older row lacks the flag
    ...(raw.readOnly === true || imported ? { readOnly: true } : {}),
    ...(imported ? { aiHistoryImport: imported } : {}),
    // R101 UI-6 (N3): a fork says whose it is (anything that is not a plain id and a title is no fork)
    ...(typeof raw.forkOf === 'string' && raw.forkOf && raw.forkOf.length <= 200 ? { forkOf: raw.forkOf, ...(typeof raw.forkOfTitle === 'string' && raw.forkOfTitle ? { forkOfTitle: raw.forkOfTitle.slice(0, 120) } : {}), ...(typeof raw.forkedAt === 'number' ? { forkedAt: raw.forkedAt } : {}) } : {}),
  }
}

export function normalizeProvider(raw: unknown): ProviderInfo | undefined {
  if (!isRow(raw) || typeof raw.id !== 'string' || typeof raw.kind !== 'string') return undefined
  const kind = raw.kind as ProviderKind
  const last4 = typeof raw.keyLast4 === 'string' ? raw.keyLast4 : typeof raw.last4 === 'string' ? raw.last4 : undefined
  return {
    id: raw.id,
    kind,
    model: typeof raw.model === 'string' ? raw.model : '',
    ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
    ...(typeof raw.baseUrl === 'string' ? { baseUrl: raw.baseUrl } : {}),
    hasKey: typeof raw.hasKey === 'boolean' ? raw.hasKey : !!last4,
    ...(last4 ? { keyLast4: last4 } : {}),
    local: typeof raw.local === 'boolean' ? raw.local : kind === 'ollama' || kind === 'lmstudio',
    ...(raw.experimental === true ? { experimental: true } : {}),
    ...(raw.forbidden === true ? { forbidden: true } : {}), // ENTERPRISE: the organisation's policy does not list this connection
    ...(typeof raw.contextWindow === 'number' && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0 ? { contextWindow: Math.floor(raw.contextWindow) } : {}),
    ...normalizeSubscription(raw.subscription),
    ...normalizePreset(raw),
  }
}

/** I6: a preset provider's id, name, non-secret settings (strings only, bounded) and what the catalogue says about its model. */
function normalizePreset(raw: Record<string, unknown>): Partial<ProviderInfo> {
  if (typeof raw.preset !== 'string' || !raw.preset) return {}
  const fields: Record<string, string> = {}
  if (isRow(raw.presetFields)) for (const [k, v] of Object.entries(raw.presetFields)) if (typeof v === 'string' && k.length <= 40) fields[k] = v.slice(0, 500)
  return {
    preset: raw.preset.slice(0, 40),
    ...(typeof raw.presetName === 'string' ? { presetName: raw.presetName.slice(0, 60) } : {}),
    ...(Object.keys(fields).length > 0 ? { presetFields: fields } : {}),
    ...(raw.toolSupport === 'yes' || raw.toolSupport === 'no' || raw.toolSupport === 'unknown' ? { toolSupport: raw.toolSupport } : {}),
    ...(typeof raw.vision === 'boolean' ? { vision: raw.vision } : {}),
  }
}

/** I1: a provider signed in with an AI subscription: plan words only (names, masked account, status); anything else is dropped. */
function normalizeSubscription(raw: unknown): Pick<ProviderInfo, 'subscription'> {
  if (!isRow(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string') return {}
  const s = (v: unknown, max = 80) => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
  const account = s(raw.account)
  const plan = s(raw.plan, 40)
  return { subscription: { id: raw.id, name: raw.name.slice(0, 60), planLabel: s(raw.planLabel, 60) ?? 'plan', status: s(raw.status, 20) ?? 'expired', ...(account ? { account } : {}), ...(plan ? { plan } : {}) } }
}

/** `chats.get` result of any vintage -> ChatSnapshot (messages as UIMessage[], runId per message when stored). */
/** The chat's own choice from the core (posture must be one of the three words; the rest only as short text). */
function careOf(raw: unknown): ChatSnapshot['care'] {
  if (!isRow(raw)) return undefined
  const p = raw.posture
  if (p !== 'read_only' && p !== 'ask_first' && p !== 'skip_confirmations') return undefined
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined)
  const providerId = text(raw.providerId), modelId = text(raw.modelId), effort = text(raw.effort)
  return { posture: p, ...(providerId ? { providerId } : {}), ...(modelId ? { modelId } : {}), ...(effort ? { effort } : {}) }
}

export function normalizeSnapshot(raw: unknown): { snapshot: ChatSnapshot; messageRuns: Array<[string, string]> } | null {
  if (!isRow(raw)) return null
  const chat = normalizeChat(raw.chat) ?? { id: '', title: tr("agent.chats.newChat"), updatedAt: 0, state: 'idle' as const }
  const messages: UIMessage[] = []
  const messageRuns: Array<[string, string]> = []
  for (const m of Array.isArray(raw.messages) ? raw.messages : []) {
    const n = normalizeMessage(m)
    if (!n) continue
    messages.push(n.message)
    if (n.runId) messageRuns.push([n.message.id, n.runId])
  }
  if (!normalizeChat(raw.chat) && messages.length === 0 && typeof raw.activeRunId !== 'string') return null
  return {
    snapshot: {
      chat,
      messages,
      events: Array.isArray(raw.events) ? (raw.events as ChatSnapshot['events']) : [],
      ...(typeof raw.activeRunId === 'string' ? { activeRunId: raw.activeRunId } : {}),
      ...(Array.isArray(raw.buffered) ? { buffered: raw.buffered as ChatSnapshot['buffered'] } : {}),
      ...(careOf(raw.care) ? { care: careOf(raw.care)! } : {}),
    },
    messageRuns,
  }
}
