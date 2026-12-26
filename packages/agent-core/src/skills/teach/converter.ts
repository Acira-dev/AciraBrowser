// SPDX-License-Identifier: AGPL-3.0-only
// Recorded steps -> a skill draft the user reviews. Deterministic: no model is involved.
//   * each step becomes one plain sentence from a template (role + quoted name, never raw page text as an instruction);
//   * typed values become {{parameters}} the user confirms (masked: the panel only ever sees "12 characters");
//   * passwords, cards and codes become hand-off steps ("Acira never types these"): no value exists to keep;
//   * each step is classified with C's own classifier (the same one the gate uses when the skill runs) and the task rules are
//     derived from those classes: sending, submitting, posting, buying, subscribing, deleting ... always Ask.
// Replay is a normal agent run with this skill, so policy, quarantine and approvals apply exactly as for any task.

import type { ActionFacts, ActionClass, TargetFacts } from '../../contracts'
import { classify } from '../../policy/classify'
import type { SeedRule } from '../../mcp/ports'
import { fillTemplate, type LibraryParam } from '../library'
import { SITE_ALLOWABLE } from '../library/rules'
import { cleanText, hostOf, quotable } from './sanitize'
import type { DraftEdits, DraftParam, DraftStep, RecordedStep, Sensitivity, SkillDraftView, ValueMode } from './types'

export const MAX_TEXT = 300

/** What each class means in plain words ("this sends a message"). */
const CLASS_PHRASE: Partial<Record<ActionClass, string>> = {
  submit_form: 'submits a form',
  send_message: 'sends a message',
  post_public: 'posts publicly',
  purchase: 'buys something',
  subscribe: 'subscribes you',
  delete: 'deletes something',
  account_change: 'changes account settings',
  transfer: 'moves money',
  oauth_consent: 'grants an app access to your account',
  file_upload: 'uploads a file',
  file_download: 'downloads a file',
}

