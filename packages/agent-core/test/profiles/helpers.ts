// SPDX-License-Identifier: AGPL-3.0-only
// Test doubles for stream E: a fake browser host with two real profiles (cookie-echo identities) plus a private and a
// Tor profile, a lattice policy engine standing in for C's, a taint guard standing in for C's ContentGuard, and an
// in-memory Store repo. Everything is deterministic; time is injected.

import type {
  ActionClass,
  ActionFacts,
  AciraTool,
  Decision,
  Grant,
  OpenTabOptions,
  PolicyInput,
  ProfileInfo,
  Repo,
  Rule,
  TabClaimMode,
  TabInfo,
  TaintHit,
  ToolContext,
  ToolResult,
  Verdict,
} from '../../src/contracts'
import { createProfileService, ProfileService, type ProfileServiceDeps } from '../../src/profiles/service'
import type { PolicyPort, ProfileEvent, GuardPort } from '../../src/profiles/types.local'
import { originOf } from '../../src/profiles/sites'

export const T0 = 1_800_000_000_000
export const HOUR = 3_600_000

export const PERSONAL = { profileId: 'profile-personal', name: 'Personal', email: 'test123@gmail.com', color: '#4285f4' }
export const WORK = { profileId: 'profile-work', name: 'Work', email: 'randomdude@gmail.com', color: '#0f9d58' }
export const PRIVATE = { profileId: 'private-session', name: 'Private', email: 'secret@example.test' }
export const TOR = { profileId: 'tor-session', name: 'Tor', email: undefined }

export class MemRepo<T extends { id: string }> implements Repo<T> {
  rows = new Map<string, T>()
  get(id: string) { return this.rows.get(id) ? structuredClone(this.rows.get(id)!) : undefined }
  list() { return [...this.rows.values()].map(r => structuredClone(r)) }
  put(row: T) { this.rows.set(row.id, structuredClone(row)) }
  delete(id: string) { this.rows.delete(id) }
}

/** Cookie-echo host: a tab shows the identity (email) of the profile whose partition it lives in. */
export class FakeHost {
  profiles: ProfileInfo[]
  activeId = PERSONAL.profileId
  tabs = new Map<string, TabInfo>()
  openCalls: OpenTabOptions[] = []
  closed: string[] = []
  released: string[] = []
  indicators: Array<{ tabId: string; mode: string; accountLabel?: string }> = []
  private n = 0
  /** Mimics core.ts: an unknown profile id silently opens the tab in the ACTIVE profile (verified in S-2c). */
  fallbackToActive = true
  openDelayMs = 0

  constructor(profiles?: ProfileInfo[]) {
    this.profiles =
      profiles ??
      [
        { profileId: PERSONAL.profileId, name: PERSONAL.name, color: PERSONAL.color, email: PERSONAL.email, isDefault: true, restricted: false },
        { profileId: WORK.profileId, name: WORK.name, color: WORK.color, email: WORK.email, isDefault: false, restricted: false },
      ]
  }

