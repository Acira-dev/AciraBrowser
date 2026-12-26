// SPDX-License-Identifier: AGPL-3.0-only
// The Rules sheet of a chat (R101 W-RULES B) and the Before -> After change card (W-RULES C): the pure part. What the core sends (PlanView, PlanReport, RuleChangeView) is grouped, worded and turned
// back into the one thing the panel may send, the person's own Save (PlanChange). Nothing here decides anything: the core re-validates every change, refuses a locked row, never loosens past a saved Block.
// Every word is a catalog message (rs.* the sheet, rc.* the card, say.row.* the kinds of action), in the person's language.
import type { ActionClass, Decision, PlanChange, PlanReport, PlanRowView, PlanView } from '@contracts'
import { listOf, tr, type MessageId } from '../../ui/tr'
import type { EffectRule } from './RuleEffect'
import { classLabel, hostOf, siteLabel, type StoredRule } from './model'

export const RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
/** Allow / Ask / Block in the person's language. */
export const decisionWord = (d: Decision): string => tr(`rs.d.${d}` as MessageId)

/** Kinds of action whose floor is a Block (the others ask every time). Mirrors the shipped defaults (model.ts FALLBACK_DEFAULTS / core defaults.ts). */
const BLOCKED_KINDS: ReadonlySet<string> = new Set(['credential_entry', 'payment_entry', 'private_network', 'blocked_scheme'])
export const lockedAsBlock = (c: ActionClass | '*'): boolean => BLOCKED_KINDS.has(c)
/** "Acira always asks before “Pay or buy”. That cannot be turned off." One sentence per kind of action. */
export const lockedSentence = (c: ActionClass | '*'): string => tr(lockedAsBlock(c) ? 'rc.lockedBlock' : 'rc.lockedAsk', { what: classLabel(c) })

/** Why a kind of action can never change, in the person's language: its own sentence (rs.why.*), else the generic one. */
export function floorWhy(c: ActionClass | '*'): string {
  const id = `rs.why.${c}` as MessageId
  const words = tr(id)
  return words !== id ? words : lockedSentence(c)
}

// ---- sites ---------------------------------------------------------------------------------------------------------------------------------------------

/** What the person typed, as a site: "https://www.Example.com/path" gives "example.com". Null when it is not a website name. */
export function siteFromInput(text: string): string | null {
  const raw = text.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '')
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(raw) ? raw : null
}

/** The site as the person names it: no scheme, no port, no wildcard ("http://shop.test:8080" and "https://shop.test" are one site to read). */
export const siteKey = (origin: string): string => hostOf(origin).replace(/^\*\./, '').replace(/:\d+$/, '')

export interface SiteGroup {
  key: string
  /** What the chip says: one site, the host only (FIX-3: a port is never shown, "shop.test:8080" and "shop.test" are one site to read). */
  label: string
  /** What an allow-list stores for the site: the plan's own origin with the plainest host (one without a port when there is one, so the entry still matches every origin of the site that was listed). */
  store: string
  /** Every origin of the plan that is this site: removing the site removes all of them. */
  origins: string[]
}
/** The sites of a plan, one per name (the plan can list the same site as the task card saw it and as a tab opened it). */
export function siteGroups(origins: readonly string[]): SiteGroup[] {
  const by = new Map<string, string[]>()
  for (const o of origins) {
    const k = siteKey(o)
    if (k) by.set(k, [...(by.get(k) ?? []), o])
  }
  return [...by.entries()].map(([key, list]) => {
    const store = [...list].sort((a, b) => hostOf(a).length - hostOf(b).length)[0]!
    return { key, label: siteLabel(store), store, origins: list }
  })
}

/** "amazon.com, ebay.com" (or "amazon.com and ebay.com", in the language's own way): the hosts of some sites, each once. */
export const sitesWords = (sites: readonly string[]): string => listOf(siteGroups(sites).map((g) => g.label))

const sameSite = (a: string, b: string): boolean => siteKey(a) === siteKey(b)

// ---- rows ----------------------------------------------------------------------------------------------------------------------------------------------

