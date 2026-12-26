// SPDX-License-Identifier: AGPL-3.0-only
// CUT3: the LANGUAGE of fact rules (21 §1.6), extracted from quarantine/fact-rules.ts (which re-exports it): the stored shape, the strict schema, the linter that runs when a person's
// rule is saved or loaded, and the class reading the rules page shows. It decides nothing about an action: no rule row, no evaluation (quarantine/fact-rule-match.ts matches a
// person's rule against facts; Acira's own rows and the engine are not on a cut device). Allow rules must be anchored in deterministic facts, can never match a floor class, and
// default-layer rules that lean on investigator facts must carry the confidence + quorum requirements.

import { z } from 'zod'
import type { ActionClass, DFacts, FactPred, FactRule } from '../contracts'
import { FACT_PATHS, type PathInfo } from './fact-view'
import { CLASS_TIER, F1_CLASSES, F4_CLASSES } from './facts'
import { TEMPLATE_IDS } from './templates'

/** Stored rules may carry the explicit "weaken a floor" confirmation (21 §1.6(d)). */
export interface StoredFactRule extends FactRule {
  /** Floor ids this user/task allow rule lowers, set only after the user confirmed the warning. */
  weakens_floor?: string[]
  /** S3 / SC-15: a learned rule expires (ms epoch); absent = written by the person, never expires. */
  expires_at?: number
  used_count?: number
  last_used_at?: number
}

// ---------------------------------------------------------------------------
// Schema (strict: unknown keys are rejected)
// ---------------------------------------------------------------------------

const Scalar = z.union([z.string().max(200), z.number(), z.boolean(), z.null()])

export const FactPredSchema = z.strictObject({
  f: z.string().min(3).max(80),
  op: z.enum(['eq', 'ne', 'in', 'nin', 'lte', 'gte', 'has', 'lacks']),
  v: z.union([Scalar, z.array(Scalar).max(32)]),
})

export const FactRuleSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
  layer: z.enum(['floor', 'default', 'user', 'task']),
  locked: z.boolean().optional(),
  profileId: z.string().max(80).optional(),
  origin: z.string().max(200).optional(),
  when: z.array(FactPredSchema).max(24),
  decision: z.enum(['allow', 'block', 'ask_user']),
  needs: z
    .strictObject({
      min_conf: z.number().int().min(0).max(100).optional(),
      quorum: z.boolean().optional(),
      d_corroboration: z.array(z.string().max(80)).max(8).optional(),
    })
    .optional(),
  tpl: z.string().regex(/^[a-z0-9_.]{1,48}$/),
  revision: z.number().int().optional(),
  source: z.enum(['acira_default', 'user', 'from_message', 'from_approval', 'ai_suggested', 'skill', 'from_case']).optional(),
  weakens_floor: z.array(z.string().max(8)).max(4).optional(),
  /** Store bookkeeping. */
  created_at: z.number().optional(),
  /** S3 / SC-15: a learned rule expires (ms epoch). Shown to the person and editable. Absent = a rule they wrote themselves, which does not expire. */
  expires_at: z.number().optional(),
  /** How often a learned rule cleared an action, and when it last did (shown in the list so a rule nobody uses can go). */
  used_count: z.number().int().optional(),
  last_used_at: z.number().optional(),
})

// ---------------------------------------------------------------------------
// Linter
// ---------------------------------------------------------------------------

export type LintCode =
  | 'bad_shape' | 'unknown_path' | 'bad_value' | 'bad_op' | 'unknown_template' | 'layer_forbidden'
  | 'empty_when' | 'no_d_predicate' | 'allow_matches_floor' | 'floor_locked' | 'needs_class_restriction'
  | 'a_fact_needs_conf_quorum' | 'weakens_floor_unconfirmed' | 'bad_corroboration' | 'duplicate_id' | 'learned_rule_forbidden'

export interface LintIssue { code: LintCode; message: string; path?: string }
export interface LintResult {
  ok: boolean
  errors: LintIssue[]
  /** Non-blocking: e.g. 'weakens_floor' (shown as a warning chip). */
  warnings: Array<{ code: 'weakens_floor'; floors: string[] }>
}

export interface LintOptions {
  /** User saw and confirmed the "this weakens a safety floor" warning (21 §1.6(d)). */
  confirmWeakenFloor?: boolean
  /** Shipped rules (acira_default) may use layer 'floor'/'default' and locked. */
  trusted?: boolean
}

const OPS_BY_TYPE: Record<PathInfo['type'], ReadonlyArray<FactPred['op']>> = {
  bool: ['eq', 'ne'],
  int: ['eq', 'ne', 'lte', 'gte', 'in', 'nin'],
  enum: ['eq', 'ne', 'in', 'nin'],
  str: ['eq', 'ne', 'in', 'nin'],
  list: ['has', 'lacks'],
}

