// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE controls, composed once per core (compose.ts): the managed policy (control 2), the kill switch and the circuit breakers (control 3), the audit export (control 1) and the masker (control 4).
// This module owns no authority of its own: it hands the rule lattice a stricter-only floor (policy/managed-floor.ts), the runtime a "paused" answer and a mode ceiling, the model factory a masker, and the
// audit trail a way out. It runs nothing on a timer: the policy watcher, the export writer and the breakers all react to an event and are gone when `dispose()` runs (the agent is switched off).

import type { ActionClass, Posture, RunEvent, Store } from '../contracts'
import type { SettingsPort } from '../core/settings'
import { person, system, type AuditActor } from '../audit/actor'
import type { AuditRow, AuditSession } from '../audit/audit-log'
import { bodyOfRow, buildExport, createExportWriter, journalBody, type ExportBody, type ExportWriter } from '../audit/export-chain'
import { createExportStreamer, type ExportStreamer } from '../audit/export-stream'
import { setManagedFloor } from '../policy/managed-floor'
import { setManagedStayLocal } from '../runtime/content-gate'
import { setActiveManaged } from './active'
import { Breakers, DEFAULT_LIMITS, effectiveLimit } from './breakers'
import { createFloorProvider } from './floor-provider'
import { createKillSwitch, type KillSource, type KillState, type KillSwitch } from './kill-switch'
import { LIMIT_NAMES, MASK_CATEGORIES, siteMatches, type LimitName, type ManagedLimits, type ManagedPolicyService, type MaskCategoryId } from './managed-policy'
import { createMasker, setActiveMasker, type MaskConfig, type Masker } from './masker'

/** Cards, IBANs, identifiers and keys are masked for cloud models unless turned off; e-mail addresses and phone numbers only when asked. */
/** The size at which the export folder starts a new file. A test profile (ACIRA_BROWSER_TEST_DATA set) may lower it (ACIRA_AUDIT_MAX_FILE_BYTES, at least 4 KB) so a real-app journey can watch the rotation; otherwise the policy's megabytes. */
export function fileCapBytes(mb: number, env: NodeJS.ProcessEnv = process.env): number {
  const t = env.ACIRA_BROWSER_TEST_DATA ? Number(env.ACIRA_AUDIT_MAX_FILE_BYTES) : NaN
  return Number.isFinite(t) && t >= 4096 ? t : mb * 1024 * 1024
}

export const DEFAULT_MASKING: Readonly<Record<MaskCategoryId, boolean>> = { cards: true, ibans: true, national: true, keys: true, emails: false, phones: false }

export interface EnterpriseDeps {
  store: Store
  settings: SettingsPort
  managed: ManagedPolicyService
  now?: () => number
  scrub: (text: string) => string
  log?: (message: string) => void
  /** Stop every run (lead, helpers, questions). */
  stopRuns: (reason: string) => number
  stopHosted?: () => number
  stopExternal?: () => number
  runStartedAt?: (runId: string) => number | undefined
  /** Every session with its rows (the audit log), for the manual export and the continuous writer. */
  auditSessions: (runIds?: readonly string[]) => Array<{ session: AuditSession; rows: AuditRow[] }>
  /** The person wrote this value in their own words in this run. */
  userGave: (runId: string, value: string) => boolean
  /** Who started a run (a hosted coding agent or an outside app reads page text the model wrapper never sees). */
  runPrincipal?: (runId: string) => { kind?: string; via?: string } | undefined
}

export interface EnterpriseStatus {
  managed: {
    state: 'none' | 'ok' | 'invalid' | 'untrusted'
    failClosed: boolean
    message: string | null
    weakLocation: boolean
    signed: boolean
    /** What the organisation fixed, as plain lists (Settings > Rules and Privacy show them read-only, "Set by your organisation"). */
    rows: { blockSites: string[]; onlySites: string[] | null; ask: string[]; block: string[]; ceiling: Posture | null; connections: string[] | null }
    /** What the organisation set, so Settings shows those rows locked. */
    locked: {
      agent: boolean
      mode: Posture | null
      recording: 'on' | 'off' | 'always' | null
      sites: boolean
      connections: boolean
      actions: boolean
      limits: Partial<Record<LimitName, number>>
      masking: Partial<Record<MaskCategoryId, boolean>>
      vault: boolean
      /** What the organisation fixed for the vault (null: the person's own choice applies). Settings > Vault shows these rows locked. */
      vaultRows: { agent: boolean | null; mailCodes: boolean | null; links: boolean | null; cardLimitMinor: number | null }
      auditFolder: boolean
    }
  }
  kill: KillState
  limits: Array<{ name: LimitName; limit: number; source: 'managed' | 'user'; user: number | null; managed: number | null }>
  masking: { categories: Array<{ id: MaskCategoryId; on: boolean; locked: boolean }>; custom: number; masked: Record<string, number> }
  audit: { folder: string | null; writing: boolean }
}

