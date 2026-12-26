// SPDX-License-Identifier: AGPL-3.0-only
// PAR-U3: what the Subagents block and a helper's own view say, derived from the run's events (nothing else: no guess, no model text beyond the helper's own lines, which are plain text).
// The interaction model (one count line, rows grouped by what the person must do, a transcript that opens only on a click, a question shown in the main chat with a View link, Stop per row
// with a confirm) follows OpenClaw's Subagents panel and opencode's subagent view (both MIT; behaviour only, the code here is this product's own).
import type { StepEvent } from '@contracts'
import { isTerminal, pendingApprovalIds, type RunView, type TimelineItem, type WorkerView } from '../state/runs'
import { stripInvisible } from '../ui/safeText'
import { tr } from '../ui/tr'
import { appStore } from '../state/app'
import { aiNameOf } from '../features/model/aiIdentity'
import { workerSite } from './HelpersStrip'
import { stepWords } from './format'
import { countsAsStep } from './stepCount'

/** The states a helper's row can be in, in the words of what the person must do (OpenClaw / Claude's agent view: needs you first). */
export type SubState = 'needs' | 'working' | 'stopping' | 'waiting' | 'done' | 'stopped' | 'failed'

/** How many rows show before "Show all" (opencode six, 1Code five; this panel is narrow). A row that needs the person is never folded away. */
export const SUBAGENT_ROWS_SHOWN = 4

const READING_KINDS = new Set<StepEvent['kind']>(['read', 'snapshot', 'grep', 'screenshot', 'diff', 'wait'])
const GOAL_MAX = 60
const LINE_MAX = 140
const SITE_MAX = 60

/**
 * DSNB6: a helper writes its lines in markdown ("the [Books to Scrape homepage](https://…) shows…"); a row of the Subagents block is one plain line. Link labels only (the address is dropped, never a live link),
 * the words of bold, italic, strike and code, no list, heading or quote marks.
 * DSNB7: the runtime cuts a helper's line to a length BEFORE it reaches the panel, so the tail can be unfinished: "[label](https://sho", "[label](", "[label]", "[label", "**bold", "`code". The label stays, the rest of
 * the mark goes (no half link, no stray mark in a row).
 */
export function stripMarkdownInline(text: string): string {
  return text
    .replace(/(^|\n)[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+•][ \t]+|\d{1,3}[.)][ \t]+)/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)\s]*$/, '$1') // an address cut short (never has a space)
    .replace(/!?\[([^\]]*[\p{L}\p{N}][^\]]{2,})\][ \t]*$/u, '$1') // the label closed, the "(" cut off
    .replace(/!?\[([^\]]*)$/, '$1') // the label never closed
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/<((?:https?|mailto):[^>\s]+)>/gi, '$1')
    .replace(/`{1,3}([^`]+)`{1,3}/g, '$1')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_([^_\n]+)_(?![\w_])/g, '$1$2')
    .replace(/\*\*|~~|`+/g, '') // a bold, strike or code mark that never closed
}

/** One line of plain text from words that came from a page or a model: no invisible characters, no markdown marks, one space between words, cut. Rendered as text only. */
export function plainLine(text: unknown, max = LINE_MAX): string {
  const s = stripMarkdownInline(stripInvisible(typeof text === 'string' ? text : '')).replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

const cleanSite = (s: unknown): string | undefined => {
  const host = plainLine(s, 200).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').slice(0, SITE_MAX)
  return host || undefined
}

/** The number of "Helper n" (the runtime's own label), the part the panel words in the person's language. */
export function helperNo(w: Pick<WorkerView, 'label'>): number | undefined {
  const m = /(\d+)\s*$/.exec(w.label ?? '')
  return m ? Number(m[1]) : undefined
}

/** "Helper 2" in the person's language. DSNB8 P4: the lead worker (number 0, or none) is the agent itself, so it carries the agent's own name, never "Helper 0". */
export function helperName(w: Pick<WorkerView, 'label'>): string {
  const n = helperNo(w)
  if (n === 0) return aiNameOf(appStore.get()) || 'Acira'
  return n !== undefined ? tr('pn.run.SubagentsBlock.helperN', { n }) : plainLine(w.label, 30) || tr('pn.run.SubagentsBlock.helperN', { n: '' }).trim()
}

/** The row's label: the sub-task's own short label (3 to 5 words, checked by the core), else "Helper n". */
export function helperLabel(w: Pick<WorkerView, 'label' | 'goal'>): string {
  return plainLine(w.goal, GOAL_MAX) || helperName(w)
}

/** The host a helper works on: what the lead told it, else where its latest step went. */
export function helperSite(run: RunView, w: WorkerView): string | undefined {
  return cleanSite(w.site) ?? cleanSite(workerSite(run, w.workerId))
}

const asksOf = (run: RunView, workerId: string): string[] => pendingApprovalIds(run).filter(id => run.approvals[id]?.request.workerId === workerId)

/** A helper's state, from the run's events. A helper that was still live when its run ended never got its own end event: it is shown stopped, never working. */
export function helperState(run: RunView, w: WorkerView, stoppingByPerson = false): SubState {
  switch (w.state) {
    case 'done': return 'done'
    case 'error': return 'failed'
    case 'stopped': case 'interrupted': return 'stopped'
  }
  if (isTerminal(run.state)) return 'stopped'
  if (run.state === 'stopping' || w.state === 'stopping' || stoppingByPerson) return 'stopping'
  if (asksOf(run, w.workerId).length > 0 || w.state === 'awaiting_approval' || w.state === 'awaiting_rules' || w.state === 'user_control') return 'needs'
  if (w.state === 'idle') return 'waiting'
  return 'working'
}

export const isLiveState = (s: SubState): boolean => s === 'needs' || s === 'working' || s === 'waiting'

/** The newest thing a helper did or said: its latest step in the product's own words, or the line it wrote after it. */
export function helperLatest(run: RunView, w: WorkerView): { text: string; reading: boolean } | undefined {
  let stepSeq = -1
  let step: StepEvent | undefined
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind === 'step' && t.step.workerId === w.workerId) { step = t.step; stepSeq = t.seq; break }
  }
  const said = w.says?.at(-1)
  if (said && said.seq > stepSeq) { const text = plainLine(said.text); if (text) return { text, reading: false } }
  if (!step) return undefined
  const text = plainLine(stepWords(step))
  return text ? { text, reading: READING_KINDS.has(step.kind) } : undefined
}

