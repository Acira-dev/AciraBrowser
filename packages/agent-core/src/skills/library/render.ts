// SPDX-License-Identifier: AGPL-3.0-only
// Rendering a library skill: fill {{params}} into the prompt and start page, resolve website rules from the sites the
// user typed. Pure functions; the output feeds R's startRun (prompt, startUrl, seedRules).

import type { SeedRule } from '../../mcp/ports'
import type { LibraryParam, LibrarySkill, RuleTemplate } from './types'

export const MAX_PARAM_CHARS = 2000

// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

export function cleanValue(v: unknown): string {
  return typeof v === 'string' ? v.replace(CTRL, ' ').trim().slice(0, MAX_PARAM_CHARS) : ''
}

/** Values the user typed, merged over the declared defaults. Unknown keys are dropped. */
export function effectiveValues(params: readonly LibraryParam[], given: Record<string, unknown> = {}): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of params) {
    const v = cleanValue(given[p.key])
    out[p.key] = v || p.default || ''
  }
  return out
}

export function missingParams(params: readonly LibraryParam[], values: Record<string, string>): string[] {
  return params.filter((p) => p.required && !values[p.key]?.trim()).map((p) => p.key)
}

/** `{{key}}` or `{{key|fallback}}`; an empty value uses the fallback (or nothing). */
export function fillTemplate(template: string, values: Record<string, string>): string {
  return template
    .replace(/\{\{\s*([a-z][a-z0-9_]*)\s*(?:\|([^}]*))?\}\}/gi, (_m, key: string, fallback?: string) => {
      const v = values[key]
      return v && v.trim() ? v : (fallback ?? '').trim()
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/ {2,}/g, ' ')
    .trim()
}

/** Websites named by a param: "shop.test, https://other.test/path" -> ["https://shop.test", "https://other.test"]. */
export function originsFromValue(value: string): string[] {
  const out: string[] = []
  for (const token of value.split(/[\s,;]+/)) {
    const t = token.trim()
    if (!t) continue
    try {
      const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`)
      const webProtocol = u.protocol === 'https:' || u.protocol === 'http:'
      if (webProtocol && (u.hostname.includes('.') || u.hostname === 'localhost') && !out.includes(u.origin)) out.push(u.origin)
    } catch {
      /* not a site */
    }
    if (out.length >= 5) break
  }
  return out
}

export interface RenderedSkill {
  prompt: string
  startUrl?: string
  rules: SeedRule[]
  /** Required params still empty. */
  missing: string[]
  values: Record<string, string>
}

function startUrlOf(template: string | undefined, values: Record<string, string>): string | undefined {
  if (!template) return undefined
  const filled = fillTemplate(template, values)
  const first = originsFromValue(filled)[0]
  if (!first) return undefined
  // keep the full address when the user gave one, else the origin
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(filled) ? filled : `https://${filled}`)
    return u.toString()
  } catch {
    return first
  }
}

function ruleOf(t: RuleTemplate, origin?: string): SeedRule {
  return {
    layer: 'task',
    scope: t.scope,
    ...(origin ? { origin } : {}),
    actionClass: t.actionClass,
    decision: t.decision,
    locked: false,
    source: 'skill',
    ...(t.note ? { note: t.note } : {}),
  }
}

/** Fills the prompt and start page, and turns rule templates into task rules (website rules only for sites the user named). */
export function renderLibrarySkill(skill: LibrarySkill, given: Record<string, unknown> = {}): RenderedSkill {
  const values = effectiveValues(skill.params, given)
  const missing = missingParams(skill.params, values)
  const rules: SeedRule[] = []
  for (const t of skill.rules) {
    if (t.scope === 'general') {
      rules.push(ruleOf(t))
      continue
    }
    const origins = t.originFrom ? originsFromValue(fillTemplate(`{{${t.originFrom}}}`, values)) : []
    for (const o of origins) rules.push(ruleOf(t, o))
  }
  const startUrl = startUrlOf(skill.startUrl, values)
  return { prompt: fillTemplate(skill.prompt, values), ...(startUrl ? { startUrl } : {}), rules, missing, values }
}