export interface Enterprise {
  readonly managed: ManagedPolicyService
  readonly breakers: Breakers
  readonly kill: KillSwitch
  readonly masker: Masker
  /** What the runtime asks (RuntimeDeps.enterprise). */
  readonly runtime: { paused(): boolean; clampPosture(p: Posture): Posture; /** a task is about to start: the organisation's policy as its file says now */ atStart(): void }
  observe(event: RunEvent): void
  /** Page text for a hosted coding agent or an outside app: sensitive values become placeholders. Other runs: the model wrapper masks (providers/mask-model.ts). */
  maskPage(runId: string, text: string, origin: string): string
  /** ENT3: a card, an IBAN or a key in a text that is scrubbed becomes a stable placeholder (`[iban 1]`) instead of `[REDACTED:..]`. */
  maskText(text: string): string
  /** Placeholders in a hosted agent's tool call become the real values. */
  unmaskDeep(value: unknown): unknown
  status(): EnterpriseStatus
  /** The person's own limits and masking choices (a managed value stays as it is). Returns the new status. */
  setUser(patch: { limits?: Partial<Record<LimitName, number | null>>; masking?: Partial<Record<MaskCategoryId, boolean>> }): EnterpriseStatus
  pause(source: KillSource): void
  resume(source: 'panel' | 'tray' | 'menu' | 'settings'): boolean
  /** The audit trail as a verifiable file, for a date range. */
  exportRange(range: { from?: number; to?: number }): { fileName: string; text: string; count: number; head: string }
  /** The recording choice the organisation forces ('off' / 'always'), if any. */
  recordingForced(): 'off' | 'always' | undefined
  record(kind: string, actor: AuditActor, what: string, detail?: Record<string, string | number | boolean>): void
  dispose(): void
}

const USER_LIMITS = 'enterprise.limits'
const USER_MASKING = 'enterprise.masking'
const PAUSED = 'enterprise.paused'
const SPEND = 'enterprise.spendToday'