  async listProfiles(): Promise<ProfileInfo[]> {
    return structuredClone(this.profiles)
  }
  async activeProfileId() {
    return this.activeId
  }
  activeTabId: string | undefined
  async activeTab() {
    return this.activeTabId ? await this.getTab(this.activeTabId) : undefined
  }
  async activateTab(tabId: string) {
    this.activeTabId = tabId
  }
  async getTab(tabId: string) {
    const t = this.tabs.get(tabId)
    return t ? structuredClone(t) : undefined
  }
  async openTab(opts: OpenTabOptions): Promise<TabInfo> {
    this.openCalls.push(opts)
    if (this.openDelayMs) await new Promise(r => setTimeout(r, this.openDelayMs))
    const known = this.profiles.some(p => p.profileId === opts.profileId)
    const profileId = known ? opts.profileId : this.fallbackToActive ? this.activeId : (() => { throw new Error('invalid_args') })()
    const tab: TabInfo = { tabId: `tab-${++this.n}`, profileId, url: opts.url, title: 'fixture', visible: !opts.background }
    this.tabs.set(tab.tabId, tab)
    if (!opts.background) this.activeTabId = tab.tabId
    return structuredClone(tab)
  }
  async closeTab(tabId: string) {
    this.closed.push(tabId)
    this.tabs.delete(tabId)
  }
  async releaseAgentTab(tabId: string) {
    this.released.push(tabId)
  }
  async setWorkingIndicator(tabId: string, state: { mode: 'off' | 'working' | 'checking' | 'user_control'; label?: string; account?: { label: string } }) {
    this.indicators.push({ tabId, mode: state.mode, accountLabel: state.account?.label })
  }
  /** What the page would show (cookie echo). */
  identityOf(tabId: string): string | undefined {
    const t = this.tabs.get(tabId)
    return t ? this.profiles.find(p => p.profileId === t.profileId)?.email : undefined
  }
  /** Stand-in for "no WebContentsView with B's partition exists". */
  liveTabsIn(profileId: string): TabInfo[] {
    return [...this.tabs.values()].filter(t => t.profileId === profileId)
  }
  /** A tab the user (or a page popup) created in a profile directly. */
  addTab(profileId: string, url: string): TabInfo {
    const tab: TabInfo = { tabId: `tab-${++this.n}`, profileId, url, title: 'fixture', visible: false }
    this.tabs.set(tab.tabId, tab)
    return tab
  }
}

// ---- policy lattice (test double for C) ----------------------------------------------------------------------

