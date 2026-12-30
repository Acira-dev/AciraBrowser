// SPDX-License-Identifier: AGPL-3.0-only
// Panel UI state: current chat, sheet, per-chat composer prefs, providers, tabs, chat list. No secrets live here.
import type { Posture } from '@contracts'
import { ipc, type PageContext } from '../ipc/client'
import { normalizeChat, normalizeProvider, normalizeSnapshot } from '../ipc/normalize'
import type { AttachmentRef, ChatCare, ChatSummary, LocalProviderFound, ProviderInfo, SendSelection, TabsListItem } from '../ipc/types'
import type { PendingFile } from '../chat/attachments'
import { pageForSection } from '../settings/pages'
import { BEHAVIOUR_KEYS, isBehaviourKey, normalizeBehaviour } from '../features/behaviour/keys'
import { leaveAllChats } from '../chats/rowWords'
import { isDeleted } from '../chats/marks'
import { hydrateGuide } from './guide'
import { ingestEvents, runsOfChat, runsStore } from './runs'
import { createStore, useStore } from './store'


import { tr } from '../ui/tr'
export interface QueuedMessage { id: string; text: string; /** When it was typed (ms). */ at?: number; files?: PendingFile[]; selection?: SendSelection; /** Handed to main with Send now: it reads it before its next step; the tray keeps it, quiet, until the run ends. */ sent?: boolean; /** review CL-1 follow-up (23 Dec 2026): typed while a schedule's run worked: the run it waits for (stored at once, the waiting mark). */ afterSchedule?: string; /** Not sent: Acira closed while the scheduled run it waited for was working. A draft: it never goes by itself. */ closed?: true }

export interface ComposerTag { kind: 'discuss'; cardId: string; ruleId?: string; label: string }
export interface SkillTag { kind: 'skill'; id: string; name: string }

export interface ChatPrefs {
  posture: Posture
  /** B15: this chat's own choice is known (read back from the core with the chat, or made here): until then a chat that already exists shows and sends the stricter of the default and Ask first, never the looser. */
  cared?: true
  providerId?: string
  /** B9 / MDL-1: the model picked for THIS chat in the composer's model chip (one of `providerId`'s models; a coding agent's own model for `acp:*`). Unset = the provider's own. */
  modelId?: string
  /** MODEL-MENU: the "Thinking" level picked for THIS chat's model (a level that model takes; unset = the model's own). Sent with the message; the core sends it on only when the model takes it. */
  effort?: string
  /** Extra tabs attached with @ (read-only unless allowActions). */
  attachments: AttachmentRef[]
  /** User removed the auto-attached current-tab chip for this chat. */
  contextDismissed: boolean
  draft: string
  tag?: ComposerTag
  skill?: SkillTag
  /** Files attached to the next message (paperclip, drag and drop, paste). */
  files: PendingFile[]
  /** "Use selected text": page text the person chose to include with the next message (a snapshot, not live). */
  selection?: SendSelection
  /** The selected text the person declined or already sent: not offered again until the selection changes. */
  selectionDismissed?: string
  /** R101 E6: messages typed during a run. They wait HERE, in the tray above the composer, until the run finishes (the next one goes out then) or the person
   *  presses Send now (main reads it before the next step: `sent`). Edit and Remove are real because nothing has left the panel yet. Files and selected text ride with their message. */
  queued: QueuedMessage[]
  /** R101 plat r2: messages the agent has read while it works (Send now, a stop phrase), shown in the thread at the place they were read until the saved transcript replaces the live one. */
  delivered?: import('../chat/deliveries').DeliveredMessage[]
  /** R101 E5: "Model changed to X" lines of this chat, each anchored after the run that was the latest when the model was switched. `from`: the AI the chat was on before (picked again, the line goes). */
  modelNotices?: Array<{ id: string; label: string; runId?: string; from?: { who: string; model: string } }>
  /** PENCIL1: runs of plan cards whose task the person edited before it ran (the edited words went out as a new message): the turn of such a run is one quiet line, and it never offers Run again with the old words. In memory, like the notices above. */
  editedRuns?: string[]
  /** 14.12 clarity (C1): the person pressed Edit on their latest message: its words are in the box and Enter sends them in its place (`runId`: the turn they replace; `before`: what the box held) */
  editing?: { runId: string; before: string }
  /** CH-1: the draft is a task the person already sent from the New Tab while no model was connected: it goes out on its own
   *  as soon as a model is (the person never types it twice). */
  sendWhenConnected?: boolean
}

export interface Toast { id: number; text: string; action?: { label: string; run: () => void }; /** SIMPLE1 (F3): a "finished while you were away" toast belongs to these chats: it goes away as soon as one of them is in front or being replayed. */ forChats?: readonly string[] }

