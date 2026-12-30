// SPDX-License-Identifier: AGPL-3.0-only
// MDL-1 (audit 99): which model a chat uses and how a person reads it. The chip, the Model page and the first-run card share these words, so a model is called the
// same thing everywhere ("Claude Sonnet 5.5", "qwen3 8b · this computer").
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import type { ProviderInfo } from '../../ipc/types'
import { normalizeProvider } from '../../ipc/normalize'
import { appStore, codingAgentProviderId, loadProviders, patchPrefs, prefsOf, rememberCare, saveSetting, selectedProvider, setCodingAgentFrom, showToast, usesCodingAgent, type AppState } from '../../state/app'
import { runsOfChat, runsStore, type RunView } from '../../state/runs'
import { isIncludedAi, PROVIDER_TEMPLATES, providerName, templateOf } from './providerTemplates'
// R101 UI-14: the rules and words of "which model" live in ONE module the New Tab box's controls row reads too (src/features/agent-choice/names.ts); the panel keeps its store and its IPC.
import { chipLabel as chipLabelOf, connectionTitle as connectionTitleOf, looksRaw, oneRowPerModel, prettyModel as prettyModelOf, readEfforts, sameModel, shortModelName, type ConnectionFacts, type ModelChoice, type ModelChoices } from '@browser/features/agent-choice/names'

import { tr } from '../../ui/tr'
import { effortKey, LEVEL_IDS, pickForModel, type MenuModel } from '@browser/features/agent-choice/menu'

export type { ModelChoice, ModelChoices }
export { looksRaw, oneRowPerModel, sameModel, shortModelName }
export const prettyModel = (id: string): string => prettyModelOf(id)
const factsOf = (p: ProviderInfo): ConnectionFacts => ({ kind: p.kind, label: p.label, local: p.local, subscriptionName: p.subscription?.name, presetName: p.presetName })

// ---- the model list of one provider (cached; the chip and the page read the same list) ----------------------------------------------

const TTL_MS = 5 * 60_000
const cache = new Map<string, { at: number; value: ModelChoices }>()
const inflight = new Map<string, Promise<ModelChoices>>()

/** What the panel shows when the list cannot be read: the model in use, named. */
const fallbackChoices = (p: ProviderInfo): ModelChoices => ({ providerId: p.id, current: p.model, models: [{ id: p.model, name: prettyModel(p.model) }], source: 'saved' })

function normalise(p: ProviderInfo, raw: unknown): ModelChoices {
  if (Array.isArray(raw)) {
    const ids = [p.model, ...raw.filter((x): x is string => typeof x === 'string')].filter((m, i, all) => m && all.indexOf(m) === i)
    return { providerId: p.id, current: p.model, models: oneRowPerModel(ids.map(id => ({ id, name: prettyModel(id) })), p.model), source: 'live' }
  }
  const r = raw as Partial<ModelChoices> | undefined
  if (!r || !Array.isArray(r.models)) return fallbackChoices(p)
  const models = r.models.filter((m): m is ModelChoice => !!m && typeof m.id === 'string' && !!m.id).map(m => ({ id: m.id, name: typeof m.name === 'string' && m.name && !looksRaw(m.name) ? m.name : prettyModel(m.id), ...readEfforts(m) }))
  if (!models.some(m => m.id === p.model) && p.model) models.unshift({ id: p.model, name: prettyModel(p.model) })
  return { providerId: p.id, current: p.model, models: oneRowPerModel(models, p.model), source: r.source ?? 'live' }
}

export function cachedChoices(providerId: string): ModelChoices | undefined {
  return cache.get(providerId)?.value
}

