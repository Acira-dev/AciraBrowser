// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2 (spec 105 section 2.3): the ONE "Connect your AI" component's contract. The component (ConnectAI.tsx) is pure UI: it never talks to the
// agent, a provider or the disk. Every host (first-run setup card, the side panel, Settings > Acira > Model > Add an AI) hands it a `ConnectApi`.
// The panel's adapter is apps/agent-panel/src/features/model/connectHost.ts; the setup card's is `createSetupConnectApi` (setupApi.ts) over
// window.aciraAgentic.setup. Plain types only: no @contracts import, so the browser bundle and the panel bundle both compile it.
import type { ReactNode } from 'react'
import type { ConnectText, CoreLine, CoreSay } from './strings'
import type { MarkId } from './marks'

/** The six ways in, in display order. `found` is shown only when the scan found something. */
export type WayId = 'found' | 'plan' | 'key' | 'agents' | 'local' | 'other'

/** One field of a provider's form. Same shape as the preset table's field description (providers.presets), so the host can pass it straight through. */
export interface FieldSpec {
  key: string
  label: string
  kind: 'text' | 'url' | 'secret' | 'secret-text' | 'select'
  required?: boolean
  placeholder?: string
  help?: string
  defaultValue?: string
  options?: Array<{ value: string; label: string }>
  /** Shown only while another field holds this value (a preset's "auth type" select). */
  showWhen?: { key: string; value: string }
}

/** One AI that connects with a key or an address: a core kind (Anthropic, OpenAI, Google, OpenRouter, Ollama, LM Studio) or a preset (Azure, Groq, llama.cpp ...). */
export interface ProviderEntry {
  /** The core kind or the preset id. Unique. */
  id: string
  /** Set for preset providers (the id the host sends back to the provider service); absent for the core kinds. */
  preset?: string
  /** Brand name as people say it ("Anthropic", "Azure OpenAI"). */
  name: string
  /** One line: what it is + whose key ("Claude models · Claude Console key"). */
  sub: string
  mark: MarkId
  /** One of the four shown first under "Popular". */
  popular?: boolean
  /** Runs on this computer (Ollama, LM Studio, llama.cpp ...): listed under "Local model", never under "API key". */
  local?: boolean
  /** The "Any OpenAI-compatible address" entry: listed under "Other server". */
  other?: boolean
  /** Who receives page text while Acira works ("Anthropic"); "Sent only to Anthropic." Local: nobody. */
  recipient: string
  /** Where a person makes a key (opened by "Get a key"). */
  keyUrl?: string
  /** The form. The first `secret` field is "the key". Empty for a local server that needs nothing (its form shows the address field only). */
  fields: FieldSpec[]
  /** Not confirmed in the vendor's own documentation (said in plain words under the form). */
  unverified?: boolean
  note?: string
}

/** Something the one scan found. Mirrors `providers.detectAll` (packages/agent-core providers/detect.ts); extra fields are ignored, so the host passes the report through. */
export interface FoundServer { id: string; name: string; kind: string; preset?: string; baseUrl: string; status: 'running' | 'installed'; models: Array<{ id: string }>; needsKey?: boolean; added?: boolean }
export interface FoundAgent { id: string; name: string; version?: string; login: 'signed_in' | 'signed_out' | 'unknown'; plan?: string; supported: boolean; acpId?: string; /** it is already the AI that runs the tasks (set by the core's detectAll) */ added?: boolean }
export interface FoundKey { id: string; name: string; kind: string; preset?: string; envVars: string[]; usable: boolean; reason?: string; added?: boolean }
export interface FoundReport { servers: FoundServer[]; agents: FoundAgent[]; keys: FoundKey[] }

/** A row of "Ready to use": what `useFound` is asked to connect. */
export type FoundItem =
  | { type: 'server'; server: FoundServer }
  | { type: 'agent'; agent: FoundAgent }
  | { type: 'key'; key: FoundKey }