export interface AppState {
  chatId: string
  view: 'chat' | 'settings'
  settingsSection?: string
  /** RU-1: an element the person picked through the browser's shield menu ("Select an element for agent rules"); Rules > Elements shows it prefilled, then clears it. */
  shieldTarget?: ShieldTarget
  replayRunId?: string
  /** SIMPLE1 item 9: the chat the replay was opened from. A replay belongs to that chat: the view shows it only while that chat is on screen (a chat change by any path closes it). */
  replayChatId?: string
  /** The run whose Activity sheet is open. */
  activityRunId?: string
  /** PAR-U3: the helper whose read-only transcript is open over the chat. Set ONLY by the person's click on a helper's row (or on "View" of its question): no event, no run state and no timer ever
   *  sets it. It is a sheet over the chat (the chat stays mounted under it), so the chat's draft and scroll are never touched. `chatId` = the chat it was opened from: another chat on screen closes it. */
  viewHelper?: { runId: string; workerId: string; chatId: string }
  shortcutsOpen?: boolean
  /** R101 W-RULES B: the chat whose Rules sheet is open (the sheet over the chat: this chat's plan, the saved rules that apply, what never changes). */
  rulesSheetChatId?: string
  /** 96 §2.1: 'page' = the chat page (acira://chat fills the page area, the browser paints the ground under a transparent view); 'side' = beside a page. */
  surface: 'side' | 'page' | 'settings'
  /** 96 §4.2: the chat page shares the page with its site in the browser's split view. */
  split?: boolean
  /** 96 §4.9 (H3): on the 'settings' surface, the Acira section the browser's Settings page has open (this view draws only its rows). */
  surfaceSection?: string
  /** A3-34: the title, lede and row main sent in the same message that opened this page (so the first picture has the right title); `section` says which page they are for. */
  surfaceWords?: { section: string; title: string; lede: string; anchor: string }
  /** R101 W-REC: the browser profile this window shows (shell.info and the 'profile' push); what a per-profile choice, such as the replay speed, is remembered under. Unknown until main says. */
  profileId?: string
  prefs: Record<string, ChatPrefs>
  providers: ProviderInfo[]
  providersLoaded: boolean
  /**
   * ACP-1: the coding agent (Claude Code / Codex CLI / Gemini CLI) the person chose in Settings > Model as the engine of their tasks, when it can run one right now.
   * It counts as "a model" for the composer, onboarding and the New Tab, and new tasks go to it unless the person picks one of their providers in the model chip.
   */
  codingAgent?: CodingAgentInfo
  settingsLoaded: boolean
  /** The Acira-included AI provider was present and is gone (credits out, signed out). */
  includedAiLost?: boolean
  localFound: LocalProviderFound[]
  settings: Record<string, unknown>
  chats: ChatSummary[]
  /** MOTION-A4: false until the FIRST chats.list answer (or failure) has settled: an empty list before that is "not loaded yet", not "no chats yet". */
  chatsLoaded: boolean
  tabs: TabsListItem[]
  /** The page the user is on (pushed by the shell): what "this page" means. */
  pageContext?: PageContext
  toast?: Toast
  /** True once the user has closed the panel during a run (one-time "keeps working" toast). */
  closeToastShown: boolean
}

export interface CodingAgentInfo {
  id: string
  name: string
  /** B9 / MDL-1: the models the agent offered the last time it opened a session (empty = it offers none: "Uses its own setting"). */
  models?: Array<{ id: string; name: string; /** EFFORT-FIX: the agent offers its fast mode for this model (its own words as the note) */ fast?: { note?: string } }>
  /** R101 conn: the model the agent runs on by default (its own setting: Acira sends none unless the person picks one); the menu marks it. */
  currentModel?: string
  /** MODEL-MENU: the levels of "Thinking" the agent reported (agent-wide, or per model when it lists them that way) and the one it runs on now. */
  efforts?: string[]
  currentEffort?: string
  effortsByModel?: Record<string, string[]>
  /** MODEL-MENU2: connected, models still being read (the menu shows a quiet loading row; the panel reads the status again until they are there). */
  loading?: boolean
}

/** The id the model chip and `send` use for "run this with my coding agent" (core: parseAcpProviderId). */
export const codingAgentProviderId = (id: string): string => `acp:${id}`