export function loadChoices(p: ProviderInfo, force = false): Promise<ModelChoices> {
  const hit = cache.get(p.id)
  if (!force && hit && Date.now() - hit.at < TTL_MS && hit.value.current === p.model) return Promise.resolve(hit.value)
  const running = inflight.get(p.id)
  if (running) return running
  // the included AI has exactly one model ("Acira Auto"): nothing to list
  const job = (isIncludedAi(p.kind)
    ? Promise.resolve<ModelChoices>({ providerId: p.id, current: p.model, models: [{ id: p.model, name: tr("pn.model.ModelChip.aciraAuto") }], source: 'fixed' })
    : ipc().invoke<unknown>('providers.models', { providerId: p.id, choices: true }).then(raw => normalise(p, raw), () => fallbackChoices(p)))
    .then(value => { cache.set(p.id, { at: Date.now(), value }); return value })
    .finally(() => { inflight.delete(p.id) })
  inflight.set(p.id, job)
  return job
}

export function forgetChoices(providerId?: string): void {
  if (providerId) cache.delete(providerId)
  else cache.clear()
}

/** Audit 99 D10: the list of connected AIs, read again (a provider saved in Settings, another tab, since this page loaded). Only a real list replaces the one in the panel, and only when it
 *  differs; unlike loadProviders it does not ask the coding agent anything, so it is cheap enough to run whenever the switcher opens. */
export async function refreshProviderList(): Promise<void> {
  // FIX-MENU: the default choice (AI, level, Fast) and the remembered levels are settings another surface may have changed since this page loaded
  try {
    const got = await Promise.all(['defaultProviderId', 'defaultEffort', 'modelEfforts'].map(async key => [key, await ipc().invoke<unknown>('settings.get', { key })] as const))
    const changed = got.filter(([key, value]) => value !== undefined && value !== null && JSON.stringify(value) !== JSON.stringify(appStore.get().settings[key]))
    if (changed.length) appStore.set(s => ({ ...s, settings: { ...s.settings, ...Object.fromEntries(changed) } }))
  } catch { /* the settings in the panel stay as they are */ }
  try {
    const raw = await ipc().invoke<unknown>('providers.list')
    if (!Array.isArray(raw)) return
    const next = raw.map(normalizeProvider).filter((p): p is ProviderInfo => !!p)
    if (JSON.stringify(next) === JSON.stringify(appStore.get().providers)) return
    appStore.set(s => ({ ...s, providers: next, providersLoaded: true }))
  } catch { /* the list in the panel stays as it is */ }
}

/** A provider's model list, filled in as it arrives. `models` is never empty once the provider is known. */
export function useModelChoices(p: ProviderInfo | undefined, enabled = true): ModelChoices | undefined {
  const [value, setValue] = useState<ModelChoices | undefined>(() => (p ? cachedChoices(p.id) : undefined))
  useEffect(() => {
    if (!p || !enabled) return
    let live = true
    setValue(cachedChoices(p.id) ?? fallbackChoices(p))
    void loadChoices(p).then(v => { if (live) setValue(v) })
    return () => { live = false }
  }, [p?.id, p?.model, enabled])
  return value
}

// ---- which model this chat uses -------------------------------------------------------------------------------------------------

export interface ChosenModel {
  kind: 'none' | 'provider' | 'agent'
  provider?: ProviderInfo
  /** The model id the next message goes out with. */
  modelId?: string
  agent?: { id: string; name: string; models?: ModelChoice[] }
  /** The words in the chip: the model's name, "· this computer" for a local one. */
  label: string
  /** MODEL-MENU: the "Thinking" level the person picked for this chat's model (absent: the model's own). */
  effort?: string
}

export function nameOfModel(p: ProviderInfo, id: string): string {
  return cachedChoices(p.id)?.models.find(m => m.id === id || m.aliases?.includes(id))?.name ?? (isIncludedAi(p.kind) ? tr("pn.model.ModelChip.aciraAuto") : prettyModel(id))
}

