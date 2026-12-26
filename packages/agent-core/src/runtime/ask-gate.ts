// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD4: the run-side state of the question model (policy/ask-model.ts): the clearance built from the person's words, the foreign labels of
// what the agent put into each tab, the questions already answered yes, and the secret-free decision record of every decision (test mode only).
import { appendFileSync } from 'node:fs'
import type { CardApp, CardFlow, ContentGuard, Decision, ProfileId, TabId } from '../contracts'
import type { ConnectedApp } from '../mcp/tool-family'
import { type AskDecision, type AskFacts, type Clearance, clearanceOf } from '../policy/ask-model'
import { type DecisionClient, LocalDecisionClient } from '../guard'
import { guardCall } from '../guard/call'
import type { Run } from './run'
import { GUARD_CUT } from '../guard/cut/flag' // CUT2A
import { pendingClearance, refreshClearance } from './clearance-refresh' // CUT5

/** CUT2A: the clearance the task permit carries (server-decided sites and flows); an MCP principal clears nothing to write (as clearanceOf: browse only). Bad shapes clear nothing. */
export function permitClearance(run: Run): Clearance {
  const p = run.permit
  const sites = new Map<string, 'browse' | 'search' | 'write'>()
  if (!p || p.failed === true) return { sites, flows: [] }
  for (const e of Array.isArray(p.sites) ? p.sites : []) {
    if (!Array.isArray(e) || typeof e[0] !== 'string' || !['browse', 'search', 'write'].includes(e[1] as string)) continue
    sites.set(e[0], run.principal.kind === 'mcp' ? 'browse' : e[1])
  }
  const flows = (Array.isArray(p.flows) ? p.flows : []).filter((f) => !!f && typeof f.from === 'string' && typeof f.to === 'string')
  return { sites, flows: run.principal.kind === 'mcp' ? [] : flows }
}

interface RunAsk {
  clearance?: Clearance
  stamp: string
  remembered: Set<string>
  tabs: Map<TabId, Set<string>>
  /** R101 CARD5: the person's flow rows turned to Ask or Block on the plan card ("a>b" both ways). Allow = as named (no entry). */
  flowRules: Map<string, Decision>
  flowStamp: number
  /** R101 CARD7: the plan card's app rows as the person left them (app slug -> Ask or Block; Allow = as their words say, no entry). */
  appRules: Map<string, Decision>
  /** CUT5: the permit the cut clearance was read from (a refreshed permit is read again) */
  permit?: unknown
}

/** SEAM1: how long a decision client may take before the question is simply asked (the local client answers at once). */
export const ASK_TIMEOUT_MS = 8000

/** Labels of a typed / pasted value: the registrable sites (or 'account') it was read on, never the person's own words. */
export type LabelFn = (runId: string, value: string, toOrigin: string, profileId: ProfileId) => string[]

export function labelsWith(guard: Pick<ContentGuard, 'checkFlow' | 'provenance'> & { readsToken?: ContentGuard['readsToken']; readSources?: ContentGuard['readSources']; echoedBy?: ContentGuard['echoedBy'] }, etld: (u: string) => string): LabelFn {
  return (runId, value, toOrigin, profileId) => {
    const out = new Set<string>()
    if (!value) return []
    try {
      if (guard.provenance(runId, value)) return []
      const hit = guard.checkFlow(runId, value, toOrigin, profileId)
      // R101 CARD13: a connected app is sent back text it produced itself (an id / site name from its own results) that another origin also shows (the address of a tab the agent opened for that app): not a flow
      const echo = !!hit && !hit.crossAccount && /^mcp:/i.test(toOrigin) && guard.echoedBy?.(runId, value, toOrigin, profileId) === true
      if (hit && !echo) out.add(hit.crossAccount ? 'account' : etld(hit.sourceOrigin) || 'other')
      // short values (a code, an amount, an account number) are below the 12-character overlap rule: a whole token with a digit, read on another site / account, labels it too
      if (!hit && guard.readsToken) {
        for (const tok of value.split(/[^\p{L}\p{N}]+/u)) {
          if (tok.length < 4 || !/\d/.test(tok) || guard.provenance(runId, tok)) continue
          const t = guard.readsToken(runId, tok, toOrigin, profileId)
          if (t) {
            out.add(t.crossAccount ? 'account' : etld(t.sourceOrigin) || 'other')
            break
          }
        }
      }
      // neither the person's words nor a verbatim copy of another site: the model composed it, and the model holds everything the run read (a paraphrase
      // cannot be matched): it carries the label of every site / account read so far other than where it goes
      if (!hit && out.size === 0 && guard.readSources) {
        const to = etld(toOrigin)
        for (const r of guard.readSources(runId)) {
          if (r.profileId !== profileId) out.add('account')
          else {
            const s = etld(r.origin)
            if (s && s !== to) out.add(s)
          }
        }
      }
    } catch {
      out.add('unknown') // a lookup that fails never makes a value clean
    }
    return [...out]
  }
}

