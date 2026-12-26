// SPDX-License-Identifier: AGPL-3.0-only
// act.steps batching (parity audit #2): the model sends a whole dependent sequence in ONE call
// (open menu -> pick option -> submit) instead of one model round trip per page change.
//
// This file is the SHARED expander. B's tool adapter and G's MCP gateway both call `runSteps`. It never touches the
// page and never calls a tool's run() itself: every step becomes an ordinary single call (`act`, `wait`, `grep`)
// through the `call` callback, which is the dispatcher (policy gate, approvals, quarantine, ledger, budgets, Stop).
//
// Invariants (the security argument):
//  - a batch is only a sequence of ordinary dispatcher calls: no step can do anything a single call cannot, and every
//    step is gated, logged and approved individually (one ledger row per step; an Ask suspends the batch at exactly
//    that step because the step's dispatch simply awaits the answer);
//  - steps have NO variables: nothing a step returns is ever substituted into a later step, so page data cannot flow
//    into a write inside a batch (taint is unchanged);
//  - the batch stops at the first block, denial, error, failed expectation or Stop; later steps are NOT sent and the
//    result says so;
//  - an element can be addressed by `ref` (from the latest snapshot) or by `target:{role,name,nth?}`, resolved at run
//    time against a fresh capture right before the step, so it survives the navigations earlier steps cause.

import { z } from 'zod'
import type { ToolErr, ToolErrorCode, ToolResult } from '../contracts'

export const BATCH_MAX_STEPS = 12

const REF = z.string().regex(/^e\d+$/, 'refs look like e12 (from the snapshot)')

const targetSchema = z
  .object({
    role: z.string().min(1).max(40).describe('ARIA role as shown in the snapshot, e.g. link, button, textbox, checkbox, menuitem, option.'),
    name: z.string().max(300).optional().describe('Accessible name (the quoted text in the snapshot); matched case-insensitively as a substring, exact matches win.'),
    nth: z.number().int().min(1).max(50).optional().describe('1-based pick when several elements match.'),
  })
  .strict()

const expectSchema = z
  .object({
    text: z.string().min(1).max(300).optional().describe('This text must be on the page after the step.'),
    url: z.string().min(1).max(300).optional().describe('The tab URL must contain this after the step.'),
    gone: z.string().min(1).max(300).optional().describe('This text must NOT be on the page after the step.'),
  })
  .strict()
  .refine((e) => e.text !== undefined || e.url !== undefined || e.gone !== undefined, { message: 'expect needs text, url or gone' })

const ACT_KINDS = ['click', 'type', 'fill', 'select', 'press', 'scroll', 'hover', 'focus', 'check', 'uncheck', 'drag'] as const

