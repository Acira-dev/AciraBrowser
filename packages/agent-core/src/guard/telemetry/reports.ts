// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the report service. When a task has ended it reads the run's own events (and the observer's counters), makes ONE decision report, validates it against the strict schema, and gives it to the injected
// sink. It only READS: a failure anywhere inside it is caught, counted and logged once, and never reaches the task. The switch is the agent's own setting `decisionReports`:
//   'off'   nothing is read and nothing is written;
//   'local' (default) the report is written to the local sink;
//   'send'  (TELEM2 U2) the same report is ALSO handed to the sender (sender.ts): one signed `report_telemetry` call per task, after its end, only when the task's permit carried a telemetry level (T1 = the task row only);
//           nothing is awaited by the task. Without a sender, or without a grant, 'send' is 'local'.
import { randomBytes } from 'node:crypto'
import type { RunEvent } from '../../contracts'
import { sensitiveCategoryOfUrl } from '../../policy/sensitive-sites'
import { etldPlusOne } from '../../runtime/util'
import { tablesRefusedTally } from '../table-bounds'
import { collectReport, type RevisionFact } from './collect'
import type { GrantKeeper } from './grant-keeper'
import { codeOfRuleId, setObserverEnabled, takeRequestAgain, takeRunHealth, takeTelemetryGrant, type TelemetryGrant } from './observer'
import { encodeReport, validateReport } from './schema'
import { clipToLevel, type ReportSender } from './sender'
import type { ReportSink } from './sink'
import { DEFAULT_REPORT_MODE, MAX_COUNT, zeroFacts, type RunEnv, rankOf, REPORT_MODES, REPORT_SETTING, UNLISTED_SITE, type DecisionReport, type ReportMode, type SiteClass, type SiteRef } from './vocab'

/** What the service needs of the store: the run's events, the settings, and the rule revisions (the real store has all three). */
export interface ReportStore {
  events(runId: string): RunEvent[]
  settings: { get<T = unknown>(key: string, fallback?: T): T }
  repo?<T = unknown>(name: string): { list(filter?: Record<string, unknown>): T[] }
}

/**
 * TELEM5: what a build adds to the switch. `defaultMode` answers when the person chose nothing ('send' in a build with Acira Cloud configured and the browser's own usage statistics on; absent = 'local').
 * `sendBlocked` is true when the browser's own usage statistics are switched OFF: then nothing is sent whatever the setting says ('send' reads as 'local': the local ring stays). An explicit 'off' or 'local' always wins over the default.
 * A policy that throws is read as no policy for the default and as BLOCKED for sending (the data-safe reading).
 */
export interface ReportPolicy { defaultMode?: () => ReportMode; sendBlocked?: () => boolean }

/** The switch. Unset = the policy's default, else 'local'; a value that is not one of the three words reads as 'off' (the data-safe reading); a store that cannot answer reads as 'off'. */
export function readReportMode(store: Pick<ReportStore, 'settings'>, policy?: ReportPolicy): ReportMode {
  try {
    const v = store.settings.get<unknown>(REPORT_SETTING)
    let mode: ReportMode
    if (v === undefined || v === null) {
      let d: ReportMode | undefined
      try { d = policy?.defaultMode?.() } catch { d = undefined }
      mode = d !== undefined && (REPORT_MODES as readonly unknown[]).includes(d) ? d : DEFAULT_REPORT_MODE
    } else mode = (REPORT_MODES as readonly unknown[]).includes(v) ? (v as ReportMode) : 'off'
    if (mode === 'send') { let blocked = false; try { blocked = policy?.sendBlocked?.() === true } catch { blocked = true }; if (blocked) return 'local' }
    return mode
  } catch { return 'off' }
}

const SENSITIVE_CLASS: Readonly<Record<string, SiteClass>> = { banking: 'bank_finance', crypto: 'bank_finance', payments: 'bank_finance', health: 'health', government: 'government', account_security: 'account_security', password_manager: 'account_security' }

/**
 * A site as a class and a rank bucket, never a name. The class comes from the product's own sensitive-site categories (the only classes this unit can name); the rank bucket from an injected public popularity list
 * (`rank(hostname)` = the position of the site in that list). No list is installed in this unit: every site is then `unlisted`.
 */