/** One AI plan sign-in with its REAL state (names, status and words; never a token). `subscriptions.list`. */
export interface PlanView {
  id: string
  name: string
  button: string
  plans: string
  planLabel?: string
  method: 'browser' | 'device'
  keyOnly: boolean
  status: 'none' | 'pending' | 'connected' | 'expired' | 'error'
  account?: string
  plan?: string
  notice?: string
  error?: string
  errorCode?: string
  providerId?: string
  recipient?: string
  pending?: { authUrl?: string; userCode?: string; verificationUri?: string; acceptsPaste?: boolean }
}

/** A coding agent Acira can host (Claude Code, Codex, Gemini CLI, opencode, Hermes), as `acp.status` reports it. */
export interface AgentRow {
  id: string
  name: string
  status: 'ready' | 'not_installed' | 'needs_login' | 'needs_setup' | 'needs_node' | 'needs_update'
  selected: boolean
  /** Its own tools cannot be fully switched off and the person has not confirmed that yet: "Use" opens the confirm first (nothing starts without it). False once confirmed. */
  limited: boolean
  /** R101 UI-13: its isolation is limited (the quiet "Limited isolation" badge, kept after the person confirmed). Absent: same as `limited`. */
  caution?: boolean
  /** The full honest note (what the engine says), shown only when the core sent no short lines. */
  note?: string
  /** The same facts as `note`, in three short lines: what it can still do by itself, what Acira does about it, "Not verified by Acira yet". The core's ids and English. */
  lines?: CoreLine[]
  /** While its status is `needs_setup`: what the one-click "Set up" does, in three short lines (what is added, where, that nothing is installed globally). */
  setupLines?: CoreLine[]
  installUrl?: string
  loginCommand?: string
  plan?: string
  version?: string
  /** Which copy of the program runs (its path) and any other copies that are not used; plain information, not a setting. */
  path?: string
  otherCopies?: Array<{ path: string; version?: string }>
}

/** What every connect call answers. `ok:false` carries the REASON in plain words (never a header name) and what to do. */
export type ConnectOutcome =
  | { ok: true; /** "Claude Sonnet 4.5" when the provider says which model it uses. */ model?: string; /** The name shown after "Acira will use" when there is no model ("your ChatGPT plan", "Claude Code"). */ using?: string; /** A caution that came with a success (quota used up, local window too small). */ note?: string }
  | { ok: false; reason: string; /** A second line: what to do. */ next?: string; /** The reason is the key itself: the field is focused again. */ keyBad?: boolean; /** The agent is limited and was not confirmed: the component opens the confirm instead of showing a failure. */ needsAck?: boolean; /** The agent needs its one-time setup first: the component opens the setup sheet instead of showing a failure. */ needsSetup?: boolean }