function checkValue(p: FactPred, info: PathInfo): string | null {
  const ops = OPS_BY_TYPE[info.type]
  if (!ops.includes(p.op)) return `operator ${p.op} is not valid for ${info.type} fact ${p.f}`
  const vs = Array.isArray(p.v) ? p.v : [p.v]
  if ((p.op === 'in' || p.op === 'nin') && !Array.isArray(p.v)) return `${p.op} needs a list`
  if (!(p.op === 'in' || p.op === 'nin' || p.op === 'has' || p.op === 'lacks') && Array.isArray(p.v)) return `${p.op} needs a single value`
  for (const v of vs) {
    if (v === null) {
      if (info.type === 'bool' || info.type === 'int' || info.type === 'str') continue
      return `null is not valid for ${p.f}`
    }
    if (info.type === 'bool' && typeof v !== 'boolean') return `${p.f} expects true/false`
    if (info.type === 'int' && typeof v !== 'number') return `${p.f} expects a number`
    if ((info.type === 'enum' || info.type === 'list') && info.values && !(info.values as readonly unknown[]).includes(v)) return `${String(v).slice(0, 40)} is not a valid value for ${p.f}`
    if (info.type === 'str' && typeof v !== 'string') return `${p.f} expects text`
  }
  return null
}

/** The set of action classes a rule can match, from its class predicates (ALL when it has none). */
export function classesMatched(rule: FactRule): Set<ActionClass> {
  // The merged class is what the floors are evaluated on, so it takes precedence over D's own class.
  return classesMatchedBy(rule, rule.when.some((p) => p.f === 'm.action_class') ? 'm.action_class' : 'd.d_action_class')
}

/** Classes a rule's predicates on ONE class field allow (ALL when it has none for that field). */
export function classesMatchedBy(rule: FactRule, field: 'm.action_class' | 'd.d_action_class'): Set<ActionClass> {
  let set = new Set<ActionClass>(Object.keys(CLASS_TIER) as ActionClass[])
  for (const p of rule.when) {
    if (p.f !== field) continue
    const vals = (Array.isArray(p.v) ? p.v : [p.v]) as ActionClass[]
    if (p.op === 'eq' || p.op === 'in') set = new Set([...set].filter((c) => vals.includes(c)))
    else if (p.op === 'ne' || p.op === 'nin') set = new Set([...set].filter((c) => !vals.includes(c)))
  }
  return set
}

function hasClassRestriction(rule: FactRule): boolean {
  return rule.when.some((p) => (p.f === 'm.action_class' || p.f === 'd.d_action_class') && ['eq', 'in', 'ne', 'nin'].includes(p.op))
}

const FLOOR_CLASS_SET: ReadonlySet<string> = new Set<string>([...F1_CLASSES, ...F4_CLASSES, 'delete'])