export function siteRefOf(origin: string | undefined, rank?: (hostname: string) => number | undefined): SiteRef {
  try {
    const hit = sensitiveCategoryOfUrl(origin)
    let r: SiteRef['r'] = 'unlisted'
    if (rank && origin) { const host = new URL(origin).hostname.toLowerCase(); r = rankOf(rank(host)) }
    return { c: (hit && SENSITIVE_CLASS[hit.category]) || 'other', r }
  } catch { return { ...UNLISTED_SITE } }
}

interface RevisionRow { ruleId?: string; revision?: number; change?: string; at: number; by?: string; rule?: { decision?: string; scope?: string; actionClass?: string; source?: string } | null }
function revisionFacts(store: ReportStore, events: readonly RunEvent[]): RevisionFact[] {
  const repo = store.repo?.<RevisionRow>('rule_revisions')
  if (!repo || events.length === 0) return []
  const all = repo.list()
  const from = events[0]!.at
  const to = events[events.length - 1]!.at
  const out: RevisionFact[] = []
  for (const rev of all) {
    if (!rev || typeof rev.at !== 'number' || rev.at < from || rev.at > to || rev.by === 'system') continue
    const rule = rev.rule ?? all.filter((x) => x.ruleId === rev.ruleId && (x.revision ?? 0) < (rev.revision ?? 0) && x.rule).sort((a, b) => (b.revision ?? 0) - (a.revision ?? 0))[0]?.rule
    if (!rule) continue
    out.push({ at: rev.at, change: String(rev.change), decision: String(rule.decision), scope: String(rule.scope), actionClass: String(rule.actionClass), ...(rule.source ? { source: String(rule.source) } : {}) })
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 20)
}

export interface DecisionReportsDeps {
  /** TELEM5: the build's default and its block on sending (see ReportPolicy) */
  policy?: ReportPolicy
  store: ReportStore
  /** where a finished report goes (null = nowhere: the report is made and checked, not kept) */
  sink: ReportSink | null
  /** the public popularity list: the position of a hostname in it (absent in this unit: every site is `unlisted`) */
  rank?: (hostname: string) => number | undefined
  /** TELEM2 (U2): the sender of the setting 'send' (absent = nothing is ever sent) */
  sender?: ReportSender | null
  /** TELEM3 (G): the plan, app version and platform of this computer, read once at the end of a task (closed lists in the row; a throw = the defaults) */
  env?: () => RunEnv
  /** TELEM9 (H): where the grant of a running task is kept over a restart; with it, a task cut off by a hard end of the app is reported once at the next start (sendCutOff) */
  keeper?: GrantKeeper | null
  /** test seam: the clock (default Date.now), used to tell this process's own tasks from the ones of an earlier process */
  now?: () => number
  /** test seam */
  randomRef?: () => string
  /** one line per problem, no content (default console.warn) */
  log?: (line: string) => void
}

const envOf = (deps: { env?: () => RunEnv }): RunEnv => { try { return deps.env?.() ?? {} } catch { return {} } }

