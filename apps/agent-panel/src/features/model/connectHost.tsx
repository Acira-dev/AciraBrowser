// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: the side panel's host of the shared Connect component (@browser/features/connect-ai). It owns everything the component must not know: the panel's IPC, the
// stored providers, the "first AI becomes the default" rule, the toasts. `ConnectPanel` is what the empty thread (no AI) and Settings > Model > Add an AI mount.
//
// Hold the component open until `onDone`: a connected AI shows its own "Connected. Acira will use ..." line and a Done button; the panel's composer replaces it only after Done.
// `useConnectHold()` is true from the first successful connect until Done, so a host that swaps the component for the composer when a provider exists can wait.
import type { ProviderKind } from '@contracts'
import { ConnectAI, ToneImage, coreLines, entriesFrom, explainFailure, failure, visibleFields, type AgentRow, type ConnectApi, type ConnectOutcome, type ConnectView, type FoundItem, type PlanView, type ProviderEntry } from '@browser/features/connect-ai'
import lightSymbol from '@browser/../public/acira-symbol.svg?url'
import darkSymbol from '@browser/../public/acira-symbol-white.svg?url'
import { useEffect, useSyncExternalStore } from 'react'
import { ipc } from '../../ipc/client'
import type { ProviderInfo, ProviderTestResult, SubscriptionView } from '../../ipc/types'
import { appStore, loadProviders, saveSetting, setCodingAgentFrom, showToast } from '../../state/app'
import type { CodingAgentsView } from './CodingAgents'
import { agentTitle } from './CodingAgents'
import { loadPresets } from './presetsLoader'
import { onConnectionsChanged } from './connectionsEvent'
import { SignInDetailsLink } from './SignInDetails'
import { adviceFor, normalizeContext, prepareWarning, raiseWarning, RAISE_HOW } from './localContext'
import { prettyModel, settleDefault } from './modelChoice'
import { tr, sayText, useTr } from '../../ui/tr'
import { panelConnectSay, panelConnectText } from './connectWords'

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^[A-Za-z]*Error:\s*/, '').replace(/^[a-z_]+:\s*/, '').slice(0, 240) || tr("connect.err.generic")
const modelName = (id: string): string => prettyModel(id) || id
/** R101 UI-13: the core answers `needs_ack` for a coding agent with limited isolation that the person has not confirmed. The component opens its confirm; the engine's sentence is never shown. */
const ackNeeded = (e: unknown): boolean => /(^|\W)needs_ack\b/.test(e instanceof Error ? e.message : String(e))
const needsAck = (): ConnectOutcome => ({ ok: false, reason: '', needsAck: true })
/** What the person types in a terminal to sign in with each program (the core's own hint is a paragraph). */
const LOGIN_COMMAND: Record<string, string> = { codex: 'codex login', claude: 'claude auth login', gemini: 'gemini', opencode: 'opencode auth login', hermes: 'hermes setup' }

/**
 * Why `acp.select` refused, as an outcome the component can act on. Two of the refusals are steps, not failures: a limited agent the person has not confirmed (`needs_ack`: the confirm opens)
 * and an agent that still needs its one-time setup (`not_ready`, and the agent's status says `needs_setup`: the setup sheet opens). Anything else (signed out, its connector does not answer) is a
 * real failure of what the person just tried, with the core's own specific sentence. The engine's `needs_ack: ...` sentence is never shown.
 */
async function whyNot(e: unknown, id: string): Promise<ConnectOutcome> {
  if (ackNeeded(e)) return needsAck()
  if (/(^|\W)not_ready\b/.test(e instanceof Error ? e.message : String(e))) {
    try {
      const v = await ipc().invoke<CodingAgentsView>('acp.status', { refresh: true })
      const row = v?.agents?.find(a => a.id === id)
      const name = row ? agentTitle(row) : id
      // R101 conn: the core's note for "not ready" is a paragraph for logs; the row says in one short line what is missing and what to do (its own button follows from the same facts)
      switch (row?.status) {
        case 'needs_setup': return { ok: false, reason: '', needsSetup: true }
        case 'needs_login': return failure(tr("pn.model.connectHost.isNotSignedInRun", { name: name, id: LOGIN_COMMAND[id] ?? row.loginCommand ?? id }))
        case 'needs_node': return failure(tr("pn.model.connectHost.needsNodeJsOnceTo", { name: name }))
        case 'needs_update': return failure(tr("pn.model.connectHost.isTooOldToUse", { name: name }))
        case 'not_installed': return failure(`${name} is not installed on this computer.`)
        default: break // ready: it was refused after its connector was asked (the sentence below is that answer, from the agent itself)
      }
    } catch { /* the sentence below is the answer */ }
  }
  return failure(messageOf(e))
}

