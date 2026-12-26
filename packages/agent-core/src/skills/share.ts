// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a skill as a plain JSON file (no signature: anything in a file from someone else is UNTRUSTED). Export writes what a
// skill is (name, task, start page, the steps and values of a taught skill, its rules); import reads such a file defensively:
//   * strict parse with size limits, known fields only (nothing else is carried over);
//   * every text is sanitized (hidden characters, role tags, controls: src/mcp/text.ts), bounded, and checked for instruction-shaped
//     phrases aimed at a model (flagged for the reviewer);
//   * posture is never "skip confirmations"; the start page must be http(s);
//   * rules: Blocks and Asks are kept (they only make it stricter); an Allow survives ONLY for read / navigate / click / type /
//     choose on a named website origin: every other Allow (send, submit, post, buy, delete, files, accounts, general scope ...) is
//     dropped. All rules become fresh task rules marked as the skill's own: a file cannot carry a locked row, a user-layer rule or a
//     provenance of its own;
//   * the person sees all of it on a review card and can untick rules before saving; nothing is stored until they save.

import { z } from 'zod'
import type { ActionClass, Posture, Rule } from '../contracts'
import { sanitizeText } from '../mcp/text'
import { countHidden, scanTripwiresStrict } from '../policy/sanitize'
import type { LibraryParam } from './library'
/** Same ceiling as a saved skill (service.ts MAX_SKILL_RULES). */
const MAX_SKILL_RULES = 24

export const SKILL_FILE_FORMAT = 'acira-skill'
export const SKILL_FILE_VERSION = 1
export const MAX_SKILL_FILE_BYTES = 200_000
export const MAX_IMPORT_PARAMS = 12

/** Allows an imported file may keep (on a named website only): the ordinary things a page lets you do. */
export const IMPORT_ALLOW_CLASSES: ReadonlySet<string> = new Set(['read', 'navigate', 'click', 'input_text', 'select'])

// Complete by construction: adding an ActionClass to the contracts makes this fail to compile until it is listed.
const KNOWN_CLASSES: Record<ActionClass, true> = {
  read: true, navigate: true, nav_new_origin: true, nav_with_data: true, input_text: true, select: true, click: true, cart_add: true, submit_form: true,
  send_message: true, post_public: true, purchase: true, subscribe: true, transfer: true, delete: true, account_change: true, oauth_consent: true,
  file_upload: true, file_download: true, credential_entry: true, payment_entry: true, credential_fill: true, card_fill: true, mail_code_fill: true,
  account_switch: true, dialog_accept: true, tab_open: true, connector_read: true, connector_write: true, private_network: true,
  blocked_scheme: true, legal_assent: true, unknown: true,
}

const fileRule = z.object({
  scope: z.enum(['general', 'website']),
  origin: z.string().max(300).optional(),
  actionClass: z.string().max(40),
  decision: z.enum(['allow', 'ask', 'block']),
})
const fileParam = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().max(300),
  kind: z.enum(['text', 'url', 'multiline']).optional(),
  required: z.boolean().optional(),
  placeholder: z.string().max(300).optional(),
  default: z.string().max(2000).optional(),
})
const fileSkill = z.object({
  name: z.string().min(1).max(300),
  description: z.string().max(2000).optional(),
  prompt: z.string().min(1).max(30_000),
  startUrl: z.string().max(2048).optional(),
  posture: z.string().max(40).optional(),
  template: z.string().max(30_000).optional(),
  params: z.array(fileParam).max(100).optional(),
  rules: z.array(fileRule).max(200).optional(),
})
const fileSchema = z.object({ format: z.literal(SKILL_FILE_FORMAT), version: z.literal(SKILL_FILE_VERSION), exportedAt: z.number().optional(), skill: fileSkill })

export type SkillFileRule = z.infer<typeof fileRule>

export interface SkillFile {
  format: typeof SKILL_FILE_FORMAT
  version: typeof SKILL_FILE_VERSION
  exportedAt: number
  skill: {
    name: string
    description: string
    prompt: string
    startUrl?: string
    posture: Posture
    template?: string
    params?: Array<{ key: string; label: string; kind: 'text' | 'url' | 'multiline'; required: boolean; placeholder?: string }>
    rules: SkillFileRule[]
  }
}