/** One step. Default tool is act. Same fields as the single-call tools, plus `target` and `expect`. */
export const batchStepSchema = z
  .object({
    tool: z.enum(['act', 'wait', 'grep', 'read']).optional().describe('Default "act".'),
    // act
    kind: z.enum(ACT_KINDS).optional(),
    ref: REF.optional(),
    target: targetSchema.optional(),
    text: z.string().max(10_000).optional(),
    fields: z.array(z.object({ ref: REF, text: z.string().max(10_000) }).strict()).min(1).max(20).optional(),
    key: z.string().max(40).optional(),
    direction: z.enum(['up', 'down', 'left', 'right']).optional(),
    amount: z.number().int().min(1).max(30).optional(),
    targetRef: REF.optional(),
    clear: z.boolean().optional(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
    diff: z.enum(['full', 'summary', 'none']).optional(),
    // wait
    for: z.enum(['text', 'url', 'networkIdle', 'time']).optional(),
    value: z.string().max(500).optional(), // one type (Gemini: no type lists); a number is turned into text by the call repair
    timeout: z.number().int().min(100).max(30_000).optional(),
    // grep
    pattern: z.string().min(1).max(300).optional(),
    over: z.enum(['ax', 'content']).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    // read
    format: z.enum(['markdown', 'text', 'links']).optional(),
    selector: z.string().max(300).optional(),
    offset: z.number().int().min(0).optional(),
    // all
    expect: expectSchema.optional().describe('After this step the page must show this; otherwise the batch stops here.'),
  })
  .strict()

export const batchStepsSchema = z.array(batchStepSchema).min(1).max(BATCH_MAX_STEPS)

/** Optional extra observation appended to a SUCCESSFUL batch result. */
export const batchReturnSchema = z
  .object({
    grep: z.string().min(1).max(300).optional().describe('Regex to search for on the page when the batch is done.'),
    over: z.enum(['ax', 'content']).optional().describe('grep scope (default content).'),
    read: z.boolean().optional().describe('Return the page text as markdown instead of grepping.'),
  })
  .strict()
  .refine((r) => r.grep !== undefined || r.read === true, { message: 'return needs grep or read:true' })

export type BatchStep = z.infer<typeof batchStepSchema>
export type BatchReturn = z.infer<typeof batchReturnSchema>

/** Drop-in description for the `steps` argument of the act tool. */
export const BATCH_STEPS_DESCRIPTION =
  `A sequence of up to ${BATCH_MAX_STEPS} steps run in order in ONE call (instead of one call per step). Each step is an act (default; kind + ref or target), a wait, a grep or a read. Address an element by "ref" (from the latest snapshot) or by "target":{role,name,nth?}, which is looked up when the step runs and so works for elements that only exist after an earlier step (a menu item, the next page's button). Add expect:{text|url|gone} to stop the batch when the page did not react. The batch stops at the first block, denial, error or failed expectation and reports which step and what the page shows; later steps are not sent. Do not put data you expect to read from the page mid-batch into a step.`

/**
 * act's `kind` is optional in the schema (it is not needed when `steps` is given), so small models drop it:
 * {fields:[...]} or {ref:'e5'} or {key:'Enter'}. The intent is unambiguous in those shapes; infer it. Used for a whole act call
 * (agent/repair.ts) and for each step of a batch (runSteps).
 */
export function inferActKind(args: unknown): string | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const a = args as Record<string, unknown>
  if (a.kind !== undefined || a.steps !== undefined) return undefined
  if (Array.isArray(a.fields) && a.fields.length > 0) return 'fill'
  if (typeof a.key === 'string') return 'press'
  if (typeof a.direction === 'string' || typeof a.until === 'string') return 'scroll'
  if (typeof a.targetRef === 'string') return 'drag'
  const el = a.ref !== undefined || a.target !== undefined
  if (el && a.text !== undefined) return 'fill'
  if (el) return 'click'
  return undefined
}

/**
 * Returns a copy of a zod `act` schema that also accepts `steps` (and `return`) and no longer requires `kind` when
 * steps is given. A no-op when the schema already has `steps` (once A adds it to act.ts) or is not an act-shaped zod
 * object. The model-facing JSON schema is derived from the returned schema.
 */
export function withStepsSchema(schema: unknown): unknown {
  const s = schema as { shape?: Record<string, any>; _zod?: { def?: { shape?: Record<string, any> } } } | undefined
  const shape = s?.shape ?? s?._zod?.def?.shape
  if (!shape || 'steps' in shape || !('kind' in shape)) return schema
  return z
    .object({
      ...shape,
      kind: shape.kind.optional(),
      steps: batchStepsSchema.optional().describe(BATCH_STEPS_DESCRIPTION),
      return: batchReturnSchema.optional(),
    })
    .strict()
    .refine((a: { kind?: unknown; steps?: unknown }) => a.kind !== undefined || a.steps !== undefined, { message: 'act needs "kind" or "steps"' })
}

// ---------------------------------------------------------------------------------------------
// runSteps
// ---------------------------------------------------------------------------------------------

/** Passed with every step call so the runtime can group ledger rows and label approvals "Step 3 of 5". */
export interface BatchMeta {
  id: string
  /** 1-based. */
  index: number
  total: number
  /** What this call is for: a step of the batch, a target lookup for a step, an expectation check, or the closing read. */
  purpose: 'step' | 'resolve' | 'expect' | 'return' | 'outline'
  /**
   * S2 (AP-8): the args of the LATER click steps of this batch that address an element by ref (no lookup needed). The dispatcher may
   * list them on ONE approval card with this step when they are the same locked kind of action on the same page; each is still its
   * own call later, re-checked against its own digest and consumed once. Never used to run anything.
   */
  peers?: Array<Record<string, unknown>>
  /**
   * SPEED5 LIGHT: this step is a field entry (fill / type) and a later step of the batch acts too: the entry settles lightly and keeps its value check; the last action of the batch settles in full.
   * Only a wait is shortened: the step is gated, judged and logged exactly as any other call.
   */
  light?: boolean
}

export type StepCall = (tool: string, args: Record<string, unknown>, meta: BatchMeta) => Promise<ToolResult>