/** Classes that always get an Ask rule when a step has them. */
const ASKED: ReadonlySet<ActionClass> = new Set<ActionClass>(['submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'delete', 'account_change', 'transfer', 'oauth_consent', 'file_upload', 'file_download'])

const WORDS: Record<string, string> = {
  read: 'reading',
  navigate: 'opening pages',
  input_text: 'typing',
  select: 'choosing options',
  click: 'clicking',
  submit_form: 'submitting forms',
  send_message: 'sending messages',
  post_public: 'posting publicly',
  purchase: 'buying',
  subscribe: 'subscribing',
  delete: 'deleting',
  account_change: 'changing account settings',
  transfer: 'moving money',
  oauth_consent: 'granting app access',
  file_upload: 'uploading files',
  file_download: 'downloading files',
}

const HANDOFF_TEXT: Record<Sensitivity, string> = {
  credential: 'a password or secret is needed here. Acira never types these. Pause and ask the user to sign in (they can take over, or use a saved login).',
  payment: 'card or payment details are needed here. Acira never types these. Pause and ask the user to take over, or to use a saved card.',
  otp: 'a one-time or verification code is needed here. Acira never types these. Pause and ask the user to enter it.',
}

// -------------------------------------------------------------------------------------------------------------------
// The in-memory model (values live here, never in what the panel sees)
// -------------------------------------------------------------------------------------------------------------------

export interface ModelStep extends DraftStep {
  /** The value the user typed or chose. Memory only. Absent for hand-offs. */
  value?: string
  /** Parameter label (editable). */
  label?: string
  /** Keep the typed value as the parameter's default (off by default: values are masked). */
  keepExample: boolean
  /** Which recorded step this came from (for the class/origin). */
  origin?: string
  removed: boolean
  fieldKind?: 'text' | 'multiline'
}

export interface DraftModel {
  draftId: string
  name: string
  description: string
  startUrl?: string
  steps: ModelStep[]
  hosts: string[]
  /** origins visited, for the "without asking" site rules */
  origins: string[]
  notes: string[]
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`
}

function targetFacts(over: Partial<TargetFacts> & Pick<TargetFacts, 'role' | 'name'>): TargetFacts {
  return { ref: 't', backendNodeId: 0, isCredentialField: false, isPaymentField: false, ...over }
}

/** The class C's gate will give this step when the skill runs. */
export function classOfStep(s: RecordedStep): ActionClass | undefined {
  const origin = originOf(s.pageUrl)
  const base = { tool: 'act', effect: 'write' as const, url: s.pageUrl, ...(origin ? { origin } : {}) }
  let f: ActionFacts | undefined
  switch (s.kind) {
    case 'navigate':
      return classify({ tool: 'navigate', kind: 'navigate', effect: 'write', destinationUrl: s.url, url: s.pageUrl, ...(origin ? { origin } : {}) } as ActionFacts).actionClass
    case 'click':
    case 'check': {
      const t = s.target
      if (!t) return undefined
      f = {
        ...base,
        kind: s.kind === 'check' ? (s.checked === false ? 'uncheck' : 'check') : 'click',
        target: targetFacts({
          role: t.role,
          name: t.name,
          tagName: t.tag,
          inputType: t.type,
          ...(t.formAction ? { formAction: t.formAction } : {}),
          ...(t.formMethod ? { formMethod: t.formMethod } : {}),
          ...(t.href ? { href: t.href } : {}),
        }),
      }
      break
    }
    case 'type':
    case 'select':
    case 'upload':
    case 'press': {
      const fl = s.field
      if (!fl) return undefined
      f = {
        ...base,
        kind: s.kind === 'type' ? 'type' : s.kind === 'select' ? 'select' : s.kind === 'upload' ? 'upload' : 'press',
        ...(s.kind === 'press' ? { keys: 'Enter' } : {}),
        ...(s.kind === 'type' ? { text: '' } : {}),
        ...(s.kind === 'upload' ? { files: [] } : {}),
        target: targetFacts({
          role: fl.role || 'textbox',
          name: fl.label,
          tagName: fl.tag,
          inputType: fl.type,
          isCredentialField: s.sensitive === 'credential' || s.sensitive === 'otp',
          isPaymentField: s.sensitive === 'payment',
          ...(s.sensitive === 'otp' ? { isOtpField: true } : {}),
        }),
      }
      break
    }
    case 'submit':
      return 'submit_form'
  }
  return f ? classify(f).actionClass : undefined
}

function slug(s: string): string {
  const k = s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30)
  return /^[a-z]/.test(k) ? k : k ? `f_${k}` : 'value'
}

function uniqueKey(base: string, used: Set<string>): string {
  let k = base
  for (let i = 2; used.has(k); i++) k = `${base}_${i}`
  used.add(k)
  return k
}

function hint(s: RecordedStep): string {
  const v = s.value ?? ''
  return s.kind === 'select' ? `"${quotable(s.option, 40)}"` : `${v.length} character${v.length === 1 ? '' : 's'}`
}

// -------------------------------------------------------------------------------------------------------------------
// Convert
// -------------------------------------------------------------------------------------------------------------------

export function convertSteps(steps: RecordedStep[], o: { draftId: string; startUrl: string; today?: string }): DraftModel {
  const out: ModelStep[] = []
  const usedKeys = new Set<string>()
  const origins = new Set<string>()
  const startOrigin = originOf(o.startUrl)
  if (startOrigin) origins.add(startOrigin)
  let anyHandoff = false

  const named = (n: string | undefined) => quotable(n || 'unnamed', 60)

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!
    const cls = classOfStep(s)
    const asks = !!cls && ASKED.has(cls)
    const phrase = cls ? CLASS_PHRASE[cls] : undefined
    const askNote = asks && phrase ? ` This ${phrase}, so Acira will ask you first.` : ''
    const base = { id: s.id, kind: s.kind as DraftStep['kind'], ...(cls ? { actionClass: cls } : {}), ...(asks ? { asks: true } : {}), keepExample: false, removed: false }

    if (s.kind === 'navigate') {
      const origin = originOf(s.url)
      if (origin) origins.add(origin)
      // A navigation a click/submit/Enter caused is that action's effect: only noted when it lands on another site.
      if (s.cause !== 'user') {
        const prev = out[out.length - 1]
        const prevOrigin = originOf(steps[i - 1]?.pageUrl)
        if (prev && origin && origin !== prevOrigin) prev.text += ` The page then moves to ${quotable(`${hostOf(s.url ?? '')}`, 60)}.`
        continue
      }
      out.push({ ...base, text: `Go to ${quotable(s.url, 120)}${s.title ? ` (the page "${quotable(s.title, 50)}")` : ''}.` })
      continue
    }

    if (s.kind === 'click' || s.kind === 'check') {
      const t = s.target!
      const pos = t.of && t.of > 1 && t.nth ? ` (the ${ordinal(t.nth)} of ${t.of} with that name)` : ''
      let verb: string
      if (s.kind === 'check') verb = t.role === 'radio' ? `Choose the option "${named(t.name)}"${pos}.` : s.checked === false ? `Untick the ${t.role === 'switch' ? 'switch' : 'checkbox'} "${named(t.name)}"${pos}.` : `Tick the ${t.role === 'switch' ? 'switch' : 'checkbox'} "${named(t.name)}"${pos}.`
      else if (t.role === 'link') verb = `Click the link "${named(t.name)}"${pos}.`
      else if (t.role === 'button') verb = `Click the button "${named(t.name)}"${pos}.`
      else verb = `Click "${named(t.name)}" (a ${quotable(t.role, 20)})${pos}.`
      out.push({ ...base, text: `${verb}${askNote}` })
      continue
    }

    if (s.kind === 'submit') {
      out.push({ ...base, text: `Submit the form.${askNote}` })
      continue
    }

    if (s.kind === 'press') {
      out.push({ ...base, text: `Press Enter in the field "${named(s.field?.label)}".${askNote}` })
      continue
    }

    if (s.kind === 'upload') {
      out.push({ ...base, text: `At "${named(s.field?.label)}", choose a file to upload. Ask the user which file; Acira never picks files on its own.${askNote}` })
      continue
    }

    // type / select
    const label = named(s.field?.label || s.field?.placeholder || s.field?.name)
    if (s.sensitive) {
      anyHandoff = true
      out.push({ ...base, kind: 'handoff', handoff: s.sensitive, text: `At the field "${label}": ${HANDOFF_TEXT[s.sensitive]}` })
      continue
    }
    const value = (s.value ?? '').trim()
    if (s.kind === 'type' && !value) continue // the user cleared the field: nothing to repeat
    if (s.kind === 'select' && !s.option) continue
    const mode: ValueMode = s.kind === 'type' ? 'param' : 'fixed'
    const key = uniqueKey(slug(label), usedKeys)
    const multiline = s.kind === 'type' && (s.field?.tag === 'textarea' || value.length > 120 || value.includes('\n'))
    const fixedText = s.kind === 'select' ? quotable(s.option, 60) : quotable(value, 100)
    out.push({
      ...base,
      text: s.kind === 'type' ? `In the field "${label}", type ${mode === 'param' ? `{{${key}}}` : `"${fixedText}"`}.` : `In the dropdown "${label}", choose ${mode === 'param' ? `{{${key}}}` : `"${fixedText}"`}.`,
      valueMode: mode,
      paramKey: key,
      valueHint: hint(s),
      value: s.kind === 'select' ? (s.option ?? '') : value,
      label,
      fieldKind: multiline ? 'multiline' : 'text',
    })
  }

  const hosts = [...new Set([startOrigin, ...origins].filter((x): x is string => !!x).map((x) => hostOf(x)))].filter(Boolean)
  const notes: string[] = []
  if (anyHandoff) notes.push('Signing in or entering payment details is a hand-off: Acira never records or types passwords, cards or codes. When the skill reaches that step it stops and asks you.')
  if (hosts.length > 1) notes.push(`This skill visits ${hosts.length} sites: ${hosts.join(', ')}.`)
  notes.push('Running it is a normal Acira task: your rules, approvals and Stop apply, and it can be run from a schedule.')
  notes.push('When you run it, these steps are sent to your AI model, with what you fill in for each value.')
  const first = hosts[0] ?? 'a site'
  return {
    draftId: o.draftId,
    name: `Task on ${first}`,
    description: `Taught by showing${o.today ? ` on ${o.today}` : ''}.`,
    ...(safeStart(o.startUrl) ? { startUrl: safeStart(o.startUrl) } : {}),
    steps: out,
    hosts,
    origins: [...origins].slice(0, 5),
    notes,
  }
}

function safeStart(u: string): string | undefined {
  try {
    const x = new URL(u)
    return x.protocol === 'http:' || x.protocol === 'https:' ? `${x.origin}${x.pathname}` : undefined
  } catch {
    return undefined
  }
}

// -------------------------------------------------------------------------------------------------------------------
// Rules (deterministic, from the step classes)
// -------------------------------------------------------------------------------------------------------------------

export function deriveRules(model: Pick<DraftModel, 'steps' | 'origins'>): SeedRule[] {
  const classes = new Set<ActionClass>()
  for (const s of model.steps) if (!s.removed && s.actionClass) classes.add(s.actionClass as ActionClass)
  const rule = (actionClass: ActionClass, decision: 'ask' | 'block'): SeedRule => ({ layer: 'task', scope: 'general', actionClass, decision, locked: false, source: 'skill' })
  const out: SeedRule[] = []
  // always: anything that sends, submits, posts, buys or subscribes asks, whether or not it was in the recording
  for (const c of ['send_message', 'submit_form', 'post_public', 'purchase', 'subscribe'] as ActionClass[]) out.push(rule(c, 'ask'))
  // what the recording did beyond that also asks; what it never did is shut
  for (const c of ['delete', 'account_change', 'transfer', 'oauth_consent', 'file_upload', 'file_download'] as ActionClass[]) {
    if (classes.has(c)) out.push(rule(c, 'ask'))
    else if (c === 'delete' || c === 'account_change' || c === 'transfer') out.push(rule(c, 'block'))
  }
  // the sites the user showed: ordinary page actions need no question
  for (const origin of model.origins.slice(0, 3)) {
    for (const c of ['read', 'navigate', 'input_text', 'select', 'click'] as ActionClass[]) {
      if (!SITE_ALLOWABLE.has(c)) continue
      out.push({ layer: 'task', scope: 'website', origin, actionClass: c, decision: 'allow', locked: false, source: 'skill' })
    }
  }
  return out
}

export function summarizeRules(rules: readonly SeedRule[]): string[] {
  const list = (d: SeedRule['decision'], scope: SeedRule['scope']) => [...new Set(rules.filter((r) => r.decision === d && r.scope === scope).map((r) => WORDS[r.actionClass] ?? r.actionClass))]
  const lines: string[] = []
  const never = list('block', 'general')
  const asks = list('ask', 'general')
  const free = list('allow', 'website')
  if (never.length) lines.push(`Never: ${never.join(', ')}.`)
  if (asks.length) lines.push(`Asks you before: ${asks.join(', ')}.`)
  if (free.length) lines.push(`On the sites you showed it can do without asking: ${free.join(', ')}.`)
  return lines
}

// -------------------------------------------------------------------------------------------------------------------
// View, edits, finalize
// -------------------------------------------------------------------------------------------------------------------

export function viewOf(m: DraftModel): SkillDraftView {
  const steps: DraftStep[] = m.steps
    .filter((s) => !s.removed)
    .map((s) => ({ id: s.id, kind: s.kind, text: s.text, ...(s.actionClass ? { actionClass: s.actionClass } : {}), ...(s.asks ? { asks: true } : {}), ...(s.handoff ? { handoff: s.handoff } : {}), ...(s.valueMode ? { valueMode: s.valueMode, paramKey: s.paramKey } : {}), ...(s.valueHint ? { valueHint: s.valueHint } : {}) }))
  const params: DraftParam[] = m.steps
    .filter((s) => !s.removed && s.valueMode === 'param' && s.paramKey)
    .map((s) => ({ key: s.paramKey!, stepId: s.id, label: s.label ?? s.paramKey!, kind: s.fieldKind ?? 'text', required: !s.keepExample, valueHint: s.valueHint ?? '' }))
  return {
    draftId: m.draftId,
    name: m.name,
    description: m.description,
    ...(m.startUrl ? { startUrl: m.startUrl } : {}),
    steps,
    params,
    rulesSummary: summarizeRules(deriveRules(m)),
    notes: m.notes,
    hosts: m.hosts,
  }
}

/** The standard sentence for a typed or chosen value. */
function valueSentence(s: ModelStep): string {
  const verb = s.kind === 'select' ? 'In the dropdown' : 'In the field'
  const act = s.kind === 'select' ? 'choose' : 'type'
  const lab = quotable(s.label, 60)
  return s.valueMode === 'param' ? `${verb} "${lab}", ${act} {{${s.paramKey}}}.` : `${verb} "${lab}", ${act} "${quotable(s.value, 100)}".`
}

/** The user's edits from the review screen. Unknown ids are ignored; text is bounded and flattened. */
export function applyEdits(m: DraftModel, e: DraftEdits): DraftModel {
  const next: DraftModel = { ...m, steps: m.steps.map((s) => ({ ...s })) }
  if (e.name !== undefined) next.name = cleanText(e.name, 60) || m.name
  if (e.description !== undefined) next.description = cleanText(e.description, 300)
  const used = new Set(next.steps.filter((s) => s.paramKey).map((s) => s.paramKey!))
  for (const ed of e.steps ?? []) {
    const s = next.steps.find((x) => x.id === ed.id)
    if (!s) continue
    if (ed.removed !== undefined) s.removed = ed.removed === true
    if (s.paramKey && s.value !== undefined && !s.handoff) {
      if (ed.label !== undefined) s.label = quotable(ed.label, 60) || s.label
      if (ed.keepExample !== undefined) s.keepExample = ed.keepExample === true
      if (ed.valueMode) s.valueMode = ed.valueMode
      if (ed.paramKey && /^[a-z][a-z0-9_]{0,29}$/.test(ed.paramKey) && ed.paramKey !== s.paramKey && !used.has(ed.paramKey)) {
        used.delete(s.paramKey)
        used.add(ed.paramKey)
        s.paramKey = ed.paramKey
      }
      // the sentence follows the step (label, mode, key) unless the user wrote it themselves
      if (ed.text === undefined && (ed.label !== undefined || ed.valueMode !== undefined || ed.paramKey !== undefined)) s.text = valueSentence(s)
    }
    if (ed.text !== undefined) s.text = cleanText(ed.text, MAX_TEXT) || s.text
  }
  return next
}

export interface FinalSkill {
  name: string
  description: string
  template: string
  params: LibraryParam[]
  startUrl?: string
  rules: SeedRule[]
  posture: 'ask_first'
}

export function finalize(m: DraftModel): FinalSkill {
  const kept = m.steps.filter((s) => !s.removed)
  const lines: string[] = []
  kept.forEach((s, i) => lines.push(`${i + 1}. ${s.text}`))
  lines.push(`${kept.length + 1}. When everything is done, stop and tell me what the page shows.`)
  const header = [
    'Do this task for me in the browser, step by step. These steps were recorded from the user: controls are described by their kind and visible name, so find them on the page as it is now, and skip a step that is no longer needed.',
    ...(m.startUrl ? [`Start at ${m.startUrl}.`] : []),
  ].join('\n')
  const template = `${header}\n${lines.join('\n')}`
  const params: LibraryParam[] = []
  for (const s of kept) {
    if (s.valueMode !== 'param' || !s.paramKey || !template.includes(`{{${s.paramKey}}}`)) continue
    const keep = s.keepExample && s.value ? cleanText(s.value, 500) : undefined
    params.push({
      key: s.paramKey,
      label: s.label ?? s.paramKey,
      kind: s.fieldKind === 'multiline' ? 'multiline' : 'text',
      ...(keep ? { default: keep } : { required: true }),
      ...(s.valueHint ? { placeholder: s.valueHint } : {}),
    })
  }
  return { name: m.name, description: m.description, template, params, ...(m.startUrl ? { startUrl: m.startUrl } : {}), rules: deriveRules(m), posture: 'ask_first' }
}

/** The prompt with defaults filled in (what the saved skill row shows and a schedule can use). */
export function previewPrompt(f: Pick<FinalSkill, 'template' | 'params'>): string {
  const values: Record<string, string> = {}
  for (const p of f.params) values[p.key] = p.default ?? `[${p.label}]`
  return fillTemplate(f.template, values)
}