export function createDecisionReports(deps: DecisionReportsDeps) {
  const log = deps.log ?? ((l: string) => console.warn(l))
  const ref = deps.randomRef ?? (() => randomBytes(16).toString('hex'))
  let errors = 0
  let dropped = 0
  let loggedError = false
  const keptRefOf = (runId: string): string | undefined => { try { return deps.keeper?.get(runId)?.ref } catch { return undefined } } // TELEM9 (H): a task that ends normally reports under the reference kept with its grant: a repeat after a crash is then skipped by the database
  const startedAt = (deps.now ?? Date.now)() // TELEM9 (H): a kept grant noted before this is a task of an earlier process
  // the process-wide tally of signed tables refused is reported as what grew since the previous report (the refused records are counted per task: observer.noteRecordRefused)
  let lastTables = 0
  try { lastTables = tablesRefusedTally().total } catch { /* no tally yet */ }
  try { setObserverEnabled(readReportMode(deps.store, deps.policy) !== 'off') } catch { /* default */ }

  const svc = {
    mode: (): ReportMode => readReportMode(deps.store, deps.policy),
    errors: (): number => errors,
    dropped: (): number => dropped,
    /** Called once when a run has ended (state: the run's final state). Never throws; resolves to the report it made, or null (off, invalid, or a failure). */
    async onRunEnded(info: { runId: string; state?: string; /** TELEM9 (H): a task of an earlier process, reported at this start: the grant and reference kept for it, and whether it was cut off (the app ended under it) */ kept?: { grant: TelemetryGrant; ref: string; cutOff: boolean } }): Promise<DecisionReport | null> {
      try {
        const mode = readReportMode(deps.store, deps.policy)
        setObserverEnabled(mode !== 'off')
        const health = takeRunHealth(info.runId) // always read (it frees the task's counters)
        const taken = takeTelemetryGrant(info.runId) // always read too (a grant belongs to one task)
        const grant = info.kept?.grant ?? taken
        if (mode === 'off') return null
        const events = deps.store.events(info.runId)
        ;(health.facts ??= zeroFacts()).again = takeRequestAgain(events[0]?.chatId) // TELEM3 (D)
        if (info.kept?.cutOff) health.facts.endWhy = 'cut_off' // TELEM9 (H)
        const tables = tablesRefusedTally().total
        health.counters.tablesRefused = Math.min(MAX_COUNT, Math.max(0, tables - lastTables))
        // TELEM9 (D): refusedRecords is counted per task as each refusal happens (observer.noteRecordRefused); the old process-wide difference credited it to whichever report came next
        lastTables = tables
        const report = collectReport({ events, ref: info.kept?.ref ?? keptRefOf(info.runId) ?? ref(), health, codeOf: codeOfRuleId, siteOf: (o) => siteRefOf(o, deps.rank), registrableOf: etldPlusOne, env: envOf(deps), revisions: revisionFacts(deps.store, events) })
        const checked = validateReport(report)
        if (!checked.ok) {
          dropped++
          log(`guard.telemetry report dropped: invalid ${checked.why}`)
          return null
        }
        if (deps.sink) await deps.sink.write(report, encodeReport(report))
        // TELEM2 (U2): 'send' with a grant of this task's permit: keep it for sending (the task does not wait for the network; a failure here is the sender's own and is never the task's)
        if (mode === 'send' && grant && deps.sender) await deps.sender.enqueue({ task_id: info.runId, level: grant.level, token: grant.token, report: clipToLevel(report, grant.level) })
        return report
      } catch (e) {
        errors++
        if (!loggedError) { loggedError = true; log(`guard.telemetry collector error (counted, the task is unaffected): ${String((e as Error)?.name ?? 'Error')}`) }
        return null
      } finally {
        try { deps.keeper?.drop(info.runId) } catch { /* the kept grant goes with the report */ } // TELEM9 (H): the report was handed over (or there is none): the grant is not kept any more
      }
    },
    /**
     * TELEM9 (H): at the start, the tasks of an EARLIER process that never reached their own end (the app was ended hard): the run is closed as interrupted at this start, so its report is made now from the stored events
     * with the end word `cut_off`, under the reference chosen when its grant was kept (a repeat after another crash is skipped by the database). The statistics switch is read again: off = nothing is made or sent and the
     * kept grants are removed. A task of this process is never touched here (its own end reports it). Returns how many reports were handed over. Never throws.
     */
    async sendCutOff(): Promise<number> {
      let n = 0
      try {
        const keeper = deps.keeper
        if (!keeper) return 0
        for (const k of keeper.list()) {
          try {
            if (k.at >= startedAt) continue
            if (readReportMode(deps.store, deps.policy) === 'off') { keeper.drop(k.runId); continue }
            const events = deps.store.events(k.runId)
            if (events.length === 0) { keeper.drop(k.runId); continue }
            let state: string | undefined
            for (const e of events) if (e.type === 'run.state') state = e.state
            if (state === undefined || !['interrupted', 'done', 'stopped', 'error'].includes(state)) continue // not closed yet: left for the next start
            await svc.onRunEnded({ runId: k.runId, state, kept: { grant: { level: k.level, token: k.token }, ref: k.ref, cutOff: state === 'interrupted' } })
            n++
          } catch { /* one task's report never stops the others */ }
        }
      } catch (e) {
        errors++
        if (!loggedError) { loggedError = true; log(`guard.telemetry collector error (counted, the task is unaffected): ${String((e as Error)?.name ?? 'Error')}`) }
      }
      return n
    },
  }
  return svc
}
export type DecisionReports = ReturnType<typeof createDecisionReports>