export interface RunStepsOptions {
  steps: ReadonlyArray<BatchStep>
  /** Extra observation after a fully successful batch. */
  ret?: BatchReturn
  /** Default tab for every step (the act call's own `tab`). */
  tab?: string
  /** One ORDINARY single call through the dispatcher. Never the tool's run(). */
  call: StepCall
  signal?: AbortSignal
  batchId: string
  /** True when the act tool itself resolves `target` (A shipped it): pass targets through untouched. Default false. */
  nativeTargets?: boolean
  /** Return an error to stop before the next step (budget, lease, ...). Checked before every step. */
  shouldStop?: () => ToolErr | undefined
}

export interface StepReport {
  index: number
  summary: string
  ok: boolean
  delivery: ToolResult['delivery']
  code?: ToolErrorCode
  /** First line / short text of the step's result. */
  detail: string
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Like clip, but SAYS it was cut: a model that sees the first part of a page with no marker takes it for the whole page and guesses. */
function clipSaying(s: string, n: number, how: string): string {
  if (s.length <= n) return s
  return `${s.slice(0, n)}\n[... cut: ${s.length - n} more characters not shown. ${how}]`
}
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function textOf(result: ToolResult): string {
  if (!result.ok) return result.message
  const d = result.data as { text?: unknown; diff?: unknown } | string | undefined
  if (typeof d === 'string') return d
  if (d && typeof d === 'object') {
    const parts = [typeof d.text === 'string' ? d.text : '', typeof d.diff === 'string' ? d.diff : ''].filter(Boolean)
    if (parts.length > 0) return parts.join('\n')
    try {
      return JSON.stringify(d)
    } catch {
      return ''
    }
  }
  return ''
}

function describeStep(step: BatchStep): string {
  const tool = step.tool ?? 'act'
  if (tool === 'wait') return `wait ${step.for ?? ''}${step.value !== undefined ? ` ${String(step.value)}` : ''}`.trim()
  if (tool === 'grep') return `grep ${step.over ?? 'ax'} /${clip(step.pattern ?? '', 40)}/`
  if (tool === 'read') return `read ${step.format ?? 'markdown'}${step.selector ? ` ${clip(step.selector, 40)}` : ''}`
  const where = step.target ? `${step.target.role}${step.target.name ? ` "${clip(step.target.name, 40)}"` : ''}` : step.ref ?? (step.fields ? `${step.fields.length} fields` : '')
  const what = step.text !== undefined && step.kind !== 'press' ? ` "${clip(step.text, 30)}"` : step.key ? ` ${step.key}` : ''
  return `${step.kind ?? 'act'} ${where}${what}`.trim()
}

function err(code: ToolErrorCode, message: string, delivery: ToolResult['delivery'] = 'not_sent'): ToolErr {
  return { ok: false, delivery, code, message, retryable: false }
}

interface AxLine {
  ref: string
  role: string
  name: string
  line: string
}

/** Parses ax snapshot lines like `  - link "Travel" [ref=e12]: "value"`. */
export function parseAxLines(text: string): AxLine[] {
  const out: AxLine[] = []
  for (const raw of text.split('\n')) {
    const m = raw.match(/^\s*-\s*([A-Za-z][\w-]*)\s+"((?:[^"\\]|\\.)*)"[^\n]*?\[ref=(e\d+)\]/)
    if (m) out.push({ role: m[1], name: m[2], ref: m[3], line: raw.trim() })
    else {
      const bare = raw.match(/^\s*-\s*([A-Za-z][\w-]*)\b[^\n]*?\[ref=(e\d+)\]/)
      if (bare) out.push({ role: bare[1], name: '', ref: bare[2], line: raw.trim() })
    }
  }
  return out
}

type Resolved = { ok: true; ref: string } | { ok: false; error: ToolErr }