type PresetTestRequestFields = Record<string, string>

/** Non-empty trimmed values of the form's visible fields (and the address), the `model` aside. */
function payloadOf(entry: ProviderEntry, values: Record<string, string>): { fields: PresetTestRequestFields; model: string } {
  const fields: PresetTestRequestFields = {}
  for (const f of visibleFields(entry, values)) {
    if (f.key === 'model') continue
    const v = (values[f.key] ?? f.defaultValue ?? '').trim()
    if (v) fields[f.key] = v
  }
  return { fields, model: (values.model ?? '').trim() }
}

interface Saved { id: string; model: string; kind: ProviderKind; label?: string }

/** After a saved provider: reload the list, apply the default rule (the first AI becomes the default; a later one asks), and answer with the model it will use. */
async function settle(saved: Saved | undefined, chosen: string, hadProviders: boolean, note?: string): Promise<ConnectOutcome> {
  // R101 W-UX (S18a): hold BEFORE the panel learns it has a model. Holding only after (onConnected) let the empty thread swap the component out
  // and back in: it came back fresh on "Connect your AI to start" and stayed there (no Done to release it) until the panel was reopened.
  if (saved) setHolding(true)
  await loadProviders()
  await settleDefault(saved, hadProviders)
  return { ok: true, model: modelName(chosen), ...(note ? { note } : {}) }
}

/** R101 SEC-L2b (K6): the note under "Connected": a model server that other computers can reach is said first, then whatever else the test found. */
function afterNote(tested: ProviderTestResult, kind: ProviderKind | undefined, chosen: string): string | undefined {
  const exposure = tested.exposure ? sayText(tested.exposure, '') : ''
  const other = testNote(tested, kind, chosen)
  return exposure ? (other ? `${exposure} ${other}` : exposure) : other
}

function testNote(tested: ProviderTestResult, kind: ProviderKind | undefined, chosen: string): string | undefined {
  if (tested.quotaExceeded) return tested.warning ?? tr("pn.model.connectHost.yourKeyWorksButIts")
  if (tested.context?.tooSmall && tested.context.warning) return tested.context.warning
  const ctx = normalizeContext(tested.context)
  const advice = kind ? adviceFor(kind, ctx) : undefined
  if (ctx && advice === 'prepare') return prepareWarning(chosen, ctx)
  if (ctx && advice === 'raise') return `${raiseWarning(chosen, ctx)} ${RAISE_HOW}`
  if (tested.toolSupport === 'unknown') return tr("pn.model.connectHost.aciraCouldNotConfirmThat", { chosen: modelName(chosen) })
  return undefined
}

async function connectCore(entry: ProviderEntry, values: Record<string, string>): Promise<ConnectOutcome> {
  const kind = entry.id as ProviderKind
  const apiKey = values.apiKey?.trim() || undefined
  const baseUrl = values.baseUrl?.trim() || undefined
  const typed = values.model?.trim() || undefined
  const tested = await ipc().invoke<ProviderTestResult>('providers.test', { kind, model: typed, baseUrl, apiKey })
  if (!tested?.ok) return explainFailure(entry, tested, baseUrl)
  const chosen = tested.model ?? (typed && (!tested.models || tested.models.length === 0 || tested.models.includes(typed)) ? typed : tested.models?.[0] ?? typed)
  if (!chosen) return failure(tr("pn.model.connectHost.theServerAnsweredButHas"))
  const hadProviders = appStore.get().providers.length > 0
  const saved = await ipc().invoke<ProviderInfo>('providers.save', { kind, model: chosen, baseUrl, apiKey })
  return settle(saved, chosen, hadProviders, afterNote(tested, kind, chosen))
}

async function connectPreset(entry: ProviderEntry, values: Record<string, string>): Promise<ConnectOutcome> {
  const { fields, model } = payloadOf(entry, values)
  const tested = await ipc().invoke<ProviderTestResult>('providers.test', { preset: entry.preset, model: model || undefined, fields })
  if (!tested?.ok) return explainFailure(entry, tested, fields.baseUrl)
  const chosen = tested.model ?? (model || tested.models?.[0])
  if (!chosen) return failure(tr("pn.model.connectHost.nameTheModelToUse"))
  const hadProviders = appStore.get().providers.length > 0
  const saved = await ipc().invoke<ProviderInfo>('providers.save', { preset: entry.preset, model: chosen, fields })
  return settle(saved, chosen, hadProviders, afterNote(tested, undefined, chosen))
}

