// SPDX-License-Identifier: AGPL-3.0-only
// Panel-side IPC payload shapes. contracts.ts v1 fixes channel names and RunEvent; payloads of invoke
// channels are specified here (REQUEST list in .scratch/builders/U.md) until the lead freezes them.
import type { UIMessage, UIMessageChunk } from 'ai'
import type {
  AiHistoryImport, ApprovalAnswer, ApprovalChoice, Decision, PermissionCard, Posture, ProfileRef, ProviderKind, Rect, Rule, RunEvent, RunState, Say, TabInfo,
} from '@contracts'

/** What `window.aciraAgent` (panel-preload.cjs) exposes. Channel names are the full 'acira-agent:<name>'. */
export interface AciraAgentBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>
  /** cb receives the payload only (never the IpcRendererEvent). May return an unsubscribe function. */
  on(channel: string, cb: (payload: any) => void): (() => void) | void
}

declare global {
  interface Window { aciraAgent?: AciraAgentBridge }
}

/** acira-agent:chunk push. `seq` is per run, starts at 1, and is used to dedupe on reattach. */
export interface ChunkEnvelope { chatId: string; runId: string; seq: number; chunk: UIMessageChunk }

export interface AttachmentRef { tabId: string; allowActions: boolean }

/** A file the person attached to a message (PDF, image, CSV or text). `data` is base64 without the data: prefix. User-provided, so
 *  trusted as the person's own; the text inside a PDF is still page-like content and is enveloped as untrusted by the engine. */
export interface SendFile { name: string; mediaType: string; size: number; data: string }
/** Text the person selected on the page and chose to use. Page-derived: the engine wraps it as untrusted content. */
export interface SendSelection { text: string; tabId: string | null; url: string }

export interface SendRequest {
  chatId: string
  text: string
  attachments?: AttachmentRef[]
  /** Files attached in the composer (drag/drop, paperclip, paste). */
  files?: SendFile[]
  /** "Use selected text": the page selection the person chose to include. */
  selection?: SendSelection
  posture: Posture
  /** R101 W-RULES A (the card light): this message asks for a plan card (and goes out as Ask first: `posture` says so). More caution only; the core accepts the literal true and recomputes the rest from the words. */
  forceCard?: boolean
  /** PENCIL2: the run the person's edit of the plan card ended (this message is the edited task). The core marks that run's old message in the chat history only when it really did nothing. */
  replaces?: string
  providerId?: string
  model?: string
  /** MODEL-MENU: the "Thinking" level of the picked model (a plain word; the core checks it against the model). */
  effort?: string
  /** Borrow the page the user is on ("this page"). False when the user removed the context chip. */
  attachActive?: boolean
  /** Informational: the panel knows a run is active (main queues by itself when the chat has a live run). */
  queued?: boolean
  /** Slash skill chosen in the composer. */
  skillId?: string
  /** Discuss-a-rule tag: the text is a rule edit request for this card, not a task message. */
  discuss?: { cardId: string; ruleId?: string }
  /** OPEN-2: the id of the waiting-message row this send flushes (a message typed during a task waits in the tray, which is stored and comes back in every view that opens the chat). The core drops a send whose (chat, trayId) it already accepted, so two views holding the same row send it once. Only a tray row carries one; an engine that does not know the field ignores it. */
  trayId?: string
  /** Agent review (17 Dec 2026): the person TYPED this message in the composer (no text pasted or dropped, nothing filled the box from outside): the core reads it whole as their instruction, whatever its
   *  length. Only the literal true, and the core honours it only from the panel. Absent: the words are read by their length, as before. */
  typed?: true
}
export interface SendResult { chatId: string; runId: string; queued?: boolean }

