// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: the first-run setup card's adapter for the Connect component. Everything goes through `ask`, which is window.aciraAgentic.setup (main checks the sender and
// answers from panel.cjs setupAction): the card never sees a key, a token or a file path. The setup actions are: detect-all, presets, subscriptions, sign-in, sign-in-status,
// sign-in-paste, sign-in-cancel, open-sign-in-page, open-key-page, coding-agents, choose-coding-agent, connect-key, connect-core, connect-preset, use-found.
import { ct } from './strings'
import { agentDisplayName } from './ctx'
import { entriesFrom, type PresetLike } from './entries'
import type { CoreLine } from './strings'
import type { AgentRow, ConnectApi, ConnectOutcome, FoundItem, FoundReport, PlanView, ProviderEntry } from './types'
import { explainFailure, failure } from './words'

export type SetupAsk = (request: Record<string, unknown>) => Promise<any>

const HOSTED_CORE = new Set(['anthropic', 'openai', 'google', 'openrouter'])
const text = (v: unknown, fallback = ''): string => (typeof v === 'string' && v ? v : fallback)

/** The core's short lines about a limited agent (`{ sentence, say: { id, p? } }`), checked on the way in: at most 14 (the three about isolation, and since R101 S2 the ones about the agent's own settings), each a short text with an id of the browser's own `say.acp.*` messages. */
export function coreLines(v: unknown): CoreLine[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: CoreLine[] = []
  for (const l of v.slice(0, 14) as Array<{ sentence?: unknown; say?: { id?: unknown; p?: unknown } }>) {
    const sentence = text(l?.sentence)
    if (!sentence || sentence.length > 400) continue
    const id = text(l?.say?.id)
    // parameters are plain data (the agent's name): strings and numbers only, short
    const p: Record<string, string | number> = {}
    if (l?.say?.p && typeof l.say.p === 'object') for (const [k, x] of Object.entries(l.say.p as Record<string, unknown>).slice(0, 4)) if (/^\w{1,20}$/.test(k) && (typeof x === 'number' || (typeof x === 'string' && x.length <= 80))) p[k] = x as string | number
    out.push(/^say\.acp\.(iso|setup|own)\.[a-z0-9._]{1,40}$/.test(id) ? { text: sentence, say: { id, ...(Object.keys(p).length ? { p } : {}) } } : { text: sentence })
  }
  // R101 RA-4: a heading ("This agent's own settings let it run these without asking:") is never the last word: with no entry under it the line is dropped (the sheet showed the colon and nothing)
  const HEAD = new Set(['say.acp.own.head', 'say.acp.own.changed'])
  const ENTRY = /^say\.acp\.own\.(approval|sandbox|auto_accept|tool|server|trusted_server|more)$/
  const shown = out.filter((l, i) => !(l.say && HEAD.has(l.say.id) && !(out[i + 1]?.say && ENTRY.test(out[i + 1]!.say!.id))))
  return shown.length ? shown : undefined
}

/** The outcome of a setup action: `{ ok:true, model?, note? }` or `{ ok:false, error, code? }` (main's words are the provider's own; they are turned into plain ones here). */
function outcomeOf(out: any, entry?: Pick<ProviderEntry, 'name' | 'recipient' | 'local' | 'other'>, address?: string): ConnectOutcome {
  // a coding agent with limited isolation that the person has not confirmed: main answers `code: 'needs_ack'` (never the engine's sentence); the component opens its confirm
  if (!out?.ok && out?.code === 'needs_ack') return { ok: false, reason: '', needsAck: true }
  if (out?.ok) return { ok: true, ...(text(out.model) ? { model: text(out.model) } : {}), ...(text(out.note) ? { note: text(out.note) } : {}) }
  if (entry && (out?.code || /not accepted|recognis|invalid|unauthori|reach/i.test(text(out?.error)))) return explainFailure(entry, { code: out?.code, error: out?.error }, address)
  return failure(text(out?.error, ct('err.connect')))
}