/** Resolves target:{role,name,nth?} to a ref with one fresh `grep over ax` (an ordinary dispatcher call). */
async function resolveTarget(step: BatchStep, tab: string | undefined, call: StepCall, meta: BatchMeta): Promise<Resolved> {
  const t = step.target!
  const role = t.role.toLowerCase()
  const pattern = `-\\s*${escapeRegex(t.role)}\\b${t.name ? `[^\\n]*${escapeRegex(t.name)}` : ''}`
  const res = await call('grep', { ...(tab ? { tab } : {}), pattern, over: 'ax', limit: 60 }, { ...meta, purpose: 'resolve' })
  if (!res.ok) return { ok: false, error: res }
  const lines = parseAxLines(textOf(res)).filter((l) => l.role.toLowerCase() === role)
  const wanted = (t.name ?? '').trim().toLowerCase()
  let matches = wanted ? lines.filter((l) => l.name.toLowerCase().includes(wanted)) : lines
  const exact = wanted ? matches.filter((l) => l.name.trim().toLowerCase() === wanted) : []
  if (exact.length > 0) matches = exact
  const label = `${t.role}${t.name ? ` "${t.name}"` : ''}`
  if (matches.length === 0) {
    let pool = lines
    if (wanted && pool.length === 0) {
      // The named grep found nothing: list what IS there with one more read-only call (role only).
      const more = await call('grep', { ...(tab ? { tab } : {}), pattern: `-\\s*${escapeRegex(t.role)}\\b`, over: 'ax', limit: 8 }, { ...meta, purpose: 'resolve' })
      if (more.ok) pool = parseAxLines(textOf(more)).filter((l) => l.role.toLowerCase() === role)
    }
    const sample = pool.slice(0, 5).map((l) => `${l.role} "${clip(l.name, 40)}" [ref=${l.ref}]`)
    return {
      ok: false,
      error: err('element_not_found', `No ${label} on the page right now${sample.length ? `; ${t.role} elements present: ${sample.join(', ')}` : ''}.`),
    }
  }
  if (t.nth !== undefined) {
    const pick = matches[t.nth - 1]
    if (!pick) return { ok: false, error: err('element_not_found', `Only ${matches.length} ${label} found, nth ${t.nth} does not exist.`) }
    return { ok: true, ref: pick.ref }
  }
  if (matches.length > 1) {
    const cands = matches.slice(0, 6).map((l, i) => `${i + 1}: ${l.role} "${clip(l.name, 50)}" [ref=${l.ref}]`)
    return { ok: false, error: err('invalid_args', `${matches.length} elements match ${label}. Add nth or a more specific name. Candidates: ${cands.join('; ')}.`) }
  }
  return { ok: true, ref: matches[0].ref }
}

/** Checks an `expect` with ordinary read calls. Returns an error describing the unmet expectation, or undefined. */
async function checkExpect(step: BatchStep, tab: string | undefined, call: StepCall, meta: BatchMeta): Promise<ToolErr | undefined> {
  const e = step.expect
  if (!e) return undefined
  const base = tab ? { tab } : {}
  const m: BatchMeta = { ...meta, purpose: 'expect' }
  if (e.text !== undefined) {
    // wait polls up to its timeout; a timeout is not an error, `matched` tells.
    const r = await call('wait', { ...base, for: 'text', value: e.text, timeout: 4_000 }, m)
    if (!r.ok) return r
    const matched = (r.data as { matched?: boolean } | undefined)?.matched
    if (matched === false) return err('timeout', `Expected the text "${clip(e.text, 80)}" on the page but it did not appear within 4 s.`, 'done')
  }
  if (e.url !== undefined) {
    const r = await call('wait', { ...base, for: 'url', value: e.url, timeout: 4_000 }, m)
    if (!r.ok) return r
    const matched = (r.data as { matched?: boolean } | undefined)?.matched
    if (matched === false) return err('timeout', `Expected the URL to contain "${clip(e.url, 80)}" but it does not.`, 'done')
  }
  if (e.gone !== undefined) {
    const r = await call('grep', { ...base, pattern: escapeRegex(e.gone), over: 'content', limit: 1 }, m)
    if (!r.ok) return r
    if (((r.data as { count?: number } | undefined)?.count ?? 0) > 0) return err('timeout', `Expected "${clip(e.gone, 80)}" to be gone but it is still on the page.`, 'done')
  }
  return undefined
}

function renderReport(reports: StepReport[], total: number): string {
  return reports.map((r) => `${r.index}. ${r.ok ? 'done' : 'FAILED'}: ${r.summary}${r.detail ? ` -> ${r.detail}` : ''}`).join('\n') + (reports.length < total ? '' : '')
}

/**
 * Runs the steps in order. Resolves to ONE ToolResult: ok with a per-step report (and the last step's page diff,
 * plus `ret`), or the failing step's error with the partial report, the list of steps that were NOT sent, and a
 * fresh outline of the page.
 */