interface ExportableRow {
  name: string
  description: string
  prompt: string
  startUrl?: string
  posture?: Posture
  taskRules: Rule[]
  template?: string
  params?: LibraryParam[]
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'skill'

/** What a skill is, as a file. Saved example values (parameter defaults) are NOT exported: they are the person's own data. */
export function exportSkill(row: ExportableRow, now: number): { filename: string; json: string } {
  const file: SkillFile = {
    format: SKILL_FILE_FORMAT,
    version: SKILL_FILE_VERSION,
    exportedAt: now,
    skill: {
      name: row.name,
      description: row.description,
      prompt: row.prompt,
      ...(row.startUrl ? { startUrl: row.startUrl } : {}),
      posture: row.posture === 'read_only' ? 'read_only' : 'ask_first',
      ...(row.template ? { template: row.template } : {}),
      ...(row.params?.length ? { params: row.params.map((p) => ({ key: p.key, label: p.label, kind: p.kind ?? 'text', required: p.required === true, ...(p.placeholder ? { placeholder: p.placeholder } : {}) })) } : {}),
      rules: row.taskRules.map((r) => ({ scope: r.scope as 'general' | 'website', ...(r.origin ? { origin: r.origin } : {}), actionClass: String(r.actionClass), decision: r.decision as 'allow' | 'ask' | 'block' })),
    },
  }
  return { filename: `${slug(row.name)}.acira-skill.json`, json: JSON.stringify(file, null, 2) }
}

export interface ImportDraft {
  name: string
  description: string
  prompt: string
  startUrl?: string
  posture: 'read_only' | 'ask_first'
  template?: string
  params: LibraryParam[]
  rules: Rule[]
  /** Reviewer notes in plain words (what was removed or changed). */
  notes: string[]
  droppedRules: number
  /** Instruction-shaped phrases aimed at a model were found in the file's text: the person must say they read it. */
  suspicious: boolean
}

export type ParseResult = { ok: true; draft: ImportDraft } | { ok: false; code: 'too_large' | 'not_json' | 'wrong_format' | 'invalid'; message: string }

function originOf(u: string | undefined): string | undefined {
  if (!u) return undefined
  try {
    const url = new URL(u)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined
  } catch {
    return undefined
  }
}

function pageOnly(u: string | undefined): string | undefined {
  if (!u) return undefined
  try {
    const url = new URL(u)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

export function parseSkillFile(text: string, ctx: { now: number; newId: () => string }): ParseResult {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, code: 'not_json', message: 'That file is empty.' }
  if (text.length > MAX_SKILL_FILE_BYTES) return { ok: false, code: 'too_large', message: 'That file is too large to be a skill.' }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, code: 'not_json', message: 'That is not a skill file (it is not valid JSON).' }
  }
  if (typeof raw !== 'object' || raw === null || (raw as { format?: unknown }).format !== SKILL_FILE_FORMAT) return { ok: false, code: 'wrong_format', message: 'That is not an Acira skill file.' }
  if ((raw as { version?: unknown }).version !== SKILL_FILE_VERSION) return { ok: false, code: 'wrong_format', message: 'That skill file is from a version this Acira cannot read.' }
  const parsed = fileSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, code: 'invalid', message: 'That skill file is damaged or has fields that are too long.' }
  const f = parsed.data.skill

  const notes: string[] = []
  let hidden = 0
  let suspicious = false
  const clean = (value: string, o: { max: number; block?: boolean }): string => {
    hidden += countHidden(value)
    if (scanTripwiresStrict(value).count > 0) suspicious = true // INJ2: as strict as before INJ1 (no documentation / code let-offs)
    return sanitizeText(value, o)
  }

  const name = clean(f.name, { max: 60 })
  const prompt = clean(f.prompt, { max: 8000, block: true })
  if (!name || !prompt) return { ok: false, code: 'invalid', message: 'A skill needs a name and a task.' }
  const description = clean(f.description ?? '', { max: 300 })
  const template = f.template ? clean(f.template, { max: 8000, block: true }) : undefined

  const startUrl = pageOnly(f.startUrl)
  if (f.startUrl && !startUrl) notes.push('The start page was removed: it is not a web address (http or https).')

  const params: LibraryParam[] = []
  for (const p of (f.params ?? []).slice(0, MAX_IMPORT_PARAMS)) {
    if (params.some((x) => x.key === p.key)) continue
    const label = clean(p.label, { max: 120 })
    if (!label) continue
    const def = p.default ? clean(p.default, { max: 500 }) : ''
    params.push({ key: p.key, label, kind: p.kind ?? 'text', required: p.required === true && !def, ...(p.placeholder ? { placeholder: clean(p.placeholder, { max: 120 }) } : {}), ...(def ? { default: def } : {}) } as LibraryParam)
  }
  if ((f.params?.length ?? 0) > MAX_IMPORT_PARAMS) notes.push(`Only the first ${MAX_IMPORT_PARAMS} values it asks for were kept.`)

  const rules: Rule[] = []
  let dropped = 0
  const seen = new Set<string>()
  for (const r of f.rules ?? []) {
    const origin = r.scope === 'website' ? originOf(r.origin) : undefined
    const known = (KNOWN_CLASSES as Record<string, true | undefined>)[r.actionClass] === true
    const websiteOk = r.scope === 'general' || !!origin
    const allowOk = r.decision !== 'allow' || (r.scope === 'website' && !!origin && IMPORT_ALLOW_CLASSES.has(r.actionClass))
    const key = `${r.scope}|${origin ?? ''}|${r.actionClass}|${r.decision}`
    if (!known || !websiteOk || !allowOk || seen.has(key) || rules.length >= MAX_SKILL_RULES) {
      dropped++
      continue
    }
    seen.add(key)
    rules.push({ id: ctx.newId(), revision: 1, layer: 'task', scope: r.scope, ...(origin ? { origin } : {}), actionClass: r.actionClass as ActionClass, decision: r.decision, locked: false, source: 'skill', createdAt: ctx.now } as Rule)
  }
  if (dropped > 0) notes.push(`${dropped} rule${dropped === 1 ? ' was' : 's were'} removed: the file may only pre-approve reading, opening, clicking, typing and choosing on a named site. Anything that sends, posts, buys, deletes, uploads or changes an account always asks you.`)
  if (f.posture && f.posture !== 'read_only' && f.posture !== 'ask_first') notes.push('It asked to skip confirmations. It will always ask first.')
  if (hidden > 0) notes.push('Hidden characters were removed from its text.')
  if (suspicious) notes.push('Its text contains phrases that try to give instructions to an AI model. Read the task below before you save it.')

  return { ok: true, draft: { name, description, prompt, ...(startUrl ? { startUrl } : {}), posture: f.posture === 'read_only' ? 'read_only' : 'ask_first', ...(template ? { template } : {}), params, rules, notes, droppedRules: dropped, suspicious } }
}