/** The kind of action in words: the catalog's name for it, else the core's own label. */
export function whatOf(row: Pick<PlanRowView, 'actionClass' | 'label'> & { limit?: string }): string {
  const id = `say.row.${row.actionClass}` as MessageId
  const words = row.actionClass === '*' ? tr('say.rule.everything') : tr(id)
  const what = words !== id ? words : row.label || classLabel(row.actionClass)
  return row.limit ? `${what} ${tr('rl.s.upTo', { amount: row.limit })}` : what // GUARD RULES2: "Pay or buy up to $200"
}

/** The scope first: "On amazon.com: Click buttons and links" / "On every site: Open a new website". */
export function rowName(row: Pick<PlanRowView, 'actionClass' | 'label' | 'site'> & { limit?: string }): string {
  return row.site ? tr('rs.onSite', { site: hostOf(row.site), what: whatOf(row) }) : tr('rs.onAll', { what: whatOf(row) })
}

/** The whole sentence of a row, for assistive tech and the report: "On amazon.com: Click buttons and links → Allow". */
export const rowSentence = (row: Pick<PlanRowView, 'actionClass' | 'label' | 'site'>, decision: Decision): string => tr('rs.then', { name: rowName(row), decision: decisionWord(decision) })

export type Group = 'free' | 'ask' | 'never'
export const GROUPS: readonly Group[] = ['free', 'ask', 'never']
export const groupOf = (d: Decision): Group => (d === 'allow' ? 'free' : d === 'ask' ? 'ask' : 'never')
/** Will do without asking / Will ask you first / Won't do. A row stays in its group until it is saved (a row that moves under the person's finger is not smooth). */
export function groupRows(rows: readonly PlanRowView[]): Record<Group, PlanRowView[]> {
  const out: Record<Group, PlanRowView[]> = { free: [], ask: [], never: [] }
  for (const r of rows) out[groupOf(r.decision)].push(r)
  return out
}

export const rowKey = (r: { actionClass: string; site?: string }): string => `${r.actionClass}|${r.site ?? ''}`

// ---- the person's unsaved edits ------------------------------------------------------------------------------------------------------------------------

export interface Draft {
  /** Sites of the plan the person took away (origins as the plan lists them): the agent loses them at once. */
  removeSites: string[]
  /** Sites given back or added (hosts or origins): a loosening. */
  addSites: string[]
  /** The chat's allow-list is lifted: a loosening. */
  liftOnly: boolean
  /** The person limits the chat to the sites it has now ("Only use these sites"): an allow-list, a tightening. */
  setOnly: boolean
  /** Rows of the plan with a decision other than the plan's (only the ones that differ). */
  rows: Record<string, Decision>
  /** Saved rules (Always) with a decision other than the saved one, by rule id. */
  saved: Record<string, Decision>
  /** Saved allow-lists the person removes, by rule id. */
  dropSaved: string[]
}
export const emptyDraft = (): Draft => ({ removeSites: [], addSites: [], liftOnly: false, setOnly: false, rows: {}, saved: {}, dropSaved: [] })
export const draftIsEmpty = (d: Draft): boolean => d.removeSites.length === 0 && d.addSites.length === 0 && !d.liftOnly && !d.setOnly && Object.keys(d.rows).length === 0 && Object.keys(d.saved).length === 0 && d.dropSaved.length === 0

export const toggle = (list: readonly string[], item: string): string[] => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item])

/** Sets a row's decision in the draft; the plan's own decision clears the edit. */
export function withRow(draft: Draft, row: PlanRowView, decision: Decision): Draft {
  const rows = { ...draft.rows }
  if (decision === row.decision) delete rows[rowKey(row)]
  else rows[rowKey(row)] = decision
  return { ...draft, rows }
}
export function withSaved(draft: Draft, id: string, before: Decision, decision: Decision): Draft {
  const saved = { ...draft.saved }
  if (decision === before) delete saved[id]
  else saved[id] = decision
  return { ...draft, saved }
}

export interface StagedRow { row: PlanRowView; before: Decision; after: Decision }
/** The rows the person has changed, with their old and new decision. */
export const stagedRows = (view: PlanView, draft: Draft): StagedRow[] =>
  view.rows.flatMap((row) => {
    const after = draft.rows[rowKey(row)]
    return after && !row.locked && after !== row.decision ? [{ row, before: row.decision, after }] : []
  })

