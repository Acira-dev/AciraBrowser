// SPDX-License-Identifier: AGPL-3.0-only
// SEAM4 (group 5), DEVICE side: the person's words and rules, read once at the start of a task and turned into the typed `TaskRecord` the permit is decided from. Everything that reads TEXT stays
// here (the verb lexicons and word lists of policy/intent.ts, the clearance's sentence reads in policy/ask-model.ts): what leaves is a kind, registrable site names, kinds of action, one flag per
// sentence the words contain, and the grid cells of the synthetic card input. No sentence, no quoted content, no address path, no typed value. The decisions are policy/permit-decide.ts.
import type { ActionClass, Posture, Rule } from '../contracts'
import type { GridRecord, TaskPermit, TaskRecord } from '../guard/decision-client'
import type { ConnectedApp } from '../mcp/tool-family'
import { clearanceFactsOf, registrableSite } from './ask-model'
import { cardEvalArgs } from './card'
import { evalRecordOf, stepRuleOf } from './eval-collect' // CUT2A
import { askedFlagsOf, onlyOnWords, requestedFacts, taskIntent, type IntentContext, type RequestedClearance, type TaskIntent } from './intent'
import { normalizeRuleOrigin } from './rules-service'
import { FLOOR_CLASSES } from './floor-classes' // CUT2A
import { PLAN_CLASSES, type PlanRowChoice, type TaskPlan } from './task-decide'

/**
 * SEAM5 part 3: the card's copy of the plan with the permit's verdict for each row attached (`PlanRowSpec.permitted`): the grid cell of the row's kind of action at the task's FIRST site (the
 * permit decided its rows there: policy/permit-decide.ts `decideTaskPermit`), "everywhere" when the task names none. The card reads it instead of `effectiveFor`. A failed permit, or a row
 * with no cell, attaches nothing (that row keeps the local evaluation; a failed permit has no plan anyway). The permit itself is not changed.
 */
export function cardPlanOf(plan: TaskPlan, permit: { failed?: true; grid?: Record<string, Record<string, { verdict: 'allow' | 'ask' | 'block'; locked: boolean }>>; task?: { plan?: TaskPlan } }): TaskPlan {
  if (permit.failed === true || !permit.grid || !permit.task?.plan) return plan
  const key = permit.task.plan.where.sites[0] ?? '*'
  const cells = permit.grid[key]
  if (!cells) return plan
  return {
    ...plan,
    rows: plan.rows.map((r) => {
      const c = cells[r.actionClass]
      // device floor (FIX1 R3 pattern): an Allow for one of the device's hard-floor classes is never taken from a permit (that row keeps the local evaluation)
      if (c && c.verdict === 'allow' && FLOOR_CLASSES.has(r.actionClass)) return r
      return c && (c.verdict === 'allow' || c.verdict === 'ask' || c.verdict === 'block') && typeof c.locked === 'boolean' ? { ...r, permitted: { decision: c.verdict, locked: c.locked } } : r
    }),
  }
}

/**
 * FIX9 (item 4, E2E1 OURS-3): the permit's verdict for each kind of action on each of the task's first sites, keyed by the site label the card shows (`cardSiteOf`), for the card's "You asked: Allow" rows.
 * Those rows were chosen by the device's own evaluation (`effectiveFor`), which a release build does not carry (a strict stand-in: no row ever came): the card now reads the permit's cell, exactly as the plan's
 * rows do (`cardPlanOf`). Display data: never part of a permit or a record. Nothing for a failed permit, for a site the grid holds no cell for (more than MAX_GRID_SITES sites), or for sites
 * whose names collide (two origins of one name cannot be told apart in the grid: those keep the local evaluation). `names[i]` = the name the record gave `origins[i]`.
 */