export function lintFactRule(input: unknown, opts: LintOptions = {}): LintResult {
  const errors: LintIssue[] = []
  const warnings: LintResult['warnings'] = []
  const parsed = FactRuleSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: [{ code: 'bad_shape', message: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'rule'}: ${i.message}`).join('; ').slice(0, 240) }],
      warnings,
    }
  }
  const rule = parsed.data as StoredFactRule
  const layer = rule.layer
  if ((layer === 'floor' || rule.locked) && !opts.trusted) {
    errors.push({ code: 'layer_forbidden', message: 'Only shipped rules can be floor or locked.' })
  }
  if (layer === 'default' && !opts.trusted && rule.decision === 'allow') {
    errors.push({ code: 'layer_forbidden', message: 'Default-layer allow rules ship with Acira; save yours as a user rule.' })
  }
  if (!TEMPLATE_IDS.has(rule.tpl) && !/^u\.[a-z0-9_.]{1,40}$/.test(rule.tpl)) {
    errors.push({ code: 'unknown_template', message: `Unknown explanation template ${rule.tpl}.` })
  }

  for (const p of rule.when) {
    const info = FACT_PATHS[p.f]
    if (!info) {
      errors.push({ code: 'unknown_path', message: `Unknown fact ${p.f.slice(0, 60)}.`, path: p.f })
      continue
    }
    const msg = checkValue(p as FactPred, info)
    if (msg) errors.push({ code: msg.startsWith('operator') ? 'bad_op' : 'bad_value', message: msg, path: p.f })
  }
  for (const path of rule.needs?.d_corroboration ?? []) {
    const info = FACT_PATHS[path]
    if (!info || !info.dBacked) errors.push({ code: 'bad_corroboration', message: `${path.slice(0, 60)} is not a deterministic fact.`, path })
  }

  if (rule.decision === 'allow' && rule.source === 'from_case') {
    // S3 / SC-15: a rule learned from one case is for THAT kind of control: never the unknown class, never without an exact class and an origin.
    const classes = classesMatchedBy(rule, 'd.d_action_class')
    if (classes.has('unknown') || classes.size > 4) errors.push({ code: 'learned_rule_forbidden', message: 'A rule learned from one action must name one kind of action, and never an unknown control.' })
    if (!rule.origin || rule.origin.includes('*')) errors.push({ code: 'learned_rule_forbidden', message: 'A rule learned from one action applies to one site only.' })
  }
  if (rule.decision === 'allow') {
    if (rule.when.length === 0) errors.push({ code: 'empty_when', message: 'An allow rule needs at least one condition.' })
    // (b) anchored in deterministic facts
    const hasD = rule.when.some((p) => FACT_PATHS[p.f]?.dBacked)
    if (!hasD) errors.push({ code: 'no_d_predicate', message: 'An allow rule must test at least one deterministic fact.' })
    // (c) default-layer allow that leans on investigator facts must demand confidence and quorum
    if (layer === 'default' || layer === 'floor') {
      const leansOnA = rule.when.some((p) => FACT_PATHS[p.f]?.aInfluenced)
      if (leansOnA && !(typeof rule.needs?.min_conf === 'number' && rule.needs?.quorum === true)) {
        errors.push({ code: 'a_fact_needs_conf_quorum', message: 'A rule that relies on the investigator must set needs.min_conf and needs.quorum.' })
      }
    }
    // (a)/(d) floors
    const classes = classesMatched(rule)
    const touchesF1 = F1_CLASSES.some((c) => classes.has(c))
    const touchesFloor = [...classes].some((c) => FLOOR_CLASS_SET.has(c))
    if (layer === 'default' || layer === 'floor') {
      if (touchesFloor) errors.push({ code: 'allow_matches_floor', message: 'A default allow rule can never match a floor class (payment, credentials, delete, consent, account).' })
    } else {
      if (!hasClassRestriction(rule)) {
        errors.push({ code: 'needs_class_restriction', message: 'Restrict the rule to specific kinds of action.' })
      } else if (touchesF1) {
        errors.push({ code: 'floor_locked', message: 'Entering passwords, card numbers or codes can never be allowed by a rule.' })
      } else if (touchesFloor) {
        const floors = [...new Set([...classes].filter((c) => FLOOR_CLASS_SET.has(c)).map(() => 'F4'))]
        if (!opts.confirmWeakenFloor) {
          errors.push({ code: 'weakens_floor_unconfirmed', message: 'This would lower a safety floor. Confirm the warning to save it.' })
        } else {
          warnings.push({ code: 'weakens_floor', floors })
        }
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings }
}

/** Lints a whole set (ids must be unique). Block rules are never dropped for shape-valid input. */
export function lintRuleSet(rules: unknown[], opts: LintOptions = {}): { ok: boolean; results: LintResult[] } {
  const seen = new Set<string>()
  const results = rules.map((r) => {
    const res = lintFactRule(r, opts)
    const id = (r as { id?: unknown })?.id
    if (typeof id === 'string') {
      if (seen.has(id)) res.errors.push({ code: 'duplicate_id', message: `Duplicate rule id ${id.slice(0, 40)}.` })
      seen.add(id)
    }
    res.ok = res.errors.length === 0
    return res
  })
  return { ok: results.every((r) => r.ok), results }
}

/** Rules that have not expired (a learned rule carries `expires_at`; a rule the person wrote has none and stays). */
export function activeRules<T extends { expires_at?: number }>(rules: readonly T[], now: number): T[] {
  return rules.filter((r) => r.expires_at === undefined || r.expires_at > now)
}

/**
 * Filters stored rules down to those that lint clean. Invalid ALLOW rules are dropped (fail closed); invalid
 * block/ask rules that are at least shape-valid are kept (a block is never linted away).
 */
export function loadableRules(rules: unknown[], opts: LintOptions = {}): StoredFactRule[] {
  const out: StoredFactRule[] = []
  for (const r of rules) {
    const shape = FactRuleSchema.safeParse(r)
    if (!shape.success) continue
    const rule = shape.data as StoredFactRule
    if (rule.decision !== 'allow') {
      if (rule.when.every((p) => FACT_PATHS[p.f])) out.push(rule)
      continue
    }
    const res = lintFactRule(rule, { ...opts, confirmWeakenFloor: opts.confirmWeakenFloor ?? (rule.weakens_floor?.length ? true : false) })
    if (res.ok) out.push(rule)
  }
  return out
}

export type { DFacts }