/** The change of the plan the sheet sends on Save: only what differs. A removed site that was also staged as added is neither. */
export function toChange(view: PlanView, draft: Draft): PlanChange {
  const change: PlanChange = {}
  if (draft.removeSites.length > 0) change.removeSites = [...draft.removeSites]
  const add = draft.addSites.filter((s) => !draft.removeSites.some((r) => sameSite(r, s)))
  if (add.length > 0) change.addSites = add
  if (draft.liftOnly) change.only = null
  // "Only use these sites": the sites the chat has once the person's other edits are in (the ones taken away are not on the list)
  if (draft.setOnly && !draft.liftOnly) {
    // one entry per site (FIX-3): the plan can list a site as the task card saw it and as a tab opened it; the list keeps the plainest of its origins
    const keep = siteGroups([...view.sites.filter((s) => !draft.removeSites.some((r) => sameSite(r, s))), ...add]).map((g) => g.store)
    if (keep.length > 0) change.only = keep
  }
  const rows = stagedRows(view, draft).map(({ row, after }) => ({ actionClass: row.actionClass, ...(row.site ? { site: row.site } : {}), decision: after }))
  if (rows.length > 0) change.rows = rows
  return change
}
export const hasPlanChange = (c: PlanChange): boolean => !!(c.removeSites?.length || c.addSites?.length || c.only === null || c.only?.length || c.rows?.length)

/** True when any edit lets Acira do more than before (a site given back, a limit lifted, a decision toward Allow, a saved limit removed). The Save button then says so. */
export function loosensDraft(view: PlanView, draft: Draft, saved: readonly StoredRule[]): boolean {
  if (draft.addSites.length > 0 || draft.liftOnly || draft.dropSaved.length > 0) return true
  if (stagedRows(view, draft).some((s) => RANK[s.after] < RANK[s.before])) return true
  return Object.entries(draft.saved).some(([id, after]) => {
    const rule = saved.find((r) => r.id === id)
    return !!rule && RANK[after] < RANK[rule.decision]
  })
}

/** The row as rules.backtest takes it: "if this rule were added" (a task rule has no stored id). */
export function effectRuleOfRow(row: PlanRowView, decision: Decision): EffectRule {
  return { scope: row.site ? 'website' : 'general', ...(row.site ? { origin: hostOf(row.site) } : {}), actionClass: row.actionClass, decision }
}

// ---- the report after Save ---------------------------------------------------------------------------------------------------------------------------

export interface SaveWords {
  /** What reached the task and the chat, in plain words. */
  done: string[]
  /** What the core refused (and why), shown plainly. */
  refused: string[]
}

/** The PlanReport in plain words: "Acira closed its tab on amazon.com", "One step had already been sent: it went through", "2 questions on amazon.com were withdrawn", what was refused. */
export function reportWords(r: PlanReport): SaveWords {
  const done: string[] = []
  for (const t of r.tightened) {
    const site = sitesWords(t.sites)
    if (site && t.closed > 0) done.push(tr('rs.rep.closed', { site }))
    if (site && t.released > 0) done.push(tr('rs.rep.released', { site }))
    if (site && t.withdrawn > 0) done.push(tr('rs.rep.withdrawn', { count: t.withdrawn, site }))
    if (t.cancelled > 0) done.push(tr('rs.rep.cancelled', { count: t.cancelled }))
    if (t.sent.length > 0) done.push(tr('rs.rep.sent', { count: t.sent.length }))
  }
  if (r.rows > 0) done.push(tr('rs.rep.rows', { count: r.rows }))
  const refused = r.refused.map((x) => {
    const what = x.site ? hostOf(x.site) : x.actionClass ? classLabel(x.actionClass) : ''
    if (x.why === 'locked') return tr('rs.ref.locked', { what: x.actionClass ? classLabel(x.actionClass) : what })
    if (x.why === 'saved_block') return tr('rs.ref.savedBlock', { site: what })
    if (x.why === 'allow_list') return tr('rs.ref.allowList', { site: what })
    return tr('rs.ref.invalid', { what })
  })
  if (done.length === 0 && refused.length === 0) done.push(tr('rs.rep.saved'))
  return { done, refused }
}