export interface SubRow {
  workerId: string
  /** 1 for "Helper 1"; the order inside a group. */
  no: number
  /** "Helper 2" in the person's language. */
  name: string
  /** The row's label (the sub-task's own words, else the name). */
  label: string
  site?: string
  state: SubState
  /** What line 2 says after the site: the live last line, or the result's first line. Absent = the state's own fixed words. */
  line?: string
  /** The line is a read step (the lights scan instead of loading). */
  reading: boolean
  startedAt?: number
  endedAt?: number
  /** DSNB5 1: the steps this helper has taken, counted from the run's own step events (nothing new from the runtime). */
  steps: number
}

const RANK: Record<SubState, number> = { needs: 0, working: 1, stopping: 1, waiting: 2, done: 3, stopped: 3, failed: 3 }

/** Every helper of the run as a row, grouped Needs you, Working, Waiting, then the ended ones; inside a group by helper number. `stopping` = workers the person pressed Stop on and whose end has not arrived. */
export function buildSubRows(run: RunView, stopping: ReadonlySet<string> = new Set()): SubRow[] {
  const stepsOf = new Map<string, number>()
  for (const t of run.timeline) if (t.kind === 'step' && t.step.workerId && countsAsStep(t.step)) stepsOf.set(t.step.workerId, (stepsOf.get(t.step.workerId) ?? 0) + 1)
  const rows = Object.values(run.workers).map((w, i): SubRow => {
    const state = helperState(run, w, stopping.has(w.workerId))
    const latest = state === 'working' || state === 'needs' ? helperLatest(run, w) : undefined
    const result = state === 'done' || state === 'failed' || state === 'stopped' ? plainLine(w.resultLine, 120) : ''
    const site = helperSite(run, w)
    return {
      workerId: w.workerId, no: helperNo(w) ?? i + 1, name: helperName(w), label: helperLabel(w), ...(site ? { site } : {}), state,
      ...(latest ? { line: latest.text } : result ? { line: result } : {}), reading: !!latest?.reading, steps: stepsOf.get(w.workerId) ?? 0,
      ...(w.startedAt !== undefined ? { startedAt: w.startedAt } : {}), ...(w.endedAt !== undefined ? { endedAt: w.endedAt } : {}),
    }
  })
  return rows.sort((a, b) => RANK[a.state] - RANK[b.state] || a.no - b.no)
}

export interface SubCounts { needs: number; working: number; waiting: number; done: number; stopped: number; failed: number }
export function subCounts(rows: readonly SubRow[]): SubCounts {
  const c: SubCounts = { needs: 0, working: 0, waiting: 0, done: 0, stopped: 0, failed: 0 }
  for (const r of rows) {
    if (r.state === 'needs') c.needs++
    else if (r.state === 'working') c.working++
    else if (r.state === 'waiting') c.waiting++
    else if (r.state === 'done') c.done++
    else if (r.state === 'failed') c.failed++
    else c.stopped++ // stopped, and stopping (it is on its way there)
  }
  return c
}

/** The rows that show before "Show all": the first few in group order, never fewer than the ones that need the person. */
export function shownRows(rows: readonly SubRow[], all: boolean): SubRow[] {
  if (all) return [...rows]
  const needs = rows.filter(r => r.state === 'needs').length
  return rows.slice(0, Math.max(SUBAGENT_ROWS_SHOWN, needs))
}

// ---- a helper's own transcript ------------------------------------------------------------------------------------------------

export type HelperItem =
  | { kind: 'step'; key: string; seq: number; step: StepEvent }
  | { kind: 'say'; key: string; seq: number; text: string }
  | { kind: 'ask'; key: string; seq: number; approvalId: string }

/** What the helper did, said and asked, in the order it happened (the run's own sequence numbers). Read-only; nothing here can act. */
export function helperTranscript(run: RunView, workerId: string): HelperItem[] {
  const items: HelperItem[] = []
  for (const t of run.timeline as TimelineItem[]) {
    if (t.kind === 'step' && t.step.workerId === workerId) items.push({ kind: 'step', key: t.key, seq: t.seq, step: t.step })
    else if (t.kind === 'approval' && run.approvals[t.approvalId]?.request.workerId === workerId) items.push({ kind: 'ask', key: t.key, seq: t.seq, approvalId: t.approvalId })
  }
  for (const s of run.workers[workerId]?.says ?? []) {
    const text = plainLine(s.text, 400)
    if (text) items.push({ kind: 'say', key: `say:${s.seq}`, seq: s.seq, text })
  }
  return items.sort((a, b) => a.seq - b.seq)
}