export function requestedPermittedOf(
  origins: readonly string[],
  names: readonly string[],
  permit: { failed?: true; grid?: Record<string, Record<string, { verdict: 'allow' | 'ask' | 'block'; locked: boolean }>> },
): Record<string, Record<string, { decision: 'allow' | 'ask' | 'block'; locked: boolean }>> | undefined {
  if (permit.failed === true || !permit.grid) return undefined
  const out: Record<string, Record<string, { decision: 'allow' | 'ask' | 'block'; locked: boolean }>> = {}
  origins.slice(0, MAX_GRID_SITES).forEach((o, i) => {
    const name = names[i]
    const label = cardSiteOf(o)
    const cells = name === undefined ? undefined : permit.grid?.[name]
    if (label === undefined || cells === undefined || names.filter((n) => n === name).length !== 1) return
    const row: Record<string, { decision: 'allow' | 'ask' | 'block'; locked: boolean }> = {}
    for (const cls of PLAN_CLASSES) {
      const c = cells[cls]
      if (c && (c.verdict === 'allow' || c.verdict === 'ask' || c.verdict === 'block') && typeof c.locked === 'boolean') row[cls] = { decision: c.verdict, locked: c.locked }
    }
    out[label] = row
  })
  // FIX11 (item 1): the "everywhere" cell of each kind (grid['*'], the same evaluation the development build makes for a rule with no site: `effectiveFor(cls, undefined)`): the card's GENERAL rows
  // (the default rows that "..., without asking me" turns to an Allow for this task, and a person's edit of a general row) are checked against it, not against the release's strict stand-in
  // (a locked Ask for everything), which dropped them when the person pressed Run. '*' is never a site label, so it cannot collide with a site's cells.
  const every = permit.grid['*']
  if (every) {
    const row: Record<string, { decision: 'allow' | 'ask' | 'block'; locked: boolean }> = {}
    for (const cls of PLAN_CLASSES) {
      const c = every[cls]
      if (c && (c.verdict === 'allow' || c.verdict === 'ask' || c.verdict === 'block') && typeof c.locked === 'boolean') row[cls] = { decision: c.verdict, locked: c.locked }
    }
    if (Object.keys(row).length > 0) out['*'] = row
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * FIX16 (R6-05): the server's cell of a kind of action at a site (or everywhere: no origin), read from the run's permit grid. It is the Before of a change the person's words make, in a release build, where the
 * device has no evaluation of the rules (policy/task-limits.ts BeforeCells). `siteName` maps an origin to the name the record gave its site (the grid's key). undefined = no cell (a failed permit, no grid, a
 * site or kind the grid holds none for): the caller reads that as UNKNOWN, never as "nothing changes".
 */
export function permitBeforeOf(
  permit: { failed?: true; grid?: Record<string, Record<string, { verdict: 'allow' | 'ask' | 'block'; locked: boolean }>> } | undefined,
  siteName: (origin: string) => string,
): ((cls: string, origin: string | undefined) => { decision: 'allow' | 'ask' | 'block'; locked: boolean } | undefined) | undefined {
  if (!permit || permit.failed === true || !permit.grid) return undefined
  const grid = permit.grid
  return (cls, origin) => {
    let key: string | undefined
    try {
      key = origin === undefined || origin === '*' ? '*' : siteName(origin)
    } catch {
      key = undefined
    }
    const c = key === undefined ? undefined : grid[key]?.[cls]
    return c && (c.verdict === 'allow' || c.verdict === 'ask' || c.verdict === 'block') && typeof c.locked === 'boolean' ? { decision: c.verdict, locked: c.locked } : undefined
  }
}

/** How many of the task's sites the grid holds cells for (the card plans against the first one; the rest serve the permit's own check). */
export const MAX_GRID_SITES = 4

export interface TaskContext {
  /** the person's own messages of this task, oldest first (the clearance reads them all); default: just `message` */
  messages?: readonly string[]
  /** the page the person is on (only used when the words are about "this page") */
  currentUrl?: string
  /** the reading of the words when the caller adjusted it (a connected app the words name makes the task act) */
  intent?: TaskIntent
  /** the person pressed the card light for this message */
  forced?: boolean
  posture: Posture
  etld: (url: string) => string
  apps?: readonly ConnectedApp[]
  /** the person's saved rules and this task's rules (the grid is today's `effectiveFor` over them) */
  saved?: readonly Rule[]
  task?: readonly Rule[]
  /** the person's own limits already in force for this task (task rules that ask or block) */
  limits?: readonly Rule[]
  homeProfileId?: string
}

/** What the permit's answer means on the device: the answer's positions turned back into the origins the words named. */
export interface ResolvedTask {
  intent: TaskIntent
  wantsCard: boolean
  requested?: RequestedClearance
  plan?: TaskPlan
  rows: PlanRowChoice[]
  noAsk: boolean
}

export interface TaskCollected {
  record: TaskRecord
  /** the origins the words named, parallel to `record.sites` (they never leave the device) */
  origins: string[]
  resolve(p: TaskPermit): ResolvedTask
}

/** The site label the card shows for an origin (compose.ts `autoRulesCard` `siteOf`, then the card's own normalisation): what `effectiveFor` is asked about. */
export function cardSiteOf(origin: string): string | undefined {
  let label = origin
  try {
    // a bare host is read back as https:// on the card, so only an https origin on the default port may lose its scheme
    const u = new URL(origin)
    const host = u.hostname.replace(/^www\./, '')
    label = u.protocol === 'https:' && !u.port ? host : `${u.protocol}//${host}${u.port ? `:${u.port}` : ''}`
  } catch {
    /* keep the origin as the site label */
  }
  const n = normalizeRuleOrigin(label)
  return n && n !== '*' ? n : undefined
}

function nameOf(origin: string, etld: (u: string) => string): string {
  const s = registrableSite(origin, etld)
  if (s) return s
  try {
    return new URL(origin).hostname || 'unknown'
  } catch {
    return 'unknown'
  }
}

/** The grid cells: today's `effectiveFor` for every kind of action a plan row can name, at the first sites and everywhere, recorded (not decided). */
export function gridRecordOf(origins: readonly string[], posture: Posture, saved: readonly Rule[], task: readonly Rule[], home: string): GridRecord {
  const first = cardEvalArgs('click' as ActionClass, undefined, posture, saved, home, task)
  const table = [...first.rules.user, ...first.rules.task]
  const rules = table.map((r) => stepRuleOf(r, home, first.input.facts.profileId ?? home, first.input.runId))
  const cells: GridRecord['cells'] = []
  const at: Array<{ site: number; origin: string | undefined }> = []
  origins.slice(0, MAX_GRID_SITES).forEach((o, i) => {
    const card = cardSiteOf(o)
    if (card !== undefined) at.push({ site: i, origin: card })
  })
  at.push({ site: -1, origin: undefined })
  for (const where of at) {
    for (const cls of PLAN_CLASSES) {
      const a = cardEvalArgs(cls, where.origin, posture, saved, home, task)
      cells.push({ site: where.site, actionClass: cls, er: evalRecordOf(a.cls, a.input, [...a.rules.user, ...a.rules.task], {}, []) })
    }
  }
  return { rules, user: first.rules.user.map((_, i) => i), task: first.rules.task.map((_, i) => first.rules.user.length + i), cells }
}

/**
 * Read the person's words (and the rules the grid needs) into the typed record. `message` = the person's own latest message. Never throws into the caller's decision: the reading functions it calls
 * are the ones the run manager always called (they answer a plain `chat` for anything they cannot read).
 */
export function taskRecordOf(message: string, ctx: TaskContext): TaskCollected {
  const ictx: IntentContext = ctx.currentUrl ? { currentUrl: ctx.currentUrl } : {}
  const intent: TaskIntent = ctx.intent ?? taskIntent(message, ictx)
  const origins = [...intent.sites]
  const names = origins.map((o) => nameOf(o, ctx.etld))
  const home = ctx.homeProfileId ?? 'home'
  const saved = (ctx.saved ?? []).filter((r) => r.layer === 'user')
  const limited = [...new Set((ctx.limits ?? []).filter((l) => l.layer === 'task' && l.decision !== 'allow').map((l) => l.actionClass as string))]
  const record: TaskRecord = {
    v: 1,
    kind: intent.kind,
    confidence: intent.confidence,
    sites: names,
    actionClasses: [...intent.actionClasses],
    forced: ctx.forced === true,
    onlyOn: onlyOnWords(message, origins).length > 0,
    requested: requestedFacts(message, intent, ictx),
    asked: askedFlagsOf(message),
    clearance: clearanceFactsOf({ messages: ctx.messages ?? [message], sites: origins, kind: intent.kind, classes: intent.actionClasses, etld: ctx.etld, ...(ctx.apps ? { apps: ctx.apps } : {}) }),
    grid: gridRecordOf(origins, ctx.posture, saved, ctx.task ?? [], home),
    limited,
  }
  return {
    record,
    origins,
    resolve(p: TaskPermit): ResolvedTask {
      const requested = p.requested
        ? (() => {
            const pairs = p.requested.pairs.filter((x) => origins[x.site] !== undefined).map((x) => ({ site: origins[x.site] as string, classes: [...x.classes] }))
            return pairs.length === 0 ? undefined : { classes: [...new Set(pairs.flatMap((x) => x.classes))], sites: pairs.map((x) => x.site), pairs }
          })()
        : undefined
      const plan = p.plan ? { ...p.plan, where: { ...p.plan.where, sites: [...origins] } } : undefined
      return { intent, wantsCard: p.wantsCard, ...(requested ? { requested } : {}), ...(plan ? { plan } : {}), rows: p.rows, noAsk: p.noAsk }
    },
  }
}