export async function runSteps(o: RunStepsOptions): Promise<ToolResult> {
  const total = o.steps.length
  const reports: StepReport[] = []
  let anySent = false
  let anyUnknown = false
  let lastText = ''
  let failure: { index: number; result: ToolErr } | undefined
  // EXEC5a (nanobrowser src/agent/loop.ts `stopsBatch`, Apache-2.0, lines 140-166): a step after which the page is no longer what the later steps were written for ends the batch early
  // (not a failure: the step itself worked). navigation / new tab / dialog / a click that changed nothing and met no expectation; later ACT steps are not sent
  let softStop: { index: number; reason: string } | undefined

  for (let i = 0; i < total; i++) {
    const step = o.steps[i]
    const meta: BatchMeta = { id: o.batchId, index: i + 1, total, purpose: 'step' }
    // S2 (AP-8): later ref-addressed clicks of the batch, so one card can list them (see BatchMeta.peers)
    if ((step.tool ?? 'act') === 'act' && step.ref && !step.target && (step.kind ?? inferActKind(step)) === 'click') {
      const peers: Array<Record<string, unknown>> = []
      for (const later of o.steps.slice(i + 1)) {
        if ((later.tool ?? 'act') !== 'act' || !later.ref || later.target || (later.kind ?? inferActKind(later)) !== 'click') continue
        peers.push({ ...(o.tab ? { tab: o.tab } : {}), kind: 'click', ref: later.ref })
        if (peers.length >= 24) break
      }
      if (peers.length) meta.peers = peers
    }
    // SPEED5 LIGHT: a field entry followed by another action of this batch settles lightly (the next action works on the page as it is; the last action settles in full)
    if ((step.tool ?? 'act') === 'act') {
      const kind = step.kind ?? inferActKind(step)
      if ((kind === 'fill' || kind === 'type') && o.steps.slice(i + 1).some((later) => (later.tool ?? 'act') === 'act')) meta.light = true
    }
    const summary = describeStep(step)

    const stop = o.signal?.aborted ? err('cancelled', 'Stopped before this step started.') : o.shouldStop?.()
    if (stop) {
      failure = { index: i + 1, result: stop }
      reports.push({ index: i + 1, summary, ok: false, delivery: 'not_sent', code: stop.code, detail: stop.message })
      break
    }

    const tool = step.tool ?? 'act'
    const { tool: _t, expect: _e, target, ...rest } = step
    const inferredKind = tool === 'act' && !step.kind ? inferActKind(step) : undefined
    const args: Record<string, unknown> = { ...(o.tab ? { tab: o.tab } : {}), ...rest, ...(inferredKind ? { kind: inferredKind } : {}) }

    if (tool === 'act') {
      if (!step.kind && !inferredKind) {
        const e = err('invalid_args', `Step ${i + 1}: "kind" is required for an act step.`)
        failure = { index: i + 1, result: e }
        reports.push({ index: i + 1, summary, ok: false, delivery: 'not_sent', code: e.code, detail: e.message })
        break
      }
      if (target) {
        if (o.nativeTargets) {
          args.target = target
        } else {
          const r = await resolveTarget(step, o.tab, o.call, meta)
          if (!r.ok) {
            failure = { index: i + 1, result: r.error }
            reports.push({ index: i + 1, summary, ok: false, delivery: 'not_sent', code: r.error.code, detail: r.error.message })
            break
          }
          args.ref = r.ref
        }
      }
    }

    const result = await o.call(tool, args, meta)
    if (result.delivery === 'done' || result.delivery === 'unknown') anySent = anySent || tool === 'act'
    if (result.delivery === 'unknown') anyUnknown = true
    const text = textOf(result)
    if (!result.ok) {
      failure = { index: i + 1, result }
      reports.push({ index: i + 1, summary, ok: false, delivery: result.delivery, code: result.code, detail: clip(result.message, 240) })
      break
    }
    lastText = tool === 'act' ? text : lastText
    reports.push({
      index: i + 1,
      summary,
      ok: true,
      delivery: result.delivery,
      // grep results ARE the point of a grep step: keep them; other steps get their first line.
      detail:
        tool === 'read'
          ? clipSaying(text, 6_000, 'The read result is incomplete: call read on its own with the offset it names, or grep over "content" for the exact value you need.')
          : tool === 'grep'
            ? clipSaying(text, 2_500, 'Narrow the grep pattern to see the rest.')
            : clip(text.split('\n')[0] ?? '', 160),
    })

    const unmet = await checkExpect(step, o.tab, o.call, meta)
    if (unmet) {
      failure = { index: i + 1, result: unmet }
      reports[reports.length - 1] = { ...reports[reports.length - 1], ok: false, code: unmet.code, detail: unmet.message }
      break
    }
    if (tool === 'act' && i < total - 1) {
      const effect = (result.data as { effect?: string } | undefined)?.effect
      const next = o.steps[i + 1]
      const nextActs = next !== undefined && (next.tool ?? 'act') === 'act'
      const pressed = ['click', 'press', 'check', 'uncheck', 'select', 'drag'].includes(String(args.kind ?? ''))
      if (effect === 'dialog') softStop = { index: i + 1, reason: 'a dialog appeared' }
      else if (nextActs && effect === 'navigated') softStop = { index: i + 1, reason: 'the page navigated, so the refs of the remaining steps are from the old page' }
      else if (nextActs && effect === 'new_tab') softStop = { index: i + 1, reason: 'a new tab opened' }
      else if (nextActs && effect === 'no_change' && pressed && !step.expect) softStop = { index: i + 1, reason: 'the step changed nothing on the page and no expectation was given for it' }
      if (softStop) break
    }
  }

  const header = (done: number) => `Batch of ${total} step${total === 1 ? '' : 's'}: ${done} done`

  if (!failure && softStop) {
    const rest = softStop.index + 1 === total ? `Step ${total} was NOT sent.` : `Steps ${softStop.index + 1}-${total} were NOT sent.`
    let outline = ''
    if (!o.signal?.aborted) {
      const r = await o.call('snapshot', o.tab ? { tab: o.tab } : {}, { id: o.batchId, index: softStop.index, total, purpose: 'outline' }).catch(() => undefined)
      if (r?.ok) outline = `
Fresh page outline:
${clip(textOf(r), 6_000)}`
    }
    const text = `${header(softStop.index)}; stopped early after step ${softStop.index} of ${total}: ${softStop.reason}.
${renderReport(reports, total)}
${rest} Look at the page as it is now, then continue from there.${outline}`
    return { ok: true, delivery: anyUnknown ? 'unknown' : 'done', data: { text, batch: { id: o.batchId, total, done: softStop.index, stoppedEarly: true } } }
  }

  if (!failure) {
    let extra = ''
    if (o.ret) {
      const m: BatchMeta = { id: o.batchId, index: total, total, purpose: 'return' }
      const base = o.tab ? { tab: o.tab } : {}
      const r = o.ret.read ? await o.call('read', { ...base, format: 'markdown' }, m) : await o.call('grep', { ...base, pattern: o.ret.grep!, over: o.ret.over ?? 'content' }, m)
      extra = r.ok ? `\nReturned:\n${clipSaying(textOf(r), 6_000, 'Incomplete: call read / grep on its own for the exact value you need.')}` : `\n(return observation failed: ${r.message})`
    }
    const text = `${header(total)}.\n${renderReport(reports, total)}${lastText ? `\nPage after the last step:\n${clip(lastText, 6_000)}` : ''}${extra}`
    return { ok: true, delivery: anyUnknown ? 'unknown' : 'done', data: { text, batch: { id: o.batchId, total, done: total } } }
  }

  // Failure: partial report + what was NOT sent + a fresh outline so the model can continue without another snapshot.
  const failed = failure.result
  const done = reports.filter((r) => r.ok).length
  // A step that was refused or never started was NOT sent either; a step that ran and then failed an expectation was.
  const firstUnsent = failed.delivery === 'not_sent' ? failure.index : failure.index + 1
  const unsentText = firstUnsent > total ? '' : firstUnsent === total ? `Step ${total} was NOT sent. ` : `Steps ${firstUnsent}-${total} were NOT sent. `
  let outline = ''
  if (!o.signal?.aborted && failed.code !== 'budget_exceeded' && failed.code !== 'cancelled') {
    const r = await o.call('snapshot', o.tab ? { tab: o.tab } : {}, { id: o.batchId, index: failure.index, total, purpose: 'outline' }).catch(() => undefined)
    if (r?.ok) outline = `\nFresh page outline:\n${clip(textOf(r), 6_000)}`
  }
  const message =
    `${header(done)}; stopped at step ${failure.index} of ${total} (${failed.code}): ${failed.message}\n` +
    `${renderReport(reports, total)}\n` +
    `${unsentText}Nothing after step ${failure.index} ran.${outline}`
  return { ok: false, delivery: anySent ? (anyUnknown || failed.delivery === 'unknown' ? 'unknown' : 'done') : failed.delivery === 'unknown' ? 'unknown' : 'not_sent', code: failed.code, message, retryable: false }
}