export interface ProviderInfo {
  id: string
  kind: ProviderKind
  model: string
  label?: string
  baseUrl?: string
  hasKey: boolean
  keyLast4?: string
  local?: boolean
  /** ENTERPRISE: the organisation's policy does not list this connection: it is shown as unavailable and cannot be chosen. */
  forbidden?: boolean
  /** Local or small-context models: they work, but best results come from Claude, GPT or Gemini. */
  experimental?: boolean
  /** Local models: the context window (tokens) the agent is told about (what the server serves, or what a prepared copy was given). */
  contextWindow?: number
  /** I1: signed in with an AI subscription (ChatGPT, Claude, Copilot, Google ...): plan words only, never a token. */
  subscription?: { id: string; name: string; planLabel: string; status: string; account?: string; plan?: string }
  /** I6: a provider from the preset table (Azure, Bedrock, Mistral, Groq ... llama.cpp): its id, name, non-secret settings and what the model catalogue says about the model. */
  preset?: string
  presetName?: string
  presetFields?: Record<string, string>
  /** 'no' = the catalogue says the model cannot call tools (the agent refuses it); 'unknown' = the catalogue does not say. */
  toolSupport?: 'yes' | 'no' | 'unknown'
  vision?: boolean
}

/** I6: one field of a preset's settings form (providers.presets). Secret fields are only described here, never valued. */
export interface PresetFieldView {
  key: string
  label: string
  kind: 'text' | 'url' | 'secret' | 'secret-text' | 'select'
  secret: boolean
  required?: boolean
  placeholder?: string
  help?: string
  defaultValue?: string
  options?: Array<{ value: string; label: string }>
  showWhen?: { key: string; value: string }
}
/** I6: a provider in the preset table. `verified` = its address was confirmed in the vendor's own documentation (verification.docs). */
export interface ProviderPresetView {
  id: string
  name: string
  group: 'cloud' | 'hosted' | 'gateway' | 'local'
  groupLabel: string
  description: string
  recipient: string
  needsKey: boolean
  local: boolean
  fields: PresetFieldView[]
  baseUrl?: string
  baseUrlEditable: boolean
  keyUrl?: string
  modelLabel: string
  modelPlaceholder?: string
  liveModels: boolean
  hasCatalog: boolean
  probePort?: number
  verified: boolean
  verification: { verified: boolean; checkedAt: string; docs: string; note?: string }
}
export interface PresetsResult { presets: ProviderPresetView[]; catalogFetchedAt: number; catalogStale: boolean }
/** I6: one model in the picker (providers.catalog). Prices are USD per million tokens (list price); undefined = unknown. */
export interface ModelCatalogEntry {
  id: string
  name: string
  contextWindow?: number
  vision: boolean
  reasoning: boolean
  tools: 'yes' | 'no' | 'unknown'
  /** The agent can drive the browser with it. False = chat-only: shown, not selectable. */
  agentUsable: boolean
  inPerM?: number
  outPerM?: number
  /** In the catalogue (capabilities known). */
  known: boolean
  recommended?: boolean
}
export interface ModelCatalogResult { ok: boolean; models: ModelCatalogEntry[]; source: 'live' | 'catalog'; defaultModel?: string; error?: string; catalogFetchedAt?: number }
/** I6: save / test a preset provider. `fields` = every form value; main decides which are secrets, encrypts them and never returns them. */
export interface PresetSaveRequest { id?: string; preset: string; model: string; fields: Record<string, string>; label?: string }
export interface PresetTestRequest { preset: string; model?: string; fields: Record<string, string>; providerId?: string }

/** I1: one "Use your subscription" entry (subscriptions.list). */
export interface SubscriptionView {
  id: string
  name: string
  button: string
  plans: string
  planLabel: string
  recipient: string
  method: 'browser' | 'device'
  keyOnly: boolean
  enabled: boolean
  status: 'none' | 'pending' | 'connected' | 'expired' | 'error'
  account?: string
  plan?: string
  /** Connected, but the sign-in check found the plan's limit used up: say this first. */
  notice?: string
  providerId?: string
  pending?: { authUrl?: string; userCode?: string; verificationUri?: string; expiresAt?: number; acceptsPaste?: boolean }
  error?: string
  errorCode?: string
}