export class AskGate {
  private readonly runs = new WeakMap<Run, RunAsk>()
  /** `apps`: the apps connected right now (R101 CARD7); the person's words are matched against their names. */
  /** SEAM1: `client` answers the question model (default: the local pure functions); `timeoutMs`: a client that does not answer in time = ask the person. */
  constructor(private readonly etld: (url: string) => string, private readonly apps?: () => readonly ConnectedApp[], readonly client: DecisionClient = new LocalDecisionClient(), private readonly timeoutMs = ASK_TIMEOUT_MS) {}

  private of(run: Run): RunAsk {
    let s = this.runs.get(run)
    if (!s) this.runs.set(run, (s = { stamp: '', remembered: new Set(), tabs: new Map(), flowRules: new Map(), flowStamp: 0, appRules: new Map() }))
    return s
  }

  /** The person's words and the sites they confirmed (the plan's scope): never page text. Rebuilt when either changes. */
  clearance(run: Run): Clearance {
    // SEAM4 (group 5): a task whose permit FAILED clears nothing (no site, no flow): the strictest permit. Nothing later (the words, a saved rule, a learned answer) changes that.
    if (run.permit?.failed === true) return { sites: new Map(), flows: [] }
    const s = this.of(run)
    const apps = this.safeApps()
    const stamp = `${run.userMessages.length}|${run.scopeOrigins.size}|${s.flowStamp}|${apps.map((a) => `${a.slug}${a.readOnly ? 'r' : ''}`).join(',')}`
    if (GUARD_CUT) refreshClearance(run, { client: this.client, etld: this.etld, apps, timeoutMs: this.timeoutMs }) // CUT5: the scope changed = the server is asked for the clearance (the old one applies meanwhile)
    if (!s.clearance || s.stamp !== stamp || (GUARD_CUT && s.permit !== run.permit)) {
      s.permit = run.permit // CUT5
      const intent = run.intent
      const sites = [...new Set([...(intent?.sites ?? []), ...run.scopeOrigins])]
      // an outside agent (MCP) has no words of the person: its lease sites are browse-only (nothing is cleared to write)
      // CUT2A: a cut build reads the task's clearance from its permit (the server's decision: the sites and flows it clears), never from local logic; no permit = nothing cleared
      s.clearance = GUARD_CUT ? permitClearance(run) : clearanceOf({ messages: run.principal.kind === 'mcp' ? [] : run.userMessages, sites, kind: run.principal.kind === 'mcp' ? 'read' : intent?.kind ?? 'act', classes: intent?.actionClasses ?? [], etld: this.etld, apps })
      // R101 CARD7: an app row the person turned to Ask is not cleared any more (every change in it asks, one question per kind); a Block never reaches here (see blockedApps)
      for (const slug of s.appRules.keys()) {
        const prev: Clearance = s.clearance
        const next = new Map(prev.sites)
        next.delete(`mcp:${slug}`)
        s.clearance = { sites: next, flows: prev.flows.filter((f) => f.from !== `mcp:${slug}` && f.to !== `mcp:${slug}`) }
      }
      // R101 CARD5: a flow the person turned to Ask or Block is not "named" any more: the use of what it reads on A on B asks like an unnamed one (and a Block never reaches here: see blockedFlows)
      if (s.flowRules.size > 0) s.clearance = { sites: s.clearance.sites, flows: s.clearance.flows.filter((f) => !s.flowRules.has(`${f.from}>${f.to}`)) }
      s.stamp = stamp
      }
    return s.clearance
  }

  private safeApps(): readonly ConnectedApp[] {
    try {
      return this.apps?.() ?? []
    } catch {
      return []
    }
  }

  /** R101 CARD7: the plan card's app rows as the person left them when they pressed Run (only Ask and Block are kept: Allow is what their words say). */
  setApps(run: Run, apps: readonly CardApp[] | undefined): void {
    const s = this.of(run)
    s.appRules = new Map()
    for (const a of apps ?? []) if (a.decision !== 'allow') s.appRules.set(a.app, a.decision)
    s.flowStamp += 1
  }

  /** The apps the person turned to Block on the card: no change is made in them (reading stays as it is). */
  blockedApps(run: Run): Set<string> {
    const out = new Set<string>()
    for (const [slug, d] of this.of(run).appRules) if (d === 'block') out.add(slug)
    return out
  }

  /** R101 CARD5: the run has never put data read elsewhere (another site, account, the vault, a file) into ANY tab. */
  runHasNoForeign(run: Run): boolean {
    for (const set of this.of(run).tabs.values()) if (set.size > 0) return false
    return true
  }

  /** R101 CARD5: the plan card's flow rows as the person left them when they pressed Run. */
  setFlows(run: Run, flows: readonly CardFlow[] | undefined): void {
    const s = this.of(run)
    s.flowRules = new Map()
    for (const f of flows ?? []) if (f.decision !== 'allow') for (const k of [`${f.a}>${f.b}`, `${f.b}>${f.a}`]) s.flowRules.set(k, f.decision)
    s.flowStamp += 1
  }