/** From an `acp.status` reply (the quick one or the full Settings view): the agent the person CHOSE, when it is ready. Anything unreadable is "none". */
export function readyCodingAgent(raw: unknown): CodingAgentInfo | undefined {
  const v = raw && typeof raw === 'object' ? (raw as { engine?: unknown; agents?: unknown }) : undefined
  if (!v || typeof v.engine !== 'string' || !v.engine || !Array.isArray(v.agents)) return undefined
  const row = (v.agents as Array<{ id?: unknown; name?: unknown; status?: unknown; models?: unknown; currentModel?: unknown; efforts?: unknown; currentEffort?: unknown; effortsByModel?: unknown; loadingModels?: unknown } | null>).find(a => a && a.id === v.engine)
  const models = row && Array.isArray(row.models)
    ? (row.models as Array<{ id?: unknown; name?: unknown; fast?: { note?: unknown } | null } | null>).filter((m): m is { id: string; name?: unknown; fast?: { note?: unknown } | null } => !!m && typeof m.id === 'string' && !!m.id).slice(0, 30).map(m => ({ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id, ...(m.fast && typeof m.fast === 'object' ? { fast: typeof m.fast.note === 'string' && m.fast.note ? { note: m.fast.note.slice(0, 90) } : {} } : {}) }))
    : []
  const current = row && typeof row.currentModel === 'string' && models.some(m => m.id === row.currentModel) ? row.currentModel : undefined
  const level = (x: unknown): x is string => typeof x === 'string' && /^[a-z][a-z-]{1,19}$/.test(x)
  const efforts = row && Array.isArray(row.efforts) ? row.efforts.filter(level).slice(0, 8) : []
  const byModel: Record<string, string[]> = {}
  if (row && row.effortsByModel && typeof row.effortsByModel === 'object') for (const [k, x] of Object.entries(row.effortsByModel as Record<string, unknown>).slice(0, 40)) { const l = Array.isArray(x) ? x.filter(level).slice(0, 8) : []; if (l.length > 1) byModel[k.slice(0, 120)] = l }
  return row && row.status === 'ready' ? { id: v.engine, name: typeof row.name === 'string' && row.name ? row.name : v.engine, ...(models.length > 0 ? { models } : {}), ...(current ? { currentModel: current } : {}), ...(efforts.length > 1 ? { efforts, ...(level(row.currentEffort) ? { currentEffort: row.currentEffort } : {}) } : {}), ...(Object.keys(byModel).length > 0 ? { effortsByModel: byModel } : {}), ...(row.loadingModels === true && models.length === 0 ? { loading: true } : {}) } : undefined
}

/** B15: the chats this view made itself (a new chat, a fork): they are NEW, they follow the default. Every other id is an old chat (its own choice is read back before its word is shown), whether the chat list has loaded or not. */
const madeHere = new Set<string>()
export const isMadeHere = (chatId: string): boolean => madeHere.has(chatId)
export const markMadeHere = (chatId: string): void => { madeHere.add(chatId) }
export const newChatId = (): string => { const id = globalThis.crypto?.randomUUID?.() ?? `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`; madeHere.add(id); return id }

/** R101 UI-1: "How careful should Acira be?" in first-run setup saves the default of every NEW chat (setup action `posture` -> setting `defaultPosture`); a chat's own menu still changes it per chat. */
const savedPosture = (): Posture => { const v = appStore.get().settings.defaultPosture; return v === 'read_only' || v === 'ask_first' || v === 'skip_confirmations' ? v : 'ask_first' }
export const defaultPrefs = (): ChatPrefs => ({ posture: savedPosture(), attachments: [], contextDismissed: false, files: [], draft: '', queued: [] })

export const appStore = createStore<AppState>({
  chatId: newChatId(),
  view: 'chat',
  surface: 'side',
  prefs: {},
  providers: [],
  providersLoaded: false,
  settingsLoaded: false,
  localFound: [],
  settings: {},
  chats: [],
  chatsLoaded: false,
  tabs: [],
  closeToastShown: false,
})

export const useApp = <S,>(selector: (s: AppState) => S): S => useStore(appStore, selector)

export function prefsOf(s: AppState, chatId: string): ChatPrefs {
  return s.prefs[chatId] ?? (madeHere.has(chatId) ? defaultFor(s.settings.defaultPosture) : defaultFor(s.settings.defaultPosture, true))
}
/** The stricter of two postures (Read only is the strictest, Act freely the loosest). */
export const stricterPosture = (a: Posture, b: Posture): Posture => (a === 'read_only' || b === 'read_only' ? 'read_only' : a === 'ask_first' || b === 'ask_first' ? 'ask_first' : 'skip_confirmations')
const DEFAULT: ChatPrefs = defaultPrefs()
// R101 UI-1: one stable default object per saved posture (a selector must not see a new object on every read)
const DEFAULT_BY_POSTURE = new Map<unknown, ChatPrefs>()
/** `existing`: a chat that is already in the list and whose own choice has not been read back yet: never looser than Ask first (B15). */
function defaultFor(posture: unknown, existing = false): ChatPrefs {
  const asked: Posture = posture === 'read_only' || posture === 'ask_first' || posture === 'skip_confirmations' ? posture : DEFAULT.posture
  const known = existing ? stricterPosture(asked, 'ask_first') : asked
  const key = existing ? `x:${known}` : known
  let value = DEFAULT_BY_POSTURE.get(key)
  if (!value) { value = known === DEFAULT.posture ? DEFAULT : { ...DEFAULT, posture: known }; DEFAULT_BY_POSTURE.set(key, value) }
  return value
}

/**
 * B15: the chat's own choice, read back from the core with the chat (`chats.get` care: what its last send was made with), so it survives a restart, a reload, a second window and the move
 * from the side panel to the full page. It fills what this view does not know yet (a choice made here before the answer came wins); a chat whose core has nothing keeps the stricter fallback.
 */
