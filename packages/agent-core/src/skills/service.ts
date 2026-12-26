// SPDX-License-Identifier: AGPL-3.0-only
// Skills (F27): "Save as skill" on a finished task keeps its prompt, start URL, task rules and posture.
// `/` lists skills; running one starts a run through R with the saved rules seeded as rows marked "from skill"
// (C renders the provenance); a skill can be scheduled. Table `skills`.

import { REQUEST_CLEARABLE } from '../policy/intent'
import { askedToSubmit, isAciraRiskRow } from '../runtime/order-like'
import { randomUUID } from 'node:crypto'
import type { Posture, Rule, Skill, Store } from '../contracts'
import { systemClock, type Clock, type RuntimePort, type SeedRule } from '../mcp/ports'
import { sanitizeText } from '../mcp/text'
import { getLibrarySkill, libraryCards, renderLibrarySkill, type LibraryCard, type LibraryParam, type RenderedSkill } from './library'
import { exportSkill, parseSkillFile, type ImportDraft } from './share'
import type { FinalSkill } from './teach/converter'
import { previewPrompt } from './teach/converter'
import { readsAsWritten, taskTextOf } from '../scheduler/written'

/** The browser's default profile: where a skill saved before skills had a profile lives. */
export const DEFAULT_PROFILE_ID = 'profile-personal'

export class SkillError extends Error {
  constructor(readonly code: 'not_found' | 'invalid' | 'no_run' | 'needs_params' | 'needs_ack', message: string) {
    super(message)
  }
}

export interface SkillInput {
  name: string
  description?: string
  prompt: string
  startUrl?: string
  taskRules?: Rule[]
  posture?: Posture
}

export interface SkillsDeps {
  store: Store
  runtime: Pick<RuntimePort, 'startRun' | 'appliedCard' | 'runSummary'>
  /** Profile to run in when the caller does not name one (the active profile). */
  activeProfileId: () => Promise<string> | string
  clock?: Clock
  /** C's guard.scrub: registered secrets are masked in a skill's name, description and prompt before storage. */
  scrub?: (text: string) => string
}

/** Rules kept per skill. The built-in gallery skills carry up to ~20 (a few Blocks/Asks plus Allows for the sites you name). */
export const MAX_SKILL_RULES = 24

/** A stored skill row. Skills installed from the gallery remember where they came from. */
export interface SkillRow extends Skill {
  libraryId?: string
  /** The task reads what it reported last time through `previous_result` (scheduled monitors). */
  usesPreviousResult?: boolean
  /** Skills taught by showing ("Teach Acira"): the steps with {{placeholders}} and the values they ask for. */
  taught?: boolean
  template?: string
  params?: LibraryParam[]
  /** A copy with the values filled in (for a schedule): the skill it came from. */
  instanceOf?: string
  /** Came from a skill file somebody else made (reviewed and trimmed on the way in). */
  imported?: boolean
}

/** What the review card shows before an imported skill is saved. Rules are listed by index so the person can untick some. */
export interface ImportReviewView {
  reviewId: string
  name: string
  description: string
  prompt: string
  startUrl?: string
  taught: boolean
  params: Array<{ key: string; label: string; kind: string; required: boolean; hasDefault: boolean }>
  rules: Array<{ index: number; scope: string; origin?: string; actionClass: string; decision: string }>
  droppedRules: number
  notes: string[]
  suspicious: boolean
  hosts: string[]
}

/** Prefix of a built-in skill id when it is run without installing it (`lib:inbox-triage`). */
export const LIBRARY_ID_PREFIX = 'lib:'

/** Saved posture: an unattended or reused skill never skips confirmations. */
function savedPosture(p: Posture | undefined): Posture {
  return p === 'read_only' ? 'read_only' : 'ask_first'
}