export function createEnterprise(deps: EnterpriseDeps): Enterprise {
  const now = deps.now ?? Date.now
  const { settings, managed } = deps
  const log = (m: string): void => { try { deps.log?.(m) } catch { /* a logger must not matter */ } }
  const userLimits = (): ManagedLimits => { const v = settings.get<ManagedLimits | null>(USER_LIMITS, null); return v && typeof v === 'object' ? v : {} }
  const userMasking = (): Partial<Record<MaskCategoryId, boolean>> => { const v = settings.get<Record<string, boolean> | null>(USER_MASKING, null); return v && typeof v === 'object' ? v : {} }
  const limits = () => ({ managed: managed.limits(), user: userLimits() })

  const breakers = new Breakers({
    limits,
    now,
    ...(deps.runStartedAt ? { runStartedAt: deps.runStartedAt } : {}),
    day: { load: () => settings.get<{ day: string; n: number } | undefined>(SPEND, undefined), save: (c) => { try { settings.set(SPEND, c) } catch { /* not kept */ } } },
  })

  const maskConfig = (): MaskConfig => {
    const own = userMasking()
    const cats = {} as Record<MaskCategoryId, boolean>
    const forced = managed.snapshot().policy?.masking.categories ?? {}
    for (const c of MASK_CATEGORIES) cats[c] = forced[c] ?? own[c] ?? DEFAULT_MASKING[c]
    return { categories: cats, patterns: managed.snapshot().policy?.masking.patterns ?? [] }
  }
  const masker = createMasker({ config: maskConfig, now })
  setActiveMasker(masker)
  setActiveManaged(managed)
  const restoreStayLocal = setManagedStayLocal((site) => managed.stayLocalSites().some((p) => siteMatches(p, site)))

  // ---- the audit trail out -------------------------------------------------------------------------------------------------
  let writer: ExportWriter | undefined
  const folder = (): string | undefined => { const f = managed.managedSetting('audit.exportFolder'); return typeof f === 'string' && f ? f : undefined }
  const writerNow = (): ExportWriter | undefined => {
    const f = folder()
    if (!f || managed.snapshot().failClosed) { if (writer) { writer.dispose(); writer = undefined } return undefined }
    if (writer && writer.dir !== f) { writer.dispose(); writer = undefined }
    if (!writer) {
      const pol = managed.snapshot().policy
      writer = createExportWriter({ dir: f, now, maxFileBytes: fileCapBytes(pol?.audit.maxFileMB ?? 20), keepFiles: pol?.audit.keepFiles ?? 90, log })
    }
    return writer
  }
  const streamer: ExportStreamer = createExportStreamer({
    writer: writerNow,
    rowsOfRun: (runId) => { const hit = deps.auditSessions([runId])[0]; return hit ? { session: hit.session, rows: hit.rows } : undefined },
    scrub: deps.scrub,
  })

  const repo = () => deps.store.repo<{ id: string; t: number; body: ExportBody }>('enterprise_journal')
  const record: Enterprise['record'] = (kind, actor, what, detail) => {
    try {
      const body = journalBody(now(), kind, actor, what, detail)
      try { repo().put({ id: `${body.t}-${Math.random().toString(36).slice(2, 8)}`, t: body.t, body }) } catch { /* the journal is best effort */ }
      streamer.global(body)
    } catch { /* never break the caller */ }
  }

  // ---- the kill switch -------------------------------------------------------------------------------------------------------
  const kill = createKillSwitch({
    now,
    load: () => settings.get<KillState | undefined>(PAUSED, undefined),
    save: (s) => settings.set(PAUSED, s),
    stopRuns: deps.stopRuns,
    ...(deps.stopHosted ? { stopHosted: deps.stopHosted } : {}),
    ...(deps.stopExternal ? { stopExternal: deps.stopExternal } : {}),
    managedForbids: () => !managed.agentAllowed(),
    log,
  })
  kill.onChange((s) => record(s.paused ? 'agent.paused' : 'agent.resumed', s.paused ? (s.source === 'managed' ? system('policy') : person(s.source === 'phone' ? 'phone' : s.source === 'tray' ? 'tray' : 'panel')) : person('panel'), s.paused ? `The agent was paused (${s.source ?? 'unknown'})` : 'The agent was resumed', { source: s.source ?? 'person' }))

  // ---- managed policy: stricter only ------------------------------------------------------------------------------------------
  const restoreFloor = setManagedFloor(createFloorProvider(managed, breakers, { masker: () => (masker.active() ? masker : undefined), userGave: deps.userGave }))
  const offManaged = managed.onChange((snap) => {
    record('managed.policy', system('policy'), snap.state === 'ok' ? 'The policy from your organisation was loaded or changed' : snap.state === 'none' ? 'The policy from your organisation was removed' : (snap.message ?? 'The policy from your organisation cannot be used'), { state: snap.state, revision: snap.revision, ...(snap.hash ? { hash: snap.hash.slice(0, 16) } : {}), failClosed: snap.failClosed })
    if (!managed.agentAllowed()) kill.pause('managed')
    writerNow()
  })
  if (!managed.agentAllowed()) kill.pause('managed')

  const lockedOf = (): EnterpriseStatus['managed']['locked'] => {
    const p = managed.snapshot().policy
    return {
      agent: p?.agent.allowed !== undefined,
      mode: p?.mode.ceiling ?? null,
      recording: p?.recording ?? null,
      sites: !!(p?.sites.allow || p?.sites.block?.length),
      connections: p?.connections.allow !== undefined,
      actions: !!(p?.actions.block?.length || p?.actions.ask?.length),
      limits: { ...(p?.limits ?? {}) },
      masking: { ...(p?.masking.categories ?? {}) },
      vault: !!(p && Object.keys(p.vault).length),
      vaultRows: { agent: p?.vault.agent ?? null, mailCodes: p?.vault.mailCodes ?? null, links: p?.vault.links ?? null, cardLimitMinor: p?.vault.cardLimitMinor ?? null },
      auditFolder: !!p?.audit.exportFolder,
    }
  }

  const status = (): EnterpriseStatus => {
    const snap = managed.snapshot()
    const u = userLimits()
    const m = managed.limits()
    const cfg = maskConfig()
    const forced = snap.policy?.masking.categories ?? {}
    return {
      managed: { state: snap.state, failClosed: snap.failClosed, message: snap.message, weakLocation: snap.weakLocation, signed: snap.signed, locked: lockedOf(),
        rows: { blockSites: [...(snap.policy?.sites.block ?? [])], onlySites: snap.policy?.sites.allow ? [...snap.policy.sites.allow] : null, ask: [...(snap.policy?.actions.ask ?? [])], block: [...(snap.policy?.actions.block ?? [])], ceiling: snap.policy?.mode.ceiling ?? null, connections: snap.policy?.connections.allow ? [...snap.policy.connections.allow] : null } },
      kill: kill.state(),
      limits: LIMIT_NAMES.map((name) => { const e = effectiveLimit(name, limits()); return { name, limit: e.limit, source: e.source, user: u[name] ?? null, managed: m[name] ?? null } }),
      masking: { categories: MASK_CATEGORIES.map((id) => ({ id, on: cfg.categories[id], locked: forced[id] !== undefined })), custom: cfg.patterns.length, masked: masker.counts() },
      audit: { folder: folder() ?? null, writing: !!writer },
    }
  }

  return {
    managed, breakers, kill, masker,
    runtime: { paused: () => kill.isPaused(), clampPosture: (p) => managed.clampPosture(p), atStart: () => { managed.refresh() } },
    maskPage(runId, text, origin) {
      try {
        if (!masker.active()) return text
        const pr = deps.runPrincipal?.(runId)
        const outside = pr?.kind === 'mcp' || (pr?.kind === 'agent' && !!pr.via)
        // a hosted agent or an outside app reads everything masked; for every run a card, an IBAN or a key becomes its placeholder and the site it was read from is remembered (where it may go back)
        const out = outside ? masker.mask(masker.maskRedacted(text), { origin, user: false }).text : masker.maskRedacted(text)
        masker.attribute(out, origin, text) // REVIEW: never a placeholder the page wrote itself
        return out
      } catch { return text }
    },
    maskText(text) {
      try { return masker.active() ? masker.maskRedacted(text) : text } catch { return text }
    },
    unmaskDeep(value) {
      if (!masker.active() && masker.size() === 0) return value
      const walk = (v: unknown): unknown => {
        if (typeof v === 'string') return v.includes('[') ? masker.unmask(v).text : v
        if (Array.isArray(v)) return v.map(walk)
        if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]))
        return v
      }
      return walk(value)
    },
    observe(event) {
      try {
        const e = event as unknown as { type: string; runId: string; at: number; step?: { kind: string; verdict?: string; origin?: string; dest?: string }; approval?: { id: string; actionClass: ActionClass; ruleIds?: string[] }; id?: string; choice?: string; state?: string }
        if (e.type === 'step' && e.step) breakers.onStep(e.runId, { kind: e.step.kind, at: e.at, ...(e.step.verdict ? { verdict: e.step.verdict } : {}), ...(e.step.origin ? { origin: e.step.origin } : {}), ...(e.step.dest ? { dest: e.step.dest } : {}) })
        else if (e.type === 'approval.requested' && e.approval) breakers.onAsked(e.runId, e.approval.id, e.approval.actionClass, e.approval.ruleIds)
        else if (e.type === 'approval.resolved' && e.id) breakers.onAnswered(e.runId, e.id, e.choice ?? '', e.at)
        if (writer || folder()) streamer.touch(e.runId)
        if (e.type === 'run.state' && /^(stopped|done|error|interrupted)$/.test(String(e.state))) breakers.endRun(e.runId)
      } catch { /* the trail and the counters never break a run */ }
    },
    status,
    setUser(patch) {
      if (patch.limits) {
        const cur = { ...userLimits() }
        for (const name of LIMIT_NAMES) {
          const v = patch.limits[name]
          if (v === undefined) continue
          if (v === null) delete cur[name]
          else if (Number.isInteger(v) && v >= 1 && v <= 1_000_000) cur[name] = v
        }
        settings.set(USER_LIMITS, cur)
        record('settings.limits', person('panel'), 'The limits were changed', { ...Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, v as number])) })
      }
      if (patch.masking) {
        const cur = { ...userMasking() }
        const forced = managed.snapshot().policy?.masking.categories ?? {}
        for (const c of MASK_CATEGORIES) if (typeof patch.masking[c] === 'boolean' && forced[c] === undefined) cur[c] = patch.masking[c]
        settings.set(USER_MASKING, cur)
        record('settings.masking', person('panel'), 'The masking choices were changed', Object.fromEntries(MASK_CATEGORIES.map((c) => [c, maskConfig().categories[c]])))
      }
      return status()
    },
    pause: (source) => { kill.pause(source) },
    resume: (source) => kill.resume(source),
    exportRange({ from, to }) {
      const t = now()
      const sessions = deps.auditSessions()
      const bodies: ExportBody[] = []
      for (const { session, rows } of sessions) for (const r of rows) if ((from === undefined || r.at >= from) && (to === undefined || r.at <= to)) bodies.push(bodyOfRow(r, session, deps.scrub))
      try { for (const j of repo().list()) if ((from === undefined || j.t >= from) && (to === undefined || j.t <= to)) bodies.push(j.body) } catch { /* no journal */ }
      const out = buildExport(bodies, { now: t, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) })
      const day = (x: number): string => new Date(x).toISOString().slice(0, 10)
      return { fileName: `acira-audit-${from !== undefined ? day(from) : 'start'}_${day(to ?? t)}.ndjson`, ...out }
    },
    recordingForced: () => { const r = managed.managedSetting('recording'); return r === 'off' || r === 'always' ? r : undefined },
    record,
    dispose() {
      offManaged()
      restoreFloor()
      streamer.dispose()
      writer?.dispose()
      writer = undefined
      setActiveMasker(undefined)
      setActiveManaged(undefined)
      restoreStayLocal()
      managed.dispose()
    },
  }
}

export { DEFAULT_LIMITS }
export type { ManagedPolicyService }
export * from './managed-policy'