export function seedCare(chatId: string, care: ChatCare | undefined): void {
  appStore.set(s => {
    const cur = s.prefs[chatId]
    if (cur?.cared) return s
    const base = cur ?? { ...defaultPrefs(), posture: prefsOf(s, chatId).posture }
    // an AI that is no longer connected is not taken (the chat then uses the AI the person has as their default, never the first one in the list, which may cost more): the model and level go with it
    const known = !!care?.providerId && (s.providers.length === 0 || s.providers.some(p => p.id === care.providerId) || (care.providerId.startsWith('acp:') && !!s.codingAgent && care.providerId === codingAgentProviderId(s.codingAgent.id)))
    const next: ChatPrefs = { ...base, cared: true, ...(care ? { posture: care.posture } : {}), ...(known && !base.providerId ? { providerId: care!.providerId } : {}), ...(known && care!.modelId && !base.modelId ? { modelId: care!.modelId } : {}), ...(known && care!.effort && !base.effort ? { effort: care!.effort } : {}) }
    return { ...s, prefs: { ...s.prefs, [chatId]: next } }
  })
}

/**
 * B15: an explicit change of how careful, the model or the thinking level (and a fork's start) is written to the CHAT, in the core (`chats.setCare`), so it holds without a send and in every view and after
 * a restart. Fire and forget: a chat the core does not know yet (nothing sent) answers not_found, and then its first send carries the same choice in its run.
 */
export function rememberCare(chatId: string): void {
  const p = prefsOf(appStore.get(), chatId)
  void ipc().invoke('chats.setCare', { chatId, posture: p.posture, ...(p.providerId ? { providerId: p.providerId } : {}), ...(p.modelId ? { modelId: p.modelId } : {}), ...(p.effort ? { effort: p.effort } : {}) }).catch(() => undefined)
}

export function patchPrefs(chatId: string, patch: Partial<ChatPrefs> | ((p: ChatPrefs) => Partial<ChatPrefs>)): void {
  appStore.set(s => {
    const cur = s.prefs[chatId] ?? { ...defaultPrefs(), posture: prefsOf(s, chatId).posture }
    const next = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) }
    return { ...s, prefs: { ...s.prefs, [chatId]: next } }
  })
}

export function openChat(chatId: string): void {
  // Problem 2 (co-founder, 17 Dec): a chat deleted in this view never comes back as the open chat (main sending the view back to its tab's chat, the arrival rule, a finished toast's Open, a notice): its words stay gone
  if (isDeleted(chatId)) return
  leaveAllChats() // UX pass FA (U1-01): arriving at a chat ends the All chats view (rowWords.ts says why)
  appStore.set(s => ({ ...s, chatId, view: 'chat', replayRunId: undefined, replayChatId: undefined, activityRunId: undefined, rulesSheetChatId: undefined, viewHelper: undefined }))
}
/** R101 W-RULES B: the Rules sheet of a chat (composer button, the chat's ... menu, the notice that offers it). Opening it decides nothing: the sheet only sends the person's own Save. */
export function openRulesSheet(chatId: string): void {
  appStore.set(s => ({ ...s, rulesSheetChatId: chatId }))
}
export function closeRulesSheet(): void {
  appStore.set(s => (s.rulesSheetChatId ? { ...s, rulesSheetChatId: undefined } : s))
}
/** R101 W-GLIDE (e): "New chat" is a CUT. The chat on screen is swapped for the empty one in one frame; the Chats column that may open by itself at that arrival (D5) is in its
 *  place in that frame too, instead of sliding in under a composer that had already jumped (it slid the whole new chat 130px sideways, 330ms after the cut). page.css
 *  html[data-chat-cut] switches the page's padding glide off while the swap is drawn, and a column mounted under it keeps data-still (no slide in); a person's own Chats button still slides. */
let chatCutTimer: ReturnType<typeof setTimeout> | undefined
export function markChatCut(): void { if (typeof document === 'undefined') return; const root = document.documentElement; root.dataset.chatCut = ''; if (chatCutTimer) clearTimeout(chatCutTimer); chatCutTimer = setTimeout(() => { delete root.dataset.chatCut; chatCutTimer = undefined }, 160) }
export function newChat(): string {
  markChatCut()
  const id = newChatId()
  openChat(id)
  return id
}
/**
 * 98 D13: Settings has ONE destination, the browser's own Settings › Acira page. Every "Settings ›" link names a section; the browser draws
 * pages, so the section is looked up (settings/pages.ts) and main opens that page (`shell.expand {openSettings: pageId}`, through the
 * browser's settings target, in a new tab if none). The section asked for is kept so the page can scroll to it. No sheet opens over the chat.
 */