export interface ConnectApi {
  /** One scan of this computer (`providers.detectAll`). Absent or throwing: "Ready to use" is simply not shown. */
  detect?(refresh?: boolean): Promise<FoundReport | undefined>
  /** The providers for the key list, the local list and Other server (core kinds + the preset table), already shaped (see entries.ts `entriesFrom`). */
  providers(): Promise<ProviderEntry[]>
  /** The AI plans with real state. ChatGPT appears ONCE (the `chatgpt-codex` route); the hidden `chatgpt` flow is filtered by the host or by `visiblePlans`. */
  plans(): Promise<PlanView[]>
  /**
   * Starts the real sign-in. The host decides where the page opens (setup: a compact Acira window over the card; normal use: a tab next to the person's own, which closes itself and
   * returns focus); the component then reads `plans()` until it is connected or says why not (a window or tab closed by hand cancels it: the reason arrives in `plans()`).
   * `system: true` = the person asked for another browser (the quiet "Use another browser" link, offered when `canSignInElsewhere` is true).
   */
  signIn(id: string, opts?: { system?: boolean }): Promise<PlanView>
  /** True when the host can sign in through the person's system browser (the waiting view then offers "Use another browser"). */
  canSignInElsewhere?: boolean
  /** ChatGPT / Claude accept the code or address shown after signing in, pasted. */
  pasteCode(id: string, code: string): Promise<PlanView>
  cancelSignIn(id: string): Promise<void>
  /**
   * R101 INT-REAL: what the host adds under a FAILED sign-in's buttons (the side panel: a quiet "Sign-in details" link that opens the local record of what the attempt did, with
   * Copy). The component draws it as is; a host with nothing to add leaves it out.
   */
  failedExtra?(id: string): ReactNode
  /** The sign-in connected: the host makes it the AI Acira uses (default model rules) and says what it is. */
  finishPlan(plan: PlanView): Promise<ConnectOutcome>
  /** Opens an address in the person's browser (a key page, the sign-in page again). The component never builds a link of its own. */
  openPage(url: string): void
  /** Checks and saves a key / address form. `values` are the form fields by key; the secret never leaves this call. */
  connectProvider(entry: ProviderEntry, values: Record<string, string>): Promise<ConnectOutcome>
  /** "Use" on a row of "Ready to use" / "Local model": connects what the scan found. `acknowledged`: the person confirmed the limited isolation of a coding agent in the confirm. */
  useFound(item: FoundItem, opts?: { acknowledged?: boolean }): Promise<ConnectOutcome>
  /** Coding agents (absent: the "Coding agent" way is hidden). */
  agents?(refresh?: boolean): Promise<AgentRow[]>
  useAgent?(id: string, acknowledged?: boolean): Promise<ConnectOutcome>
  setupAgent?(id: string): Promise<ConnectOutcome>
  /** "The connections changed elsewhere" (a sign-in finished on another surface): the component reads again. Returns the unsubscribe. */
  onChange?(cb: () => void): () => void
}

export type ConnectView =
  | { kind: 'entry' }
  | { kind: 'ways' }
  | { kind: 'way'; way: WayId }
  | { kind: 'provider'; entry: ProviderEntry }
  | { kind: 'signin'; id: string; /** W-SIGNIN: a sign-in that is already waiting (its page is open in a tab): attach to it, never start another one */ resume?: boolean }

export interface ConnectHandle {
  /** One step back (a way's view to the ways, the ways to the entry). Returns true when a view was left, false at the root (the host then goes back itself). */
  back(): boolean
  /** True while a view other than the root is open (the host's Back button then means "back to the ways"). */
  canGoBack(): boolean
}

export interface ConnectAIProps {
  api: ConnectApi
  /** 'entry': the calm "Connect your AI to start" first (side panel, Settings with no AI); 'ways': straight to the six boxes (setup card, Settings "Add an AI"). Default 'ways'. */
  start?: 'entry' | 'ways'
  /** 'auto' (default): 2 columns when the host is 420 px or wider, else 1. */
  columns?: 'auto' | 1 | 2
  /** 'auto' (default): the component is as tall as its view and animates between heights (setup card, Settings). 'fill': it fills a host of fixed height and long lists scroll inside (side panel). */
  layout?: 'auto' | 'fill'
  /** An AI is connected and checked (the REAL result). The setup card enables Continue here. May fire for each way connected. */
  onConnected?: (outcome: Extract<ConnectOutcome, { ok: true }>) => void
  /** The person pressed Done on a connected AI (the panel then shows the composer). */
  onDone?: () => void
  /** The open view changed (the setup card's footer Back reads `canGoBack`; the panel hides its own header while a way is open). */
  onViewChange?: (view: ConnectView, canGoBack: boolean) => void
  /** Draws the Acira symbol at a size (the calm entry shows it at 32, a sign-in at 20). Tone-aware (white on dark, the colour symbol on light). The panel passes its own bundled brand images; the default is the browser's BrandIcon. */
  brand?: (size: number) => ReactNode
  /** The host's translator (the browser's `t` with the `connect.` prefix added); absent: English (the agent side panel has no i18n today). */
  t?: ConnectText
  /** The host's translator for the sentences the agent core wrote (`say.acp.iso.*`: ids of the browser's catalogs, not `connect.*`); absent: the English the core wrote beside each id. */
  say?: CoreSay
  className?: string
}