export interface ProviderSaveRequest {
  id?: string
  kind: ProviderKind
  model: string
  baseUrl?: string
  label?: string
  /** Sent once; main encrypts it and never returns it. Omit to keep the saved key. */
  apiKey?: string
}
export interface ProviderTestRequest { kind: ProviderKind; model?: string; baseUrl?: string; apiKey?: string; providerId?: string }
/** What a local server reports about a model's memory: `served` = the window it is running with now, `max` = what the model supports. */
export interface LocalContext { served?: number; max?: number; /** Main’s verdict: Ollama under 12k, LM Studio under 8k. */ tooSmall?: boolean; /** Main’s plain-words warning when tooSmall. */ warning?: string }
export interface ProviderTestResult { ok: boolean; /** Provider’s own reason, redacted by main. */ error?: string; /** Machine class of a failure (auth_failed, timeout, connection_failed, ...): only auth_failed means the KEY is wrong. */ code?: string; /** The model id that passed (hosted providers: main picks it from the one catalog, models.ts). */ model?: string; /** The key is accepted but its quota / credit is used up: ok is true, `warning` says so. */ keyWorks?: boolean; quotaExceeded?: boolean; warning?: string; models?: string[]; /** Ollama / LM Studio only. */ context?: LocalContext; /** I6 (preset providers): what the model catalogue says about the model that passed. */ toolSupport?: 'yes' | 'no' | 'unknown'; contextWindow?: number; vision?: boolean; /** R101 SEC-L2b: the model server can be reached by other computers (a sentence of the core, in the person's language through sayText). */ exposure?: Say }
/** providers.prepare (panel only, up to about a minute): main makes a copy of the provider's Ollama model with a bigger window (nothing is
 *  downloaded, the original stays) and switches the provider to it. */
export interface ProviderPrepareRequest { providerId: string; numCtx?: number }
export type ProviderPrepareResult = { ok: true; model: string; numCtx: number; created?: boolean; previousModel?: string } | { ok: false; error?: string; message?: string }
export interface LocalProviderFound {
  kind: 'ollama' | 'lmstudio'
  baseUrl: string
  models: string[]
  /** I6: a local server found on its default port that is not Ollama / LM Studio itself (llama.cpp, vLLM, Jan, KoboldCpp): the preset id. */
  preset?: string
  contextWindow?: number
  /** Jan answers but wants an API key. */
  needsKey?: boolean
}

export interface ChatSummary {
  id: string
  title: string
  updatedAt: number
  state: RunState | 'idle'
  runId?: string
  sites?: string[]
  /** "Claude Code" etc. for chats started by an external agent. */
  agentChip?: string
  needsYou?: boolean
  /** RULED 25 Dec 2026 (R3): its last run stopped at a step that needs the person or could not be checked, or at a limit: never called done. */
  ended?: 'needs_you' | 'limit' | 'away'
  /** Its last task failed and the person has not opened the chat since (chats/failed.ts). */
  failedUnseen?: boolean
  /** I5-B: an archived chat imported from Claude Code / Codex: read-only (no composer, never a live run), badged, still searchable and deletable. */
  readOnly?: boolean
  aiHistoryImport?: AiHistoryImport
  /** R101 UI-6 (N3): a fork of another chat: the parent's id (it may be gone: nothing to link to then), the parent's title when the fork was made, and when. */
  forkOf?: string
  forkOfTitle?: string
  forkedAt?: number
}

export interface ChatSnapshot {
  chat: ChatSummary
  messages: UIMessage[]
  /** Ledger events for the chat (every run), oldest first. Replaying them is idempotent (dedupe by runId+seq). */
  events: RunEvent[]
  activeRunId?: string
  /** Chunks of the in-progress run (from seq 1) so the panel can reattach. */
  buffered?: ChunkEnvelope[]
  /** B15: what the person's last send in this chat was made with (core: chats-ipc careOf): the chat's own choice, kept with the chat, not in the view. None for a chat that never ran. */
  care?: ChatCare
}
export interface ChatCare { posture: 'read_only' | 'ask_first' | 'skip_confirmations'; providerId?: string; modelId?: string; effort?: string }

export interface ApprovalAnswerResult { ok: boolean; status?: 'applied' | 'stale' | 'already_answered' | 'cancelled' | 'expired' | 'not_allowed' | 'not_found'; message?: string }

export type CardEdit = { ruleId: string; decision?: Decision; enabled?: boolean; scope?: 'task' | 'saved'; remove?: boolean }

/** `openedByChat`: the chat whose run opened this tab (main), kept after the run ends. */
export interface TabsListItem extends TabInfo { active?: boolean; openedByChat?: string }

export interface FrameBox { seq: number; box?: Rect }

export type { ApprovalAnswer, ApprovalChoice, PermissionCard, Posture, ProfileRef, Rule }