export function openSettings(section?: string): void {
  appStore.set(s => ({ ...s, settingsSection: section }))
  // 14.12 clarity (C5): Settings with no section named is Settings › Your AI itself, at the agent's own switch; a section the panel does not know stays on Model, as before
  const page = pageForSection(section) ?? (section ? 'model' : 'yourai')
  void ipc().invoke<{ ok?: boolean } | undefined>('shell.expand', { openSettings: page, ...(section === 'plan' ? { at: 'plan' } : {}) }).then( // PAY2: the plan is not the first section of its page; a shell that does not know `at` opens the page as before
    out => { if (out && out.ok === false) showToast(tr("pn.state.app.settingsCouldNotBeOpened")) },
    () => showToast(tr("pn.state.app.settingsCouldNotBeOpened")),
  )
}

/** What the shell sends after the shield-menu picker ran: the same rule-shaped pick as Settings > Rules "Pick an element". */
export interface ShieldTarget {
  origin: string
  role: string
  name: string
  urlPath?: string
  /** NG-2 / S2 (RU-2): the stable attributes the picker found (id when not generated, form-control name, test id, aria-label): what makes an unlabeled icon button pickable. */
  attrs?: { id?: string; nameAttr?: string; testId?: string; ariaLabel?: string; formAction?: string; hrefTarget?: string; fieldSet?: string }
  /** NG-2: false = nothing but the role identifies it, so Rules refuses to save it (it would match every element of that role). */
  identifiable?: boolean
}

const ATTR_KEYS = ['id', 'nameAttr', 'testId', 'ariaLabel'] as const
// W-GAPS-C (8.2 / N13): what the control did when it was picked (form action / link target as origin + path, the form's field set); carried to the rule unchanged so an Allow stays bound to it
const BINDING_KEYS = ['formAction', 'hrefTarget', 'fieldSet'] as const