export function chosenModel(s: AppState, chatId: string): ChosenModel {
  const prefs = prefsOf(s, chatId)
  if (usesCodingAgent(s, chatId) && s.codingAgent) {
    const a = s.codingAgent
    const picked = prefs.modelId ? a.models?.find(m => m.id === prefs.modelId) : undefined
    // R101 W-ACP (founder W7): the chip names the model the agent really runs on ("Claude Code · Sonnet 4.6"), the person's pick or else the agent's own current one; only a pick is ever sent
    const shown = picked ?? (a.currentModel ? a.models?.find(m => m.id === a.currentModel) : undefined)
    return { kind: 'agent', agent: a, ...(picked ? { modelId: picked.id } : {}), ...(prefs.effort ? { effort: prefs.effort } : {}), label: shown ? `${a.name} · ${shown.name}` : a.name }
  }
  const provider = selectedProvider(s, chatId)
  if (!provider) return { kind: 'none', label: tr("pn.model.modelChoice.connectAnAi") }
  // a model picked for another provider never carries over: the pick belongs to the provider it was made for
  const modelId = prefs.modelId && prefs.providerId === provider.id ? prefs.modelId : provider.model
  const name = nameOfModel(provider, modelId)
  // FIX-MENU: a chat that picked nothing (no AI of its own) starts with the whole stored default, level and Fast included; any pick made in the chat (even "its own level") is that chat's whole choice
  const effort = prefs.providerId === provider.id ? prefs.effort : prefs.providerId === undefined ? storedDefaultEffort(s, provider) : undefined
  return { kind: 'provider', provider, modelId, ...(effort ? { effort } : {}), label: chipLabel(provider, name) }
}

/** A model as the ledger names it ("openai-compatible/qa-model", a connected provider's id, "anthropic/claude-sonnet-5-5") in the words the person uses elsewhere: the AI they named,
 *  then the model ("Ollama on my PC · Qwen3 8B"). Never a provider kind or a raw id when something better is known (UX pass FC, U1-12, U3-27). */
export function plainModelName(raw: string): string {
  const id = (raw ?? '').trim()
  if (!id) return ''
  const providers = appStore.get().providers
  const byId = providers.find(p => p.id === id)
  if (byId) return chipLabel(byId, nameOfModel(byId, byId.model))
  const m = /^([a-z0-9_-]+)\/(.+)$/i.exec(id)
  if (!m) return prettyModel(id)
  const kind = m[1]!.toLowerCase()
  const model = m[2]!
  const hit = providers.find(p => p.kind === kind && sameModel(p.model, model))
  if (hit) return chipLabel(hit, nameOfModel(hit, model))
  if (kind === 'acira') return tr("pn.model.modelChoice.aciraAi")
  const known = kind === 'acira' || PROVIDER_TEMPLATES.some(t => t.kind === kind)
  const name = kind === 'acira' ? tr("pn.model.modelChoice.aciraAi") : known ? templateOf(kind as ProviderInfo['kind']).name : kind
  const nice = prettyModel(model)
  // a hosted model's own name says whose it is ("GPT-5.4 mini"); a model on this computer and a raw id need the AI's name beside it
  const local = known && kind !== 'acira' && !!templateOf(kind as ProviderInfo['kind']).local
  return !known ? id : nice.toLowerCase().includes(name.toLowerCase()) ? nice : looksRaw(nice) ? name : local ? `${name} · ${nice}` : nice
}

// ---- "Model changed to X" ----------------------------------------------------------------------------------------------------------
// the founder, 26 Dec 2026: "sometimes ... it gives like an error which says the model has changed and glitch, and then it continues". The line used to follow what the chat works out as its AI, so settings that
// arrived after the chat, or a coding agent's status that was late for a moment, wrote it with nobody having changed anything. It is written in two places only: the person's own pick, and a message that goes
// to another AI than the one before it from this view. What is not known is never a change.

/** The AI a chat is on: its connection or coding agent, and the model ('' = not known yet, e.g. an agent that has not said which one it runs on). */
export interface ChatAi { who: string; model: string }

export function aiOf(s: AppState, chatId: string): ChatAi | undefined {
  const c = chosenModel(s, chatId)
  if (c.kind === 'none') return undefined
  return c.kind === 'agent' ? { who: `a:${c.agent!.id}`, model: c.modelId ?? s.codingAgent?.currentModel ?? '' } : { who: `p:${c.provider!.id}`, model: c.modelId ?? '' }
}
const sameAi = (a: ChatAi, b: ChatAi): boolean => a.who === b.who && (!a.model || !b.model || sameModel(a.model, b.model))