let hadBeforeSignIn = false

function planOf(v: SubscriptionView): PlanView { return v }

export const panelConnectApi: ConnectApi = {
  async detect(refresh) {
    const out = await ipc().invoke<{ servers?: unknown[]; agents?: unknown[]; keys?: unknown[] }>('providers.detectAll', refresh ? { refresh: true } : {})
    return out && Array.isArray(out.servers) ? (out as never) : undefined
  },
  async providers() {
    const r = await loadPresets().catch(() => undefined)
    return entriesFrom((r?.presets ?? []) as never)
  },
  async plans() {
    const r = await ipc().invoke<{ subscriptions?: SubscriptionView[] }>('subscriptions.list')
    return (Array.isArray(r?.subscriptions) ? r.subscriptions : []).map(planOf)
  },
  canSignInElsewhere: true,
  async signIn(id, opts) {
    hadBeforeSignIn = appStore.get().providers.length > 0
    // normal use: a tab next to the person's own that closes itself (R101 N8); `system` is the person's own choice (the quiet "Use another browser" link)
    return planOf(await ipc().invoke<SubscriptionView>('subscriptions.signIn', opts?.system ? { id, via: 'system' } : { id }))
  },
  async pasteCode(id, code) { return planOf(await ipc().invoke<SubscriptionView>('subscriptions.paste', { id, code })) },
  async cancelSignIn(id) { await ipc().invoke('subscriptions.cancel', { id }).catch(() => undefined) },
  // R101 INT-REAL: a failed sign-in keeps a local, secret-free record of what it did; this link opens it (with Copy) so one real attempt tells exactly where it failed
  failedExtra: (id) => <SignInDetailsLink id={id} />,
  async finishPlan(plan) {
    if (plan.providerId) setHolding(true) // as in settle(): never let the component be swapped out under its own "Connected" row
    await loadProviders()
    const row = plan.providerId ? appStore.get().providers.find(p => p.id === plan.providerId) : undefined
    if (plan.providerId && row) await settleDefault(row, hadBeforeSignIn)
    else if (plan.providerId && !hadBeforeSignIn) await saveSetting('defaultProviderId', plan.providerId)
    return { ok: true, using: `your ${plan.planLabel ?? `${plan.name} plan`}`, ...(plan.notice ? { note: plan.notice } : {}) }
  },
  openPage(url) { void ipc().invoke('open-link', { url }).catch(() => undefined) },
  async connectProvider(entry, values) {
    try { return entry.preset ? await connectPreset(entry, values) : await connectCore(entry, values) } catch (e) { return failure(tr("pn.model.connectHost.couldNotConnect", { e: messageOf(e) })) }
  },
  async useFound(item: FoundItem, opts) {
    try {
      if (item.type === 'key') {
        const hadProviders = appStore.get().providers.length > 0
        const saved = await ipc().invoke<ProviderInfo>('providers.useEnvKey', { id: item.key.id })
        return await settle(saved, saved.model, hadProviders)
      }
      if (item.type === 'agent') {
        const id = item.agent.acpId ?? item.agent.id
        let v: CodingAgentsView | undefined
        // R101 land: UI-13's whyNot() keeps the closer's rule (the core says why an agent cannot be chosen: a failure with what to do, never a tick) and asks for the limited-isolation acknowledgement in place
        try { v = await ipc().invoke<CodingAgentsView>('acp.select', { id, ...(opts?.acknowledged ? { acknowledge: true } : {}) }) } catch (e) { return await whyNot(e, id) }
        if (v?.engine === id) setHolding(true) // keep this component (and its "Connected" row) on screen: the panel is about to learn that it has a model, which would otherwise swap the component out first
        if (v?.agents) setCodingAgentFrom(v)
        return v?.engine === id ? { ok: true, using: item.agent.name } : failure(tr("pn.model.connectHost.thatCodingAgentIsNot"))
      }
      const s = item.server
      const model = s.models[0]?.id
      const entry: ProviderEntry = { id: s.preset ?? s.kind, ...(s.preset ? { preset: s.preset } : {}), name: s.name, sub: '', mark: 'local', local: true, recipient: tr("pn.model.connectHost.nobodyItStaysOnThis"), fields: [] }
      return await (s.preset ? connectPreset(entry, { baseUrl: s.baseUrl, model: model ?? '' }) : connectCore(entry, { baseUrl: s.baseUrl, model: model ?? '' }))
    } catch (e) { return ackNeeded(e) ? needsAck() : failure(messageOf(e)) }
  },
  async agents(refresh) {
    const v = await ipc().invoke<CodingAgentsView>('acp.status', refresh ? { refresh: true } : {})
    if (!v?.agents) return []
    setCodingAgentFrom(v)
    return v.agents.map((a): AgentRow => {
      const lines = coreLines(a.isolationLines), setupLines = coreLines(a.setupLines)
      return { id: a.id, name: agentTitle(a), status: a.status, selected: v.engine === a.id, limited: a.isolation === 'limited' && !a.acknowledged, ...(a.isolation === 'limited' ? { caution: true } : {}), ...(a.isolationNote ? { note: a.isolationNote } : {}), ...(lines ? { lines } : {}), ...(setupLines ? { setupLines } : {}), ...(a.installUrl ? { installUrl: a.installUrl } : {}), ...(a.loginCommand ? { loginCommand: a.loginCommand } : {}), ...(a.plan ? { plan: a.plan } : {}), ...(a.version ? { version: a.version } : {}), ...(a.path ? { path: a.path } : {}), ...(a.otherCopies?.length ? { otherCopies: a.otherCopies } : {}) }
    })
  },
  async useAgent(id, acknowledged) {
    try {
      const v = await ipc().invoke<CodingAgentsView>('acp.select', { id, ...(acknowledged ? { acknowledge: true } : {}) })
      if (v?.engine === id) setHolding(true) // as above: the "Connected" row stays until the person leaves the view
      if (v?.agents) setCodingAgentFrom(v)
      const row = v?.agents?.find(a => a.id === id)
      return v?.engine === id ? { ok: true, using: row ? agentTitle(row) : id } : failure(tr("pn.model.connectHost.thatCodingAgentIsNot"))
    } catch (e) { return await whyNot(e, id) }
  },
  async setupAgent(id) {
    try {
      const r = await ipc().invoke<{ ok: boolean; message?: string; status?: CodingAgentsView }>('acp.setup', { id })
      if (r?.status?.agents) setCodingAgentFrom(r.status)
      return r?.ok === false ? failure(r.message ?? tr("pn.model.CodingAgents.theConnectorCouldNotBe")) : { ok: true }
    } catch (e) { return failure(messageOf(e)) }
  },
  onChange: onConnectionsChanged,
}