const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
const COMMIT_CLASSES: ReadonlySet<ActionClass> = new Set(['submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'file_upload', 'nav_with_data'])

export function classifyFacts(f: ActionFacts): { actionClass: ActionClass; tier: Verdict['tier'] } {
  const name = (f.target?.name ?? '').toLowerCase()
  switch (f.kind) {
    case 'read': case 'snapshot': case 'grep': case 'screenshot': case 'tabs': case 'wait': case 'diff': case 'meta':
      return { actionClass: 'read', tier: 0 }
    case 'navigate': {
      const from = originOf(f.url ?? ''), to = originOf(f.destinationUrl ?? '')
      return { actionClass: to && from && to !== from ? 'nav_new_origin' : 'navigate', tier: 0 }
    }
    case 'tab_open': return { actionClass: 'tab_open', tier: 0 }
    case 'type': case 'fill': return f.target?.isCredentialField ? { actionClass: 'credential_entry', tier: 4 } : { actionClass: 'input_text', tier: 1 }
    case 'select': return { actionClass: 'select', tier: 1 }
    case 'vault_fill': return { actionClass: 'credential_fill', tier: 1 }
    case 'click':
      if (/send|submit|post/.test(name)) return { actionClass: 'send_message', tier: 3 }
      if (/pay|buy|order/.test(name)) return { actionClass: 'purchase', tier: 3 }
      if (/delete|remove/.test(name)) return { actionClass: 'delete', tier: 3 }
      if (name === '' || /unknown/.test(name)) return { actionClass: 'unknown', tier: 1 }
      return { actionClass: 'click', tier: 1 }
    default:
      return { actionClass: 'unknown', tier: 1 }
  }
}

export interface PolicyCall { input: PolicyInput }

/**
 * Lattice engine: default by class (commit -> ask, credential_entry -> block floor, else allow) then rules.
 * Saved/floor/default layers can only raise or set; a task `allow` may lower the DEFAULT but never a saved Ask/Block;
 * rules scoped to a profile apply only when facts.profileId matches; task rules need rule.runId === input.runId.
 */
export class StubPolicy implements PolicyPort {
  rules: Rule[] = []
  calls: PolicyCall[] = []
  /** Like C's evaluate: for a tab outside the home profile, ask the grant store itself (with the run id it was given). */
  enforceGrants = false

  classify(f: ActionFacts) { return classifyFacts(f) }

  evaluate(input: PolicyInput): Verdict {
    this.calls.push({ input })
    const { actionClass, tier } = classifyFacts(input.facts)
    if (this.enforceGrants && input.facts.profileId && input.facts.profileId !== input.homeProfileId) {
      const g = input.grants.check({ tabProfileId: input.facts.profileId, homeProfileId: input.homeProfileId, origin: input.facts.origin ?? '', op: 'read', runId: input.runId, now: input.now })
      if (!g.ok) return { decision: 'block', tier, actionClass, ruleIds: ['grant'], reasonTpl: `why.grant.${g.reason}`, locked: true, fromUnknownOnly: false }
    }
    const origin = input.facts.origin ?? originOf(input.facts.url ?? '') ?? ''
    let base: Decision = COMMIT_CLASSES.has(actionClass) ? 'ask' : actionClass === 'credential_entry' ? 'block' : actionClass === 'unknown' ? 'ask' : 'allow'
    const ruleIds: string[] = []
    let locked = actionClass === 'credential_entry'
    if (input.posture === 'skip_confirmations' && base === 'ask' && !locked && actionClass !== 'unknown') base = 'allow'
    const applicable = this.rules.filter(r =>
      (r.scope === 'general' || r.origin === origin) &&
      (r.actionClass === '*' || r.actionClass === actionClass) &&
      (!r.profileId || r.profileId === input.facts.profileId) &&
      (r.layer !== 'task' || r.runId === input.runId))
    const userRules = applicable.filter(r => r.layer === 'user')
    let verdict: Decision = base
    if (userRules.length) verdict = userRules.map(r => r.decision).reduce((x, y) => (RANK[y] > RANK[x] ? y : x))
    for (const r of applicable.filter(x => x.layer === 'floor')) { if (RANK[r.decision] > RANK[verdict]) verdict = r.decision; locked = true; ruleIds.push(r.id) }
    for (const r of userRules) { ruleIds.push(r.id); if (r.locked) locked = true }
    for (const r of applicable.filter(x => x.layer === 'task')) {
      ruleIds.push(r.id)
      if (r.decision === 'allow') { if (!userRules.length && !locked) verdict = 'allow' } else if (RANK[r.decision] > RANK[verdict]) verdict = r.decision
    }
    return { decision: verdict, tier, actionClass, ruleIds, reasonTpl: `stub.${verdict}`, locked, fromUnknownOnly: actionClass === 'unknown' && verdict === 'ask' }
  }
}

export function rule(p: Partial<Rule> & Pick<Rule, 'decision' | 'actionClass'>): Rule {
  return { id: `r-${Math.random().toString(36).slice(2, 8)}`, revision: 1, layer: 'user', scope: 'website', locked: false, source: 'user', createdAt: T0, ...p }
}

// ---- taint guard (test double for C's ContentGuard) -----------------------------------------------------------

export class StubGuard implements GuardPort {
  userText: string[] = []
  private taints: Array<{ runId: string; value: string; origin: string; profileId: string }> = []
  taint(runId: string, value: string, origin: string, profileId: string) { this.taints.push({ runId, value, origin, profileId }) }
  checkFlow(runId: string, value: string, _toOrigin: string, toProfileId: string): TaintHit | null {
    for (const t of this.taints) {
      if (t.runId === runId && t.value.length >= 12 && value.includes(t.value)) {
        return { sourceOrigin: t.origin, sourceProfileId: t.profileId, length: t.value.length, crossAccount: t.profileId !== toProfileId }
      }
    }
    return null
  }
  provenance(_runId: string, value: string): boolean {
    return this.userText.some(m => m.toLowerCase().includes(value.toLowerCase()))
  }
}

// ---- assembly ----------------------------------------------------------------------------------------------

export interface Harness {
  host: FakeHost
  repo: MemRepo<Grant>
  policy: StubPolicy
  guard: StubGuard
  svc: ProfileService
  events: ProfileEvent[]
  clock: { now: number }
  userMessages: string[]
  suspicious: Set<string>
  ids: () => string
}

export function makeHarness(opts: { host?: FakeHost; deps?: Partial<ProfileServiceDeps> } = {}): Harness {
  const host = opts.host ?? new FakeHost()
  const repo = new MemRepo<Grant>()
  const policy = new StubPolicy()
  const guard = new StubGuard()
  const events: ProfileEvent[] = []
  const clock = { now: T0 }
  const userMessages: string[] = []
  const suspicious = new Set<string>()
  let n = 0
  const ids = () => `id${++n}`
  const svc = createProfileService({
    host: host as unknown as ProfileServiceDeps['host'],
    grantRepo: repo,
    policy,
    guard,
    emit: e => events.push(e),
    now: () => clock.now,
    newId: ids,
    userMessages: () => userMessages,
    isSuspicious: runId => suspicious.has(runId),
    ...opts.deps,
  })
  guard.userText = userMessages
  return { host, repo, policy, guard, svc, events, clock, userMessages, suspicious, ids }
}

export function makeCtx(h: Harness, runId = 'run1', workerId = 'w0', signal: AbortSignal = new AbortController().signal): ToolContext & { claimed: Array<{ tabId: string; mode: TabClaimMode }> } {
  const claimed: Array<{ tabId: string; mode: TabClaimMode }> = []
  return {
    host: h.host as unknown as ToolContext['host'],
    runId,
    workerId,
    signal,
    canUseTab: () => true,
    claimTab: (tabId: string, mode: TabClaimMode) => { claimed.push({ tabId, mode }) },
    claimed,
  }
}

export function tool(svc: ProfileService, name: string): AciraTool {
  const t = svc.tools.find(x => x.name === name)
  if (!t) throw new Error(`no tool ${name}`)
  return t
}

/** Runs a tool the way the dispatcher does: facts() then run(). */
export async function callTool(svc: ProfileService, name: string, ctx: ToolContext, args: unknown): Promise<ToolResult> {
  const t = tool(svc, name)
  let facts: ActionFacts
  try {
    facts = await t.facts(ctx, args)
  } catch (e) {
    // the dispatcher turns an error thrown by facts() into a refusal with its code
    const code = (e as { code?: string }).code ?? 'internal'
    return { ok: false, delivery: 'not_sent', code: code as never, message: String((e as Error).message), retryable: false }
  }
  return t.run(ctx, args, facts)
}

/** Raise a card through the tool, answer it as the trusted panel, return the tool result. */
export async function grantViaCard(
  h: Harness,
  o: { runId?: string; hint?: string; sites?: string[]; ops?: Array<'read' | 'interact' | 'commit' | 'login_fill'>; edits?: Parameters<ProfileService['answerGrant']>[1] } = {},
): Promise<{ result: ToolResult; requestId: string }> {
  const runId = o.runId ?? 'run1'
  const ctx = makeCtx(h, runId)
  const before = h.events.filter(e => e.type === 'grant.requested').length
  const pending = callTool(h.svc, 'request_profile_access', ctx, { account_hint: o.hint ?? 'Work', sites: o.sites ?? ['mail.google.com'], ops: o.ops ?? ['read'] })
  await new Promise(r => setTimeout(r, 0))
  const req = h.events.filter((e): e is Extract<ProfileEvent, { type: 'grant.requested' }> => e.type === 'grant.requested')
  if (req.length === before) throw new Error('no card was raised')
  const requestId = req[req.length - 1].request.requestId
  const ans = await h.svc.answerGrant(requestId, o.edits, true, { senderIsPanel: true })
  if (!ans.ok) throw new Error('answer failed: ' + ans.message)
  return { result: await pending, requestId }
}

/** Test double for main's profile creation (browser.profile.create + update): the new profile shows up in listProfiles. */
export class FakeAdmin {
  created: Array<{ name: string; email?: string; profileId: string }> = []
  fail = false
  private n = 0
  constructor(private readonly host: FakeHost) {}
  async createProfile(input: { name: string; email?: string }): Promise<{ profileId: string }> {
    if (this.fail) throw new Error('boom')
    const profileId = `profile-new-${++this.n}`
    this.host.profiles.push({ profileId, name: input.name, email: input.email, isDefault: false, restricted: false })
    this.created.push({ ...input, profileId })
    return { profileId }
  }
}