/** A coding agent's own name for a run ("Claude Code · Opus 5.5 · high · fast") without the thinking level and Fast: those are not another AI. */
export function agentRan(raw: string): { agent: string; model: string } {
  const [agent = '', ...rest] = raw.split(' · ').map(x => x.trim()).filter(Boolean)
  while (rest.length > 0 && (rest.at(-1) === 'fast' || (LEVEL_IDS as readonly string[]).includes(rest.at(-1)!))) rest.pop()
  return { agent, model: rest.join(' · ') }
}

/** The last answer really came from this AI, as its receipt says (a pick of the very model that just answered is no change). */
function answeredWith(run: RunView, s: AppState, ai: ChatAi): boolean {
  const raw = run.receipt?.leaves?.model.provider?.trim()
  if (!raw) return false
  if (ai.who.startsWith('a:')) {
    const ran = agentRan(raw), agent = s.codingAgent
    return !!agent && !!ran.model && ran.agent === agent.name && ran.model === agent.models?.find(m => m.id === ai.model)?.name
  }
  const p = s.providers.find(x => `p:${x.id}` === ai.who), m = /^([a-z0-9_-]+)\/(.+)$/i.exec(raw)
  return !!p && !!m && p.kind === m[1]!.toLowerCase() && !!ai.model && sameModel(m[2]!, ai.model)
}

/** What each chat's last message from this view went out with, and the run that was the latest then. In memory. */
const wentWith = new Map<string, ChatAi & { after?: string }>()

/** The line under the latest turn, when the chat is on another AI than `was`. One line only: another pick rewrites its words, and the AI that answered picked again takes it away. */
function tellChange(chatId: string, was: ChatAi | undefined): void {
  const s = appStore.get(), now = aiOf(s, chatId), run = runsOfChat(runsStore.get(), chatId).at(-1)
  if (!now || !run) return
  const all = prefsOf(s, chatId).modelNotices ?? [], here = all.find(n => n.runId === run.runId), from = here?.from ?? was
  if (sameAi(from ?? now, now) || answeredWith(run, s, now)) { if (here) patchPrefs(chatId, { modelNotices: all.filter(n => n !== here) }); return }
  const label = chosenModel(s, chatId).label
  if (here?.label === label) return
  patchPrefs(chatId, { modelNotices: [...all.filter(n => n !== here), { id: here?.id ?? `mn-${Date.now().toString(36)}`, label, runId: run.runId, from: from! }] })
}

/** The person's own pick: told at once. After a message that has no task yet the line would stand above that message, so it waits for the next one (noteSentWith). */
function picked(chatId: string, change: () => void): void {
  const was = aiOf(appStore.get(), chatId)
  change()
  const sent = wentWith.get(chatId), latest = runsOfChat(runsStore.get(), chatId).at(-1)?.runId
  if (!sent || sent.after !== latest) tellChange(chatId, was)
}

/** A message is about to go out as a new turn: when it goes to another AI than the last one from this view did, the line is there before the message is. */
export function noteSentWith(chatId: string): void {
  const now = aiOf(appStore.get(), chatId)
  if (!now) return
  tellChange(chatId, wentWith.get(chatId))
  const after = runsOfChat(runsStore.get(), chatId).at(-1)?.runId
  wentWith.set(chatId, { ...now, ...(after ? { after } : {}) })
}

/** Choose a model for THIS chat only (between runs): the provider and the model together. */
export function pickModel(chatId: string, provider: ProviderInfo, modelId: string, effort?: string): void {
  picked(chatId, () => patchPrefs(chatId, { providerId: provider.id, modelId: sameModel(modelId, provider.model) ? undefined : modelId, effort }))
  rememberCare(chatId) // B15: kept with the chat
}

/** FIX-MENU: the level and Fast switch stored with the default choice, when they were stored for this connection's saved model (else none: the model's own).
 *  PICK: every pick is saved at once as the default of its connection, so a connection that is not the default one still has its own: the last pick made for the model it is saved on. */