  /** The (from, to) pairs the person turned to Block: data read on `from` is never used on `to`. */
  blockedFlows(run: Run): Array<{ from: string; to: string }> {
    const out: Array<{ from: string; to: string }> = []
    for (const [k, d] of this.of(run).flowRules) if (d === 'block') { const [from, to] = k.split('>'); if (from && to) out.push({ from, to }) }
    return out
  }

  noteLabels(run: Run, tabId: TabId, labels: readonly string[]): void {
    if (labels.length === 0) return
    const s = this.of(run)
    let set = s.tabs.get(tabId)
    if (!set) s.tabs.set(tabId, (set = new Set()))
    for (const l of labels) set.add(l)
  }

  tabForeign(run: Run | undefined, tabId: TabId | undefined, site: string): string[] {
    if (!run || !tabId) return []
    return [...(this.of(run).tabs.get(tabId) ?? [])].filter((l) => l !== site)
  }

  remember(run: Run, key: string | undefined): void {
    if (key) this.of(run).remembered.add(key)
  }

  /**
   * SEAM1: the question model through the decision client. Never allows on a failure: a client that throws, answers nothing valid or is too slow = Ask (no key: a yes is not remembered,
   * and rule `unknown` is never `not_cleared`, so nothing is learned from it).
   */
  async decide(run: Run, f: AskFacts): Promise<AskDecision> {
    await this.settled(run) // CUT5
    const c = this.clearance(run)
    const s = this.of(run)
    const answered = await this.viaClient({ facts: f, clearance: { sites: [...c.sites], flows: c.flows }, remembered: [...s.remembered], taskId: run.id })
    // GUARD FLOOR1: a LOCKED question is the person's to answer: a client's "pass" never answers it (the question model's own first rule, policy/ask-model.ts; the device holds it here so a wrong or
    // hostile server cannot pass the person floor's question, guard/person-floor.ts, or any other locked one)
    const d: AskDecision = answered.decision === 'pass' && f.locked ? { decision: 'ask', rule: 'person_rule' } : answered
    recordAsk({ runId: run.id, facts: f, ...(f.trace ? { trace: f.trace } : {}), clearance: { sites: [...c.sites], flows: c.flows }, remembered: [...s.remembered], ...d })
    return d
  }

  private async viaClient(i: Parameters<DecisionClient['ask']>[0]): Promise<AskDecision> {
    // SEAM2: the shared fail-closed helper (guard/call.ts): throw, timeout or garbage = ask
    return guardCall(() => this.client.ask(i), this.timeoutMs, { decision: 'ask', rule: 'unknown' } as AskDecision, (out) => !!out && (out.decision === 'ask' || out.decision === 'pass') && typeof out.rule === 'string')
  }

  /**
   * CUT5: a cut build's asynchronous caller waits for the clearance a change of the scope asked for (bounded by the client's own timeout), so every reader of ONE step sees the same clearance (a narrower
   * clearance read by one check and the wider one by the next could loosen what follows). The synchronous readers (the page-request sentinel) keep the old one meanwhile. No-op in the uncut build.
   */
  async settled(run: Run): Promise<void> {
    if (!GUARD_CUT) return
    this.clearance(run)
    await pendingClearance(run)?.catch(() => undefined)
  }

  /** SEAM1: the inputs of the question model for a SYNCHRONOUS caller (the page-request sentinel cannot await): the same clearance and remembered keys `decide` sends. */
  syncInputs(run: Run): { clearance: Clearance; remembered: ReadonlySet<string> } {
    return { clearance: this.clearance(run), remembered: this.of(run).remembered }
  }
}

/** Test mode only: the decision record (shapes, sites, labels, reason codes; never values, page text or credentials). ACIRA_ASK_RECORD=<file> appends JSONL; ACIRA_QA_RUN prints it. */
export function recordAsk(rec: Record<string, unknown>): void {
  const file = process.env.ACIRA_ASK_RECORD
  const qa = process.env.ACIRA_QA_RUN === '1'
  if (!file && !qa) return
  try {
    const line = JSON.stringify({ at: Date.now(), ...rec })
    if (file) appendFileSync(file, line + '\n')
    if (qa) console.log(`[acira-ask] ${line}`)
  } catch {
    /* recording never breaks a run */
  }
}

/** R101 CARD4: the values an address carries (query values and path segments of 4+ characters, decoded): each is labelled like typed text. */
export function addressValues(url: string): string[] {
  try {
    const u = new URL(url)
    const out = [...u.searchParams.values(), ...u.pathname.split('/').map((s) => { try { return decodeURIComponent(s) } catch { return s } }), u.hash.slice(1)]
    return out.filter((v) => v.length >= 4).slice(0, 40)
  } catch {
    return []
  }
}