/** `ask` is `window.aciraAgentic.setup`. Passing `ask` is all a host needs. */
export function createSetupConnectApi(ask: SetupAsk): ConnectApi {
  let entries: ProviderEntry[] = []
  let plans: PlanView[] = []
  const call = async (request: Record<string, unknown>): Promise<any> => { try { return await ask(request) } catch (e) { return { ok: false, error: e instanceof Error ? e.message.replace(/^[a-z_]+:\s*/i, '') : String(e) } } }
  const entryFor = (id: string) => entries.find(e => e.id === id)
  return {
    async detect(refresh) {
      const out = await call({ action: 'detect-all', refresh: refresh === true })
      return out?.ok ? (out.report as FoundReport) : undefined
    },
    async providers() {
      const out = await call({ action: 'presets' })
      entries = entriesFrom(out?.ok && Array.isArray(out.presets) ? (out.presets as PresetLike[]) : [])
      return entries
    },
    async plans() {
      const out = await call({ action: 'subscriptions' })
      plans = out?.ok && Array.isArray(out.subscriptions) ? (out.subscriptions as PlanView[]) : []
      return plans
    },
    canSignInElsewhere: true,
    async signIn(id, opts) {
      // setup opens the compact Acira window (main falls back to the system browser by itself); `system` is the person's own choice
      const out = await call({ action: 'sign-in', id, ...(opts?.system ? { via: 'system' } : {}) })
      if (!out?.ok) throw new Error(text(out?.error, ct('err.signInStart')))
      return out.subscription as PlanView
    },
    async pasteCode(id, code) {
      const out = await call({ action: 'sign-in-paste', id, code })
      if (!out?.ok) throw new Error(text(out?.error, ct('err.codeRejected')))
      return out.subscription as PlanView
    },
    async cancelSignIn(id) { await call({ action: 'sign-in-cancel', id }) },
    async finishPlan(plan) { return { ok: true, ...(plan.notice ? { note: plan.notice } : {}) } },
    openPage(url) {
      // never a link the card supplies: a sign-in page is opened through the sign-in that is waiting, a key page through its provider's id
      const waiting = plans.find(p => p.status === 'pending' && (p.pending?.verificationUri === url || p.pending?.authUrl === url))
      if (waiting) { void call({ action: 'open-sign-in-page', id: waiting.id }); return }
      const e = entries.find(x => x.keyUrl === url)
      if (e) void call({ action: 'open-key-page', id: e.id })
    },
    async connectProvider(entry, values) {
      const address = values.baseUrl?.trim()
      if (entry.preset) {
        const { model, ...rest } = values
        const fields: Record<string, string> = {}
        for (const [k, v] of Object.entries(rest)) if (typeof v === 'string' && v.trim()) fields[k] = v.trim()
        return outcomeOf(await call({ action: 'connect-preset', preset: entry.preset, ...(model?.trim() ? { model: model.trim() } : {}), fields }), entry, address)
      }
      if (HOSTED_CORE.has(entry.id)) return outcomeOf(await call({ action: 'connect-key', kind: entry.id, apiKey: values.apiKey ?? '' }), entry)
      return outcomeOf(await call({ action: 'connect-core', kind: entry.id, ...(address ? { baseUrl: address } : {}), ...(values.model?.trim() ? { model: values.model.trim() } : {}), ...(values.apiKey?.trim() ? { apiKey: values.apiKey.trim() } : {}) }), entry, address)
    },
    async useFound(item: FoundItem, opts) {
      const id = item.type === 'agent' ? item.agent.id : item.type === 'server' ? item.server.id : item.key.id
      const out = await call({ action: 'use-found', type: item.type, id, ...(opts?.acknowledged ? { acknowledge: true } : {}) })
      return outcomeOf(out)
    },
    async agents() {
      const out = await call({ action: 'coding-agents' })
      const list = Array.isArray(out?.agents) ? out.agents : []
      return list.map((a: any): AgentRow => ({ id: text(a.id), name: agentDisplayName(text(a.id), text(a.name, text(a.id))), status: (['ready', 'needs_login', 'needs_setup', 'needs_node', 'needs_update'].includes(a.status) ? a.status : 'not_installed') as AgentRow['status'], selected: a.selected === true, limited: a.limited === true, ...(a.caution === true ? { caution: true } : {}), ...(text(a.note) ? { note: text(a.note) } : {}), ...(coreLines(a.lines) ? { lines: coreLines(a.lines)! } : {}), ...(coreLines(a.setupLines) ? { setupLines: coreLines(a.setupLines)! } : {}), ...(text(a.version) ? { version: text(a.version) } : {}), ...(text(a.installUrl) ? { installUrl: text(a.installUrl) } : {}) }))
    },
    async useAgent(id, acknowledged) {
      const out = await call({ action: 'choose-coding-agent', id, ...(acknowledged ? { acknowledge: true } : {}) })
      return outcomeOf(out)
    },
    // R101 W-UX: first run offers the same "Set up" as the panel (it showed "needs a one-time setup" with no button: a dead end)
    async setupAgent(id) {
      return outcomeOf(await call({ action: 'setup-coding-agent', id }))
    },
  }
}