// ---- hold: true from the first connect until Done, so the empty thread keeps the component (and its Done button) up ----
let holding = false
const listeners = new Set<() => void>()
const setHolding = (v: boolean) => { if (holding !== v) { holding = v; listeners.forEach(l => l()) } }
export function useConnectHold(): boolean {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb) } }, () => holding)
}

const panelBrand = (size: number) => <ToneImage light={lightSymbol} dark={darkSymbol} size={size} />

/** The Connect component with the panel's data. `start="entry"`: the calm "Connect your AI to start" first (empty thread, no AI). `start="ways"`: the six boxes (Settings > Add an AI). */
export function ConnectPanel({ start = 'entry', layout = 'fill', onDone, onConnected, onViewChange }: { start?: 'entry' | 'ways'; layout?: 'auto' | 'fill'; onDone?: () => void; onConnected?: () => void; /** a way's own view opened or closed: the host hides its own title while one is open (one header, never two) */ onViewChange?: (view: ConnectView, canGoBack: boolean) => void }) {
  useEffect(() => () => setHolding(false), [])
  useTr() // a language switch re-renders the component in the new language
  // the side panel is the one-column host (spec 105 section 2.3 hosts table) however wide it is dragged; Settings and the setup card use the width rule (2 columns from 420 px)
  const view = <ConnectAI api={panelConnectApi} start={start} layout={layout} columns={layout === 'fill' ? 1 : 'auto'} brand={panelBrand} t={panelConnectText} say={panelConnectSay} {...(onViewChange ? { onViewChange } : {})} onConnected={() => { setHolding(true); onConnected?.() }} onDone={() => { setHolding(false); onDone?.() }} />
  // the side panel gives the thread its 8 16 16 gutters here (spec 105 section 2.5): the host has no padding of its own around the empty state
  return layout === 'fill' ? <div className="ap-connect-host">{view}</div> : view
}