function validStartUrl(u: string | undefined): string | undefined {
  if (!u) return undefined
  try {
    const url = new URL(u)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** Copies task-layer rules as skill rules: fresh ids, `source:'skill'`, no run/profile binding, never locked. */
export function toSkillRules(rules: Rule[], now: number): Rule[] {
  return rules
    .filter((r) => r.layer === 'task')
    .slice(0, MAX_SKILL_RULES)
    .map((r) => {
      const { runId: _run, profileId: _profile, ...rest } = r
      return { ...rest, id: `rule_${randomUUID()}`, revision: 1, layer: 'task' as const, source: 'skill' as const, locked: false, createdAt: now }
    })
}

/**
 * Which of a finished run's task rules may become STANDING skill rules. A permission the person gave for ONE task through an
 * approval ("Allow for this task", source from_approval) or that a page / the model proposed (ai_suggested) must not outlive the
 * task as an unattended grant (a schedule would then carry it silently, relabelled "from skill"). So:
 *   - Blocks and Asks are always carried (they never widen anything);
 *   - an Allow from ai_suggested is never carried;
 *   - an Allow from the person's own request (source from_message) for a kind of action the engine pre-clears from the request (submit a form, send a message) is consent for that one task and is not carried;
 *   - an Allow from_approval is carried only for the ordinary classes C itself lets a site-wide Allow cover
 *     (read, navigate, click, type, choose): never for send, submit, post, buy, subscribe, delete, account, file or money classes.
 * Anything else (user-authored, from the person's own message, already from a skill) is carried as before.
 */
const ORDINARY_CLASSES = new Set(['read', 'navigate', 'click', 'input_text', 'select'])
export function carryableRules(rules: Rule[]): { kept: Rule[]; dropped: number } {
  const kept: Rule[] = []
  let dropped = 0
  const asked = askedToSubmit(rules)
  for (const r of rules) {
    if (r.layer === 'task' && r.decision === 'allow') {
      // R101 NOFAT: the "You asked" Allow the card starts for a form submit / message / post the person's own request named is consent for THAT task; a schedule runs unattended, so it is not carried
      if (r.source === 'ai_suggested' || (r.source === 'from_approval' && !ORDINARY_CLASSES.has(String(r.actionClass))) || (r.source === 'from_message' && REQUEST_CLEARABLE.has(r.actionClass as never))) {
        dropped++
        continue
      }
    }
    kept.push(asked && r.actionClass === 'purchase' && isAciraRiskRow(r) ?{ ...r, aciraOrderRow: true } : r) // RULED 25 Dec 2026 (review round, finding 14)
  }
  return { kept, dropped }
}

/** SKILL2: what the person typed or chose for a run of a skill: the parameter values (and an address they entered themselves), never the skill's own text. */
function typedWordsOf(params: Record<string, unknown>, declared: ReadonlyArray<{ key: string; default?: string }>, edited: readonly string[] | undefined, ownStart?: string): string[] {
  // SKILL3: a value is the person's only when it differs from the field's declared default, or the person marked the field edited; a value left at the default is the author's text (it still fills the prompt)
  const out = Object.entries(params).filter(([k, v]) => {
    if (typeof v !== 'string' || v.trim() === '') return false
    const d = declared.find((p) => p.key === k)?.default
    return d === undefined || v.trim() !== d.trim() || (edited?.includes(k) ?? false)
  }).map(([, v]) => v as string)
  if (ownStart) out.push(ownStart)
  return out
}

/** Rules as R's startRun takes them (R assigns id, revision, createdAt): marked source 'skill' so C shows "from skill". */
export function toSeedRules(rules: Rule[]): SeedRule[] {
  return rules
    .filter((r) => r.layer === 'task')
    .slice(0, MAX_SKILL_RULES)
    .map((r) => {
      const { id: _id, revision: _rev, createdAt: _at, runId: _run, profileId: _profile, ...rest } = r
      return { ...rest, layer: 'task' as const, source: 'skill' as const, locked: false }
    })
}

/** Seed rules back to stored skill rules (fresh ids). */
export function seedToSkillRules(seed: SeedRule[], now: number): Rule[] {
  return seed.slice(0, MAX_SKILL_RULES).map((r) => ({ ...r, id: `rule_${randomUUID()}`, revision: 1, layer: 'task' as const, source: 'skill' as const, locked: false, createdAt: now }))
}

export class SkillService {
  private readonly clock: Clock

  constructor(private readonly deps: SkillsDeps) {
    this.clock = deps.clock ?? systemClock
  }

  private repo() {
    return this.deps.store.repo<Skill>('skills')
  }

  /** The skills of one profile; a skill saved before skills had a profile belongs to the default profile (listed there once, never copied). Without a profile every skill is listed. */
  list(profileId?: string): Skill[] {
    return this.repo()
      .list()
      .filter((k) => !profileId || (k.profileId ?? DEFAULT_PROFILE_ID) === profileId)
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Which profile a skill belongs to. */
  profileOf(k: Skill): string {
    return k.profileId ?? DEFAULT_PROFILE_ID
  }

  /** Stamp a freshly made skill with the profile it was made in (a skill that already has one keeps it). */
  tagProfile(id: string, profileId: string): void {
    const k = this.repo().get(id)
    if (k && !k.profileId) this.repo().put({ ...k, profileId })
  }

  get(id: string): Skill | undefined {
    return this.repo().get(id)
  }

  /** Slash-list: names only, filtered by the text typed after "/". */
  slashList(prefix = ''): Array<{ id: string; name: string; description: string }> {
    const q = prefix.trim().toLowerCase()
    return this.list()
      .filter((s) => !q || s.name.toLowerCase().includes(q))
      .map(({ id, name, description }) => ({ id, name, description }))
  }

  private safe(text: string, o: { max: number; block?: boolean }): string {
    let t = sanitizeText(text, o)
    if (this.deps.scrub) {
      try {
        t = sanitizeText(this.deps.scrub(t), o)
      } catch {
        t = ''
      }
    }
    return t
  }

  private validate(input: SkillInput): Omit<Skill, 'id' | 'createdAt'> {
    // A skill's prompt later runs as the user's own message (also unattended, from a schedule): hidden characters and forged role
    // tags are removed and secrets masked BEFORE it is stored, so what the person saw is what runs.
    const name = this.safe(input.name, { max: 60 })
    const prompt = this.safe(input.prompt, { max: 8000, block: true })
    if (!name || !prompt) throw new SkillError('invalid', 'A skill needs a name and a task.')
    if (input.startUrl && !validStartUrl(input.startUrl)) throw new SkillError('invalid', 'The start page must be an http or https address.')
    return {
      name,
      description: this.safe(input.description ?? '', { max: 300 }),
      prompt,
      startUrl: validStartUrl(input.startUrl),
      taskRules: toSkillRules(input.taskRules ?? [], this.clock.now()),
      posture: savedPosture(input.posture),
    }
  }

  save(input: SkillInput): Skill {
    const dup = this.list().find((s) => s.name.toLowerCase() === input.name.trim().toLowerCase())
    if (dup) throw new SkillError('invalid', 'A skill with that name already exists. Pick another name or edit that one.')
    const skill: Skill = { id: `skill_${randomUUID()}`, createdAt: this.clock.now(), ...this.validate(input) }
    this.repo().put(skill)
    return skill
  }

  /** "Save as skill" on a finished run: prompt, start URL and posture from the run, rules from its applied card. */
  saveFromRun(runId: string, meta: { name: string; description?: string }): Skill & { droppedGrants?: number } {
    const summary = this.deps.runtime.runSummary?.(runId)
    if (!summary) throw new SkillError('no_run', 'That task is not available to save.')
    const card = this.deps.runtime.appliedCard?.(runId)
    // agent review 2 (U7): "Save as skill" is offered on the FINISHED task, whose live rules the run's end already cleared: the plan the person approved is the one kept from its end
    const live = card?.rules ?? []
    const { kept, dropped } = carryableRules(live.length > 0 ? live : summary.appliedRules ?? [])
    const skill = this.save({
      name: meta.name,
      description: meta.description,
      prompt: summary.prompt,
      startUrl: summary.startUrl,
      taskRules: kept,
      posture: summary.posture,
    })
    return dropped > 0 ? { ...skill, droppedGrants: dropped } : skill
  }

  /**
   * `patch.template` edits the steps of a skill taught by showing (its `{{placeholders}}` stay; the shown prompt is re-previewed).
   * For such a skill the run reads the template, so an edit of `prompt` alone would silently change nothing: it is ignored.
   */
  update(id: string, patch: Partial<SkillInput> & { template?: string }): Skill {
    const prev = this.repo().get(id) as SkillRow | undefined
    if (!prev) throw new SkillError('not_found', 'No such skill.')
    const taught = prev.template !== undefined
    if (taught) {
      const t = this.safe(patch.template ?? prev.template ?? '', { max: 8000, block: true })
      if (!t) throw new SkillError('invalid', 'A skill needs a task.')
      patch = { ...patch, template: t, prompt: previewPrompt({ template: t, params: prev.params ?? [] }) }
    }
    const merged = this.validate({
      name: patch.name ?? prev.name,
      description: patch.description ?? prev.description,
      prompt: patch.prompt ?? prev.prompt,
      startUrl: patch.startUrl === undefined ? prev.startUrl : patch.startUrl || undefined,
      // Rules the user did not touch stay as they are (already skill rules: re-normalized for safety).
      taskRules: patch.taskRules ?? prev.taskRules,
      posture: patch.posture ?? prev.posture,
    })
    const dup = this.list().find((s) => s.id !== id && s.name.toLowerCase() === merged.name.toLowerCase())
    if (dup) throw new SkillError('invalid', 'A skill with that name already exists.')
    const next: SkillRow = { ...prev, ...merged, ...(taught ? { template: patch.template } : {}) }
    this.repo().put(next)
    return next
  }

  delete(id: string): void {
    this.repo().delete(id)
  }

  /** Seed rules for a run of this skill (copies marked source 'skill'). */
  seedRules(skill: Skill): SeedRule[] {
    return toSeedRules(skill.taskRules)
  }

  /** Runs a skill: R starts the run with the saved prompt, start URL, posture and "from skill" rows. */
  async run(id: string, opts: { chatId?: string; profileId?: string; params?: Record<string, unknown>; edited?: string[] } = {}): Promise<{ runId: string; chatId: string }> {
    if (id.startsWith(LIBRARY_ID_PREFIX)) return this.runLibrary(id.slice(LIBRARY_ID_PREFIX.length), opts.params ?? {}, opts)
    const skill = this.repo().get(id) as SkillRow | undefined
    if (!skill) throw new SkillError('not_found', 'No such skill.')
    // A taught skill with values: fill them in (a missing required one stops the run before R is called).
    const rendered = skill.template ? this.renderTemplateRow(skill, opts.params ?? {}) : undefined
    const prompt = rendered ? rendered.prompt : skill.prompt
    // agent review 2 (U2): Acira's own built-in text (with the person's values) is read as written, never as pasted material by its length or lines (scheduler/written.ts)
    const typed = this.builtIn(skill.id) && readsAsWritten(taskTextOf(prompt, rendered?.startUrl ?? skill.startUrl))
    return this.deps.runtime.startRun({
      principal: opts.chatId ? { kind: 'agent', chatId: opts.chatId } : undefined,
      prompt,
      profileId: opts.profileId ?? (await this.deps.activeProfileId()),
      posture: savedPosture(skill.posture),
      typedWords: typedWordsOf(opts.params ?? {}, skill.params ?? [], opts.edited, skill.imported ? undefined : skill.startUrl), // SKILL2
      seedRules: this.seedRules(skill),
      skillId: skill.id,
      fromSkill: true,
      startUrl: rendered?.startUrl ?? skill.startUrl,
      title: skill.name,
      ...(typed ? { typed: true } : {}),
    })
  }

  // ---------------------------------------------------------------------------------------------------------
  // Taught skills ("Teach Acira")
  // ---------------------------------------------------------------------------------------------------------

  private renderTemplateRow(skill: SkillRow, values: Record<string, unknown>): RenderedSkill {
    const rendered = renderLibrarySkill({ id: skill.id, group: 'work', title: skill.name, tagline: skill.description, prompt: skill.template ?? skill.prompt, params: skill.params ?? [], ...(skill.startUrl ? { startUrl: skill.startUrl } : {}), rules: [], posture: savedPosture(skill.posture) as 'read_only' | 'ask_first' }, values)
    if (rendered.missing.length > 0) {
      const labels = (skill.params ?? []).filter((p) => rendered.missing.includes(p.key)).map((p) => p.label)
      throw new SkillError('needs_params', `Fill in: ${labels.join(', ')}.`)
    }
    return rendered
  }

  /** Save the reviewed draft from "Teach by showing". The stored prompt is the preview with defaults (or [labels]); the template keeps the placeholders. */
  saveTaught(f: FinalSkill): SkillRow {
    const row: SkillRow = {
      id: `skill_${randomUUID()}`,
      name: this.uniqueName(f.name || 'Taught task'),
      description: f.description,
      prompt: previewPrompt(f).slice(0, 8000),
      ...(f.startUrl ? { startUrl: f.startUrl } : {}),
      taskRules: seedToSkillRules(f.rules, this.clock.now()),
      posture: f.posture,
      createdAt: this.clock.now(),
      taught: true,
      template: f.template.slice(0, 8000),
      ...(f.params.length ? { params: f.params } : {}),
    }
    this.deps.store.repo<SkillRow>('skills').put(row)
    return row
  }

  /** A copy of a skill with the values filled in, so it can run unattended (a schedule). */
  instantiate(id: string, params: Record<string, unknown>): SkillRow {
    const skill = this.repo().get(id) as SkillRow | undefined
    if (!skill) throw new SkillError('not_found', 'No such skill.')
    if (!skill.template) return skill
    const r = this.renderTemplateRow(skill, params)
    const hint = (skill.params ?? []).map((p) => r.values[p.key]).find((v) => v && v.trim())
    const copy: SkillRow = {
      ...skill,
      id: `skill_${randomUUID()}`,
      name: this.uniqueName(skill.name, hint),
      prompt: r.prompt.slice(0, 8000),
      ...(r.startUrl ? { startUrl: r.startUrl } : {}),
      createdAt: this.clock.now(),
      instanceOf: skill.id,
    }
    delete copy.template
    delete copy.params
    this.deps.store.repo<SkillRow>('skills').put(copy)
    return copy
  }

  // ---------------------------------------------------------------------------------------------------------
  // Sharing: export / import a skill as a file (see ./share)
  // ---------------------------------------------------------------------------------------------------------

  private readonly reviews = new Map<string, ImportDraft>()

  /** A skill as a JSON file (saved example values are left out: they are the person's data). */
  exportOne(id: string): { filename: string; json: string } {
    const s = this.repo().get(id) as SkillRow | undefined
    if (!s) throw new SkillError('not_found', 'No such skill.')
    return exportSkill(s, this.clock.now())
  }

  /** Read a skill file somebody made: parse defensively, trim, and hold it for review. NOTHING is stored. */
  importReview(text: string): ImportReviewView {
    const r = parseSkillFile(text, { now: this.clock.now(), newId: () => `rule_${randomUUID()}` })
    if (!r.ok) throw new SkillError('invalid', r.message)
    const d = r.draft
    const reviewId = `import_${randomUUID()}`
    this.reviews.set(reviewId, d)
    for (const old of [...this.reviews.keys()].slice(0, Math.max(0, this.reviews.size - 5))) this.reviews.delete(old)
    const hosts = [...new Set([...(d.startUrl ? [new URL(d.startUrl).host] : []), ...d.rules.flatMap((x) => (x.origin ? [new URL(x.origin).host] : []))])]
    return {
      reviewId,
      name: d.name,
      description: d.description,
      prompt: d.template ? previewPrompt({ template: d.template, params: d.params }) : d.prompt,
      ...(d.startUrl ? { startUrl: d.startUrl } : {}),
      taught: !!d.template,
      params: d.params.map((p) => ({ key: p.key, label: p.label, kind: p.kind ?? 'text', required: p.required === true, hasDefault: !!p.default })),
      rules: d.rules.map((x, index) => ({ index, scope: x.scope, ...(x.origin ? { origin: x.origin } : {}), actionClass: String(x.actionClass), decision: x.decision })),
      droppedRules: d.droppedRules,
      notes: d.notes,
      suspicious: d.suspicious,
      hosts,
    }
  }

  /** Save a reviewed import. The person can only REMOVE rules here (`keepRules`), never add; text that tried to instruct a model needs an explicit OK. */
  importSave(reviewId: string, opts: { keepRules?: number[]; acknowledge?: boolean; name?: string } = {}): SkillRow {
    const d = this.reviews.get(reviewId)
    if (!d) throw new SkillError('not_found', 'That import is no longer open. Choose the file again.')
    if (d.suspicious && opts.acknowledge !== true) throw new SkillError('needs_ack', 'Read the task, then confirm that you want to save it.')
    const keep = opts.keepRules ? new Set(opts.keepRules) : undefined
    const rules = d.rules.filter((_, i) => !keep || keep.has(i))
    const name = this.safe(opts.name?.trim() ? opts.name : d.name, { max: 60 })
    const template = d.template ? this.safe(d.template, { max: 8000, block: true }) : undefined
    const prompt = template ? previewPrompt({ template, params: d.params }) : d.prompt
    const row: SkillRow = {
      id: `skill_${randomUUID()}`,
      name: this.uniqueName(name || 'Imported skill'),
      description: this.safe(d.description, { max: 300 }),
      prompt: this.safe(prompt, { max: 8000, block: true }),
      ...(d.startUrl ? { startUrl: d.startUrl } : {}),
      taskRules: toSkillRules(rules, this.clock.now()),
      posture: d.posture,
      createdAt: this.clock.now(),
      imported: true,
      ...(template ? { taught: true, template } : {}),
      ...(d.params.length ? { params: d.params } : {}),
    }
    if (!row.prompt) throw new SkillError('invalid', 'A skill needs a task.')
    this.deps.store.repo<SkillRow>('skills').put(row)
    this.reviews.delete(reviewId)
    return row
  }

  importDiscard(reviewId: string): void {
    this.reviews.delete(reviewId)
  }

  /** Agent review 2 (U2): the skill's text is Acira's own: a built-in skill added to My skills (its values filled in), never a file somebody else made or one taught by showing. */
  builtIn(id: string): boolean {
    const s = this.repo().get(id) as SkillRow | undefined
    return !!s?.libraryId && !s.imported && !s.template && !!getLibrarySkill(s.libraryId)
  }

  /** Does scheduling this skill need values first? */
  needsValues(id: string): boolean {
    const s = this.repo().get(id) as SkillRow | undefined
    return !!s?.template && (s.params ?? []).some((p) => p.required && !p.default)
  }
  // ---------------------------------------------------------------------------------------------------------
  // The built-in gallery (see ./library)
  // ---------------------------------------------------------------------------------------------------------

  /** Cards for the panel's gallery. */
  library(): LibraryCard[] {
    return libraryCards()
  }

  private renderChecked(libraryId: string, params: Record<string, unknown>): { skill: NonNullable<ReturnType<typeof getLibrarySkill>>; rendered: RenderedSkill } {
    const skill = getLibrarySkill(libraryId)
    if (!skill) throw new SkillError('not_found', 'No such built-in skill.')
    const rendered = renderLibrarySkill(skill, params)
    if (rendered.missing.length > 0) {
      const labels = skill.params.filter((p) => rendered.missing.includes(p.key)).map((p) => p.label)
      throw new SkillError('needs_params', `Fill in: ${labels.join(', ')}.`)
    }
    return { skill, rendered }
  }

  private uniqueName(base: string, hint?: string): string {
    const taken = new Set(this.list().map((s) => s.name.toLowerCase()))
    const clean = base.slice(0, 60)
    if (!taken.has(clean.toLowerCase())) return clean
    const h = hint?.replace(/\s+/g, ' ').slice(0, 24).trim()
    if (h) {
      const withHint = `${base.slice(0, 32)} - ${h}`
      if (!taken.has(withHint.toLowerCase())) return withHint
    }
    for (let i = 2; i < 100; i++) {
      const n = `${base.slice(0, 54)} (${i})`
      if (!taken.has(n.toLowerCase())) return n
    }
    return `${base.slice(0, 50)} ${randomUUID().slice(0, 4)}`
  }

  /**
   * "Add to My skills": a copy of a built-in skill with the user's values filled in. The prompt is rendered (so a
   * schedule can run it unattended); the task rules are the template's, with sites the user typed.
   */
  installLibrary(libraryId: string, params: Record<string, unknown> = {}): SkillRow {
    const { skill, rendered } = this.renderChecked(libraryId, params)
    const firstValue = skill.params.map((p) => rendered.values[p.key]).find((v) => v && !skill.params.some((p) => p.default === v))
    const row: SkillRow = {
      id: `skill_${randomUUID()}`,
      name: this.uniqueName(skill.title, firstValue),
      description: skill.tagline,
      prompt: rendered.prompt.slice(0, 8000),
      ...(rendered.startUrl ? { startUrl: rendered.startUrl } : {}),
      taskRules: seedToSkillRules(rendered.rules, this.clock.now()),
      posture: skill.posture,
      createdAt: this.clock.now(),
      libraryId: skill.id,
      ...(skill.usesPreviousResult ? { usesPreviousResult: true } : {}),
    }
    this.deps.store.repo<SkillRow>('skills').put(row)
    return row
  }

  /** Run a built-in skill now (no install): R starts the run with the rendered prompt and the template's seed rules. */
  async runLibrary(libraryId: string, params: Record<string, unknown>, opts: { chatId?: string; profileId?: string; edited?: string[] } = {}): Promise<{ runId: string; chatId: string }> {
    const { skill, rendered } = this.renderChecked(libraryId, params)
    return this.deps.runtime.startRun({
      principal: opts.chatId ? { kind: 'agent', chatId: opts.chatId } : undefined,
      prompt: rendered.prompt,
      profileId: opts.profileId ?? (await this.deps.activeProfileId()),
      posture: skill.posture,
      typedWords: typedWordsOf(params, skill.params, opts.edited), // SKILL2: the values the person typed; the skill's own start address is the author's
      seedRules: rendered.rules,
      ...(rendered.startUrl ? { startUrl: rendered.startUrl } : {}),
      title: skill.title,
      fromSkill: true,
      ...(readsAsWritten(taskTextOf(rendered.prompt, rendered.startUrl)) ? { typed: true } : {}), // agent review 2 (U2): Acira's own text, read as written
    })
  }

}