export function storedDefaultEffort(s: AppState, provider: { id: string; model: string }): string | undefined {
  const d = s.settings.defaultEffort as { providerId?: unknown; model?: unknown; effort?: unknown } | null | undefined
  if (d && typeof d === 'object' && d.providerId === provider.id && typeof d.model === 'string' && sameModel(d.model, provider.model)) return typeof d.effort === 'string' && d.effort ? d.effort : undefined
  return rememberedPick(s, provider.id, provider.model) || undefined
}

/** FIX-MENU: the last pick made for one model ('' = its own level, chosen on purpose); undefined when none was made. */
export function rememberedPick(s: AppState, providerId: string, modelId: string): string | undefined {
  const m = s.settings.modelEfforts as Record<string, unknown> | null | undefined
  const v = m && typeof m === 'object' ? m[effortKey(providerId, modelId)] : undefined
  return typeof v === 'string' ? v : undefined
}

/** FIX-MENU: remember the pick made for one model (the newest last; the 60 latest are kept). Every place that opens a model menu reads this. */
export function rememberEffort(providerId: string, modelId: string, pick: string | undefined): void {
  if (!providerId || !modelId) return
  const cur = appStore.get().settings.modelEfforts
  const key = effortKey(providerId, modelId)
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries(cur && typeof cur === 'object' ? cur as Record<string, unknown> : {})) if (k !== key && typeof v === 'string') next[k] = v
  next[key] = pick ?? ''
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete next[k]
  void saveSetting('modelEfforts', next)
}

/** FIX-MENU: what picking `modelId` of AI `providerId` starts with in a chat: the pick remembered for it, else the default's when this is the default model, else the one the chat had (kept only when the new model takes it). */
export function pickOnModel(s: AppState, providerId: string, modelId: string, next: MenuModel | undefined, carried?: string): string | undefined {
  const provider = s.providers.find(p => p.id === providerId)
  const defId = (s.settings.defaultProviderId as string | undefined) ?? s.providers[0]?.id
  const isDefault = !!provider && defId === provider.id && sameModel(modelId, provider.model)
  const remembered = rememberedPick(s, providerId, modelId)
  return pickForModel(next, { ...(remembered !== undefined ? { remembered } : {}), ...(isDefault ? { defaultPick: storedDefaultEffort(s, provider) ?? '' } : {}), ...(carried !== undefined ? { carried } : {}) })
}

/** A coding agent chosen with "Use it" runs every new chat: the core's engine wins over the default connection. So the controls that make a connection of the person's own "the AI for new chats" end it too
 *  (the very step the Default choice on the Model page takes: `acp.select` with no agent). The default is already saved when this runs; if the step fails, Settings > Model offers it again. */
async function leaveCodingAgent(): Promise<void> {
  if (!appStore.get().codingAgent) return
  try { setCodingAgentFrom(await ipc().invoke<unknown>('acp.select', { id: '' })) } catch { /* the default stays saved; the Model page has the same step */ }
}

/** PICK: what the person just picked in the model menu (the connection, its model, the Thinking level, the Fast switch) is also the default of every new chat, at once: the connection and its model (the same two things
 *  Settings > Model edits), the level and the Fast switch. No separate "Use for new chats" step. `leaveAgent`: the person chose THIS connection (a pick of another AI, the "Use for new chats" button), so a coding agent
 *  that was running new chats stops doing so; a model or level changed inside a chat already on a connection leaves the agent alone. */
export async function makeDefaultModel(provider: ProviderInfo, modelId: string, pick?: string, leaveAgent = false): Promise<void> {
  const changed = !sameModel(modelId, provider.model) && !isIncludedAi(provider.kind)
  if (changed) {
    await ipc().invoke('providers.save', provider.preset ? { id: provider.id, preset: provider.preset, model: modelId } : { id: provider.id, kind: provider.kind, model: modelId, baseUrl: provider.baseUrl }).catch(() => undefined)
    await loadProviders()
    forgetChoices(provider.id)
  }
  await saveSetting('defaultProviderId', provider.id)
  await saveSetting('defaultEffort', { providerId: provider.id, model: modelId, effort: pick ?? '' })
  rememberEffort(provider.id, modelId, pick)
  if (leaveAgent) await leaveCodingAgent()
}