/** Validates a shell `target` push; null for anything that is not a usable pick (the shell already normalised it, this is the renderer's own check). */
export function shieldTargetOf(raw: unknown): ShieldTarget | null {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as Record<string, unknown>
  if (typeof t.origin !== 'string' || !/^https?:\/\//i.test(t.origin)) return null
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
  const role = text(t.role, 40)
  const name = text(t.name, 120)
  const urlPath = typeof t.urlPath === 'string' && t.urlPath.startsWith('/') ? t.urlPath.slice(0, 200) : undefined
  const rawAttrs = t.attrs && typeof t.attrs === 'object' ? (t.attrs as Record<string, unknown>) : {}
  const attrs: NonNullable<ShieldTarget['attrs']> = {}
  for (const key of ATTR_KEYS) {
    const v = rawAttrs[key]
    if (typeof v === 'string' && v.trim()) attrs[key] = v.trim().slice(0, 120)
  }
  const hasStable = Object.keys(attrs).length > 0
  for (const key of BINDING_KEYS) {
    const v = rawAttrs[key]
    if (typeof v === 'string' && v.trim()) attrs[key] = v.trim().slice(0, 300)
  }
  const hasAttrs = Object.keys(attrs).length > 0
  if (!role && !name && !urlPath && !hasAttrs) return null
  // the shell says whether anything but the role identifies the element; without its word it is judged from what arrived
  const identifiable = typeof t.identifiable === 'boolean' ? t.identifiable : Boolean(name.trim() || urlPath || hasStable)
  return { origin: t.origin, role: role || 'generic', name, ...(urlPath ? { urlPath } : {}), ...(hasAttrs ? { attrs } : {}), ...(identifiable ? {} : { identifiable: false }) }
}

/** Rules > Elements with the picked element ready to be saved as Ask / Block. The pick is shown on the browser's Settings › Acira › Rules
 *  page (98 D12: main delivers it to that page once it shows); a pick that reaches any other surface asks main to open that page. */
export function offerShieldTarget(raw: unknown): boolean {
  const target = shieldTargetOf(raw)
  if (!target) return false
  appStore.set(s => ({ ...s, shieldTarget: target }))
  const s = appStore.get()
  if (s.surface !== 'settings' || pageForSection(s.surfaceSection) !== 'rules') openSettings('rules')
  return true
}
export function clearShieldTarget(): void {
  appStore.set(s => (s.shieldTarget ? { ...s, shieldTarget: undefined } : s))
}
export function closeSettings(): void {
  appStore.set(s => ({ ...s, view: 'chat', settingsSection: undefined }))
}
export function openActivity(runId: string): void {
  appStore.set(s => ({ ...s, activityRunId: runId }))
}
export function closeActivity(): void {
  appStore.set(s => ({ ...s, activityRunId: undefined }))
}
/** Activity for a chat that may not be loaded yet (Chats popover): load its ledger events, then open its latest run. */
export async function openActivityForChat(chatId: string): Promise<boolean> {
  let runs = runsOfChat(runsStore.get(), chatId)
  if (runs.length === 0) {
    const n = normalizeSnapshot(await ipc().invoke<unknown>('chats.get', { chatId }).catch(() => null))
    if (n) ingestEvents(n.snapshot.events)
    runs = runsOfChat(runsStore.get(), chatId)
  }
  const latest = runs.at(-1)
  if (!latest) return false
  openActivity(latest.runId)
  return true
}

export function openReplay(runId: string): void {
  appStore.set(s => ({ ...s, replayRunId: runId, replayChatId: s.chatId }))
}
export function closeReplay(): void {
  appStore.set(s => ({ ...s, replayRunId: undefined, replayChatId: undefined }))
}
/** PAR-U3: open one helper's read-only transcript. Called only from a person's click (a helper's row, the "View" of its question). */
export function openHelper(runId: string, workerId: string): void {
  appStore.set(s => ({ ...s, viewHelper: { runId, workerId, chatId: s.chatId } }))
}
export function closeHelper(): void {
  appStore.set(s => (s.viewHelper ? { ...s, viewHelper: undefined } : s))
}

let toastSeq = 0
/** How long a toast with a button stays (Undo, Open Model settings): what it undoes waits as long (REVIEW H10). */
export const TOAST_ACTION_MS = 14000
export function showToast(text: string, action?: Toast['action'], forChats?: readonly string[]): void {
  const id = ++toastSeq
  appStore.set(s => ({ ...s, toast: { id, text, action, ...(forChats ? { forChats } : {}) } }))
  setTimeout(() => appStore.set(s => (s.toast?.id === id ? { ...s, toast: undefined } : s)), action ? TOAST_ACTION_MS : 7000) // a toast with a button (Undo, Open Model settings) gets time to be read and used
}

// ---- loaders -----------------------------------------------------------------------------------------------

/** Whether the person's chosen coding agent can run a task. The core answers at once when none was chosen (it probes no CLI then). Never rejects. */
async function fetchCodingAgent(): Promise<CodingAgentInfo | undefined> {
  try { return readyCodingAgent(await ipc().invoke<unknown>('acp.status', { quick: true })) } catch { return undefined }
}

/** MODEL-MENU2: reads the chosen coding agent's status again (the cheap read): the menu follows while its models are still coming. Never rejects. */
export function refreshCodingAgent(): Promise<void> {
  return fetchCodingAgent().then(applyCodingAgent)
}

/** The state after the person chose / set up / checked a coding agent in Settings (the full `acp.status` view, or the quick one). */
export function setCodingAgentFrom(raw: unknown): void {
  applyCodingAgent(readyCodingAgent(raw))
}

function applyCodingAgent(next: CodingAgentInfo | undefined): void {
  appStore.set(s => (s.codingAgent?.id === next?.id && s.codingAgent?.name === next?.name && JSON.stringify(s.codingAgent?.models ?? []) === JSON.stringify(next?.models ?? []) && s.codingAgent?.currentModel === next?.currentModel && JSON.stringify([s.codingAgent?.efforts, s.codingAgent?.currentEffort, s.codingAgent?.effortsByModel, s.codingAgent?.loading]) === JSON.stringify([next?.efforts, next?.currentEffort, next?.effortsByModel, next?.loading]) ? s : { ...s, codingAgent: next }))
}

/** How long the first paint waits for a CLI probe when there is no provider (a chosen coding agent is then the only way to start a task). */
const CODING_AGENT_WAIT_MS = 6000

export async function loadProviders(): Promise<ProviderInfo[]> {
  const coding = fetchCodingAgent()
  try {
    const raw = await ipc().invoke<unknown>('providers.list')
    const providers = (Array.isArray(raw) ? raw : []).map(normalizeProvider).filter((p): p is ProviderInfo => !!p)
    // With a provider the panel is usable at once and the coding agent is filled in when it answers; without one it decides whether this is a first run, so wait for it (bounded).
    let codingAgent: CodingAgentInfo | undefined
    let known = false
    if (providers.length === 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const slow = new Promise<'slow'>(resolve => { timer = setTimeout(() => resolve('slow'), CODING_AGENT_WAIT_MS) })
      const first = await Promise.race([coding, slow])
      if (timer) clearTimeout(timer)
      if (first !== 'slow') { codingAgent = first; known = true }
    }
    appStore.set(s => {
      const had = s.providers.some(p => p.kind === 'acira')
      const has = providers.some(p => p.kind === 'acira')
      return { ...s, providers, providersLoaded: true, ...(known ? { codingAgent } : {}), includedAiLost: has ? false : had ? true : s.includedAiLost }
    })
    if (!known) void coding.then(applyCodingAgent)
    return providers
  } catch {
    appStore.set(s => ({ ...s, providersLoaded: true }))
    void coding.then(applyCodingAgent)
    return []
  }
}

/** Settings the panel reads. Main's settings.get takes one key and returns its value. The Behaviour rows (audit 99 SET-1, features/behaviour/keys.ts) ride along: every agent view has them in `settings`, read through useBehaviour(). */
const SETTING_KEYS = ['defaultProviderId', 'investigator', 'localOnly', 'onboardingDone', 'coachSeen', 'maxRunCostUsd', 'dailyCostCapUsd', 'modelChain.actor', 'helperProviderId', 'defaultPosture', 'recordingEnabled', 'recordingExcludedSites', 'recordingPromptSnoozeUntil', 'recordingPromptDeclines', 'agentSetupChoice', 'defaultEffort', 'modelEfforts', ...BEHAVIOUR_KEYS] as const

export async function loadSettings(): Promise<void> {
  installBehaviourSync()
  const entries = await Promise.all(SETTING_KEYS.map(async key => {
    try { return [key, await ipc().invoke<unknown>('settings.get', { key })] as const } catch { return [key, undefined] as const }
  }))
  const settings: Record<string, unknown> = {}
  for (const [k, v] of entries) if (v !== undefined && v !== null) settings[k] = v
  hydrateGuide(settings)
  appStore.set(s => ({ ...s, settingsLoaded: true, settings: { ...s.settings, ...settings } }))
}

export async function saveSetting(key: string, value: unknown): Promise<void> {
  appStore.set(s => ({ ...s, settings: { ...s.settings, [key]: value } }))
  if (isBehaviourKey(key)) announceBehaviour(key, value)
  await ipc().invoke('settings.set', { key, value }).catch(() => undefined)
}

// ---- Behaviour rows, shared between agent views (B8, audit 99 SET-1) ---------------------------------------------------
// The side panel, a chat page and the Settings page are different views of the same origin. A row flipped in one is announced to the others
// on a BroadcastChannel, so they follow at once (the main process always reads the stored value at the moment of each decision, so it needs no news).
interface BehaviourNote { key: string; value: unknown }
let behaviourChannel: BroadcastChannel | null | undefined

function behaviourLine(): BroadcastChannel | null {
  if (behaviourChannel !== undefined) return behaviourChannel
  try {
    behaviourChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('acira-behaviour') : null
    ;(behaviourChannel as (BroadcastChannel & { unref?: () => void }) | null)?.unref?.()
  } catch { behaviourChannel = null }
  return behaviourChannel
}

function announceBehaviour(key: string, value: unknown): void {
  try { behaviourLine()?.postMessage({ key, value } satisfies BehaviourNote) } catch { /* no other view to tell */ }
}

let behaviourSynced = false
/** Once per view: apply what the other views announce. A note is checked against the row (an unknown key or a value the row does not offer is ignored). */
export function installBehaviourSync(): void {
  if (behaviourSynced) return
  behaviourSynced = true
  const line = behaviourLine()
  if (!line) return
  line.onmessage = (event: MessageEvent<BehaviourNote>) => {
    const note = event.data
    if (!note || typeof note.key !== 'string' || !isBehaviourKey(note.key)) return
    const value = note.value === null || note.value === undefined ? undefined : normalizeBehaviour(note.key, note.value)
    appStore.set(s => {
      const settings = { ...s.settings }
      if (value === undefined) delete settings[note.key]; else settings[note.key] = value
      return { ...s, settings }
    })
  }
}

let chatsAsked = 0
let chatsApplied = 0
async function readChats(): Promise<void> {
  const mine = ++chatsAsked
  try {
    const raw = await ipc().invoke<unknown>('chats.list')
    const chats = (Array.isArray(raw) ? raw : []).map(normalizeChat).filter((c): c is ChatSummary => !!c)
    // a request that hung and answers after a newer one already did (the next request goes out after CHATS_HUNG_MS) is an older read: it never replaces the newer list
    if (mine < chatsApplied) return
    chatsApplied = mine
    appStore.set(s => ({ ...s, chats, chatsLoaded: true }))
  } catch { appStore.set(s => (s.chatsLoaded ? s : { ...s, chatsLoaded: true })) /* offline: the empty state, not a skeleton for ever */ }
}

/**
 * LIST1 (profiles live64-stall-stop / -edit): one change (a run ends, a chat is renamed or deleted) reaches the panel as several triggers a few milliseconds apart (the run's end, the browser's "chats changed", the
 * answer of the rename itself), and each used to be its own request for the whole list, all at once. Now one request is on its way at a time; callers that arrive meanwhile share ONE more request sent after it
 * (the one on its way may have been read before their change). The answers cannot arrive out of order, so the list on screen is never an older read than the one before it. Nothing waits: the first caller's
 * request goes out at once. Every caller's promise settles when a list read after its call is in.
 */
const CHATS_HUNG_MS = 10_000 // a request that never answers (the main process is gone) does not hold the next one back for ever
let chatsRunning: Promise<void> | undefined
let chatsAgain: Promise<void> | undefined
const sendChats = (): Promise<void> => {
  const mine = readChats()
  chatsRunning = mine
  void mine.then(() => { if (chatsRunning === mine) chatsRunning = undefined })
  return mine
}
export function loadChats(): Promise<void> {
  if (!chatsRunning) return sendChats()
  if (chatsAgain) return chatsAgain
  let hung: ReturnType<typeof setTimeout> | undefined
  const again = Promise.race([chatsRunning, new Promise<void>(r => { hung = setTimeout(r, CHATS_HUNG_MS) })]).then(() => { clearTimeout(hung); chatsAgain = undefined; return sendChats() })
  chatsAgain = again
  return again
}

/** FOLLOW2: the latest committed address main told us per tab, and when (an epoch), so a tabs.list read that was already in flight cannot put an older address back. */
let addressEpoch = 0
const toldAddress = new Map<string, { url: string; title: string; epoch: number }>()

const withoutHash = (url: string) => url.split('#')[0]!

/**
 * FOLLOW2 (founder: the line kept naming the first site after the agent moved the SAME tab to a second one): main pushes the committed address and the settled title of every tab the agent
 * holds (`tab-address`, from the page's own did-navigate / page-title-updated). The tab list is patched in place, so "Working on <site>" is derived from the working tab's CURRENT address,
 * not from a snapshot taken when the tab became the working tab. A same-document change (#hash) or an identical address changes nothing (no new list, no render). Only the tab it names changes:
 * a move in any other tab leaves the working tab's line alone.
 */
export function applyTabAddress(tabId: string, url: string, title: string): void {
  if (!tabId || typeof url !== 'string') return
  toldAddress.set(tabId, { url, title, epoch: ++addressEpoch })
  if (toldAddress.size > 64) { const oldest = [...toldAddress.entries()].sort((a, b) => a[1].epoch - b[1].epoch)[0]; if (oldest) toldAddress.delete(oldest[0]) }
  const cur = appStore.get().tabs.find(t => t.tabId === tabId)
  if (!cur) return
  const nextTitle = title || cur.title
  if (withoutHash(cur.url ?? '') === withoutHash(url) && cur.title === nextTitle) return
  appStore.set(s => ({ ...s, tabs: s.tabs.map(t => (t.tabId === tabId ? { ...t, url, title: nextTitle } : t)) }))
}

export function resetTabAddressesForTests(): void { toldAddress.clear(); addressEpoch = 0 }

export async function refreshTabs(): Promise<void> {
  try {
    const started = addressEpoch
    const tabs = (await ipc().invoke<TabsListItem[]>('tabs.list')) ?? []
    // an address pushed while this read was in flight is newer than the read: it wins
    const fresh = tabs.map(t => { const told = toldAddress.get(t.tabId); return told && told.epoch > started ? { ...t, url: told.url, title: told.title || t.title } : t })
    appStore.set(s => ({ ...s, tabs: fresh }))
  } catch { /* no bridge */ }
}

export async function detectLocalProviders(): Promise<LocalProviderFound[]> {
  try {
    const localFound = (await ipc().invoke<LocalProviderFound[]>('providers.detectLocal')) ?? []
    appStore.set(s => ({ ...s, localFound }))
    return localFound
  } catch {
    return []
  }
}

let tabMemo: { tabs: AppState['tabs']; ctx: AppState['pageContext']; out: TabsListItem | undefined } | undefined

/** The tab "this page" means: the page the shell reports, else the visible unclaimed tab. Memoized: selectors need a stable reference. */
export function activeTab(s: AppState): TabsListItem | undefined {
  if (tabMemo && tabMemo.tabs === s.tabs && tabMemo.ctx === s.pageContext) return tabMemo.out
  const c = s.pageContext
  let out: TabsListItem | undefined
  if (c?.tabId) {
    const known = s.tabs.find(t => t.tabId === c.tabId)
    out = known ? { ...known, url: c.url || known.url, title: c.title || known.title } : { tabId: c.tabId, profileId: '', url: c.url, title: c.title, visible: true, active: true }
  } else {
    out = s.tabs.find(t => t.active) ?? s.tabs.find(t => t.visible && !t.claim)
  }
  tabMemo = { tabs: s.tabs, ctx: s.pageContext, out }
  return out
}

/** POLISH: the page in front is a tab Acira opened for ANOTHER chat (its run ended and left the tab in front). It is never offered as the context chip of this chat and never attached by "attachActive": the
 *  person can still attach any tab by hand (@), and a page they opened or navigated themselves is not marked (main marks only tabs a run opened). */
export function frontTabIsAgentLeftover(s: AppState, chatId: string): boolean {
  const t = activeTab(s)
  return !!t?.openedByChat && t.openedByChat !== chatId
}

export function siteOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return undefined
  }
}

/** A model the person can start a task with: a connected provider, or a coding agent they chose that is ready (ACP-1). */
export function hasModel(s: AppState): boolean {
  return s.providers.length > 0 || !!s.codingAgent
}

/** Whether this chat's next task goes to the person's coding agent: one is ready and they have not picked one of their providers in this chat's model chip. */
export function usesCodingAgent(s: AppState, chatId: string): boolean {
  if (!s.codingAgent) return false
  const pid = prefsOf(s, chatId).providerId
  return pid === undefined || pid.startsWith('acp:')
}

export function selectedProvider(s: AppState, chatId: string): ProviderInfo | undefined {
  const pid = prefsOf(s, chatId).providerId ?? (s.settings.defaultProviderId as string | undefined)
  // an AI the chat chose that is gone: the person's own default, then the first (B15: never silently a different, dearer one first)
  return s.providers.find(p => p.id === pid) ?? s.providers.find(p => p.id === s.settings.defaultProviderId) ?? s.providers[0]
}