/** PICK: a pick made in chat `chatId`'s menu. Every OTHER chat first keeps what it has now (its connection, model and level become its own pick), so changing the default here never moves an older or a running chat;
 *  then the pick becomes the default of the connection and the default connection. A run in progress is never touched (it keeps the model it started with). */
export async function adoptChoice(chatId: string, provider: ProviderInfo, modelId: string, pick?: string, leaveAgent = false): Promise<void> {
  pinOtherChats(chatId)
  await makeDefaultModel(provider, modelId, pick, leaveAgent)
}

/** PICK: each chat of the list other than `chatId` that runs on one of the person's connections keeps its present connection, model and level as its own pick. */
export function pinOtherChats(chatId: string): void {
  appStore.set(s => {
    let prefs = s.prefs
    for (const c of s.chats) {
      if (c.id === chatId) continue
      const chosen = chosenModel(s, c.id)
      if (chosen.kind !== 'provider' || !chosen.provider) continue
      const cur = prefsOf(s, c.id)
      if (cur.providerId === chosen.provider.id && cur.modelId === chosen.modelId && (cur.effort ?? undefined) === (chosen.effort ?? undefined)) continue
      prefs = { ...prefs, [c.id]: { ...cur, providerId: chosen.provider.id, modelId: chosen.modelId, effort: chosen.effort } }
    }
    return prefs === s.prefs ? s : { ...s, prefs }
  })
}

export function isDefaultModel(s: AppState, provider: ProviderInfo, modelId: string): boolean {
  const defId = (s.settings.defaultProviderId as string | undefined) ?? s.providers[0]?.id
  return defId === provider.id && sameModel(modelId, provider.model)
}

/** Pick the coding agent for this chat (a model of its own when it offers one). */
export function pickAgent(chatId: string, agent: { id: string }, modelId?: string, effort?: string): void {
  picked(chatId, () => patchPrefs(chatId, { providerId: codingAgentProviderId(agent.id), modelId, effort }))
  rememberCare(chatId)
}

/** MODEL-MENU: the "Thinking" level of the model in use, for THIS chat (undefined = the model's own). The AI is fixed with it, so a later change of the default never moves the pick. */
export function pickEffort(chatId: string, who: { provider?: { id: string }; agent?: { id: string } }, effort: string | undefined, modelId?: string): void {
  const providerId = who.agent ? codingAgentProviderId(who.agent.id) : who.provider?.id
  patchPrefs(chatId, { providerId, effort })
  rememberCare(chatId)
  // FIX-MENU: the last pick of a model is remembered, so another model and back restores it
  if (providerId && modelId) rememberEffort(providerId, modelId, effort)
}

/**
 * A provider was just connected (audit 99 MDL-1 item 8). The FIRST AI becomes the default at once; a later one never silently replaces it: the person is asked
 * "Use it for new chats?" with a button. Saving a new key for a provider that already exists changes no default.
 */
export async function settleDefault(saved: { id: string; model: string; kind: ProviderInfo['kind']; label?: string } | undefined, hadProviders: boolean, replacing = false): Promise<void> {
  if (!saved?.id) return
  if (!hadProviders || !appStore.get().settings.defaultProviderId) { await saveSetting('defaultProviderId', saved.id); return }
  if (replacing) return
  const now = appStore.get().providers.find(p => p.id === saved.id)
  showToast(tr("pn.model.modelChoice.isConnectedUseItFor", { label: providerName(saved.kind, saved.label) }), { label: tr("mm.useNew"), run: async () => { if (now) await makeDefaultModel(now, now.model, undefined, true); else { await saveSetting('defaultProviderId', saved.id); await leaveCodingAgent() } } })
}

/** The chip's name for a connection ("Ollama on my PC · Qwen3 8B"; rules in agent-choice/names.ts, shared with the New Tab box). */
export const chipLabel = (p: ProviderInfo, model: string): string => chipLabelOf(factsOf(p), model)
/** Where a connection is described in the switcher: "Claude (your plan)", "Claude (API key)", "Ollama (this computer)". */
export const connectionTitle = (p: ProviderInfo): string => connectionTitleOf(factsOf(p))
