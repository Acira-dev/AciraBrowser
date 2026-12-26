// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: the Skills gallery. Cards come from `skills.list {library:true}` (templates built into Acira; see
// packages/agent-core/src/skills/library). Nothing here runs a skill: the panel renders the form and asks main.
import type { SkillView } from './model'

import { tr, listFacts } from '../../ui/tr'
import { CLASS_LABEL } from '../../approvals/reasons'
export type GroupId = 'inbox' | 'research' | 'shopping' | 'work' | 'jobs' | 'social' | 'travel' | 'dev'

export interface GalleryGroup {
  id: GroupId
  title: string
  blurb: string
}

export interface GalleryParam {
  key: string
  label: string
  placeholder?: string
  default?: string
  required?: boolean
  kind?: 'text' | 'url' | 'multiline'
}

export interface GalleryRule {
  scope: 'general' | 'website'
  actionClass: string
  decision: 'allow' | 'ask' | 'block'
  originFrom?: string
}

export interface GallerySchedule {
  frequency: 'once' | 'hourly' | 'daily' | 'weekdays' | 'weekly'
  time: string
  day?: number
  every?: number
  label: string
}

export interface GalleryCard {
  library: true
  /** One of my own skills (taught by showing) rather than a ready-made one: run by id, scheduled through a filled-in copy. */
  mine?: boolean
  id: string
  group: GroupId
  title: string
  tagline: string
  prompt: string
  params: GalleryParam[]
  startUrl?: string
  posture: 'read_only' | 'ask_first'
  writes: boolean
  schedule?: GallerySchedule
  usesPreviousResult?: boolean
  externalPrompt?: string
  rules: GalleryRule[]
}

export interface Gallery {
  groups: GalleryGroup[]
  cards: GalleryCard[]
}

/** One of MY skills that asks for values each time (a taught skill), shaped like a gallery card so the same form runs it. */
export function cardFromSkill(s: SkillView): GalleryCard {
  const rules: GalleryRule[] = s.taskRules.map((r) => ({ scope: r.scope === 'website' ? 'website' : 'general', actionClass: String(r.actionClass), decision: r.decision as GalleryRule['decision'] }))
  return {
    library: true,
    mine: true,
    id: s.id,
    group: 'work',
    title: s.name,
    tagline: s.description,
    prompt: s.template ?? s.prompt,
    params: s.params ?? [],
    ...(s.startUrl ? { startUrl: s.startUrl } : {}),
    posture: s.posture === 'read_only' ? 'read_only' : 'ask_first',
    writes: rules.some((r) => r.decision === 'ask'),
    rules,
  }
}

export function normalizeGallery(raw: unknown): Gallery {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return { groups: Array.isArray(r.groups) ? (r.groups as GalleryGroup[]) : [], cards: Array.isArray(r.cards) ? (r.cards as GalleryCard[]) : [] }
}

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*(?:\|([^}]*))?\}\}/gi

/** Same rule as main: {{key}} or {{key|fallback}}; an empty value uses the fallback. */
export function renderPrompt(template: string, values: Record<string, string>): string {
  return template
    .replace(PLACEHOLDER, (_m, key: string, fallback?: string) => {
      const v = values[key]
      return v && v.trim() ? v.trim() : (fallback ?? '').trim()
    })
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

export function initialValues(params: readonly GalleryParam[]): Record<string, string> {
  return Object.fromEntries(params.map((p) => [p.key, p.default ?? '']))
}

export function missingLabels(params: readonly GalleryParam[], values: Record<string, string>): string[] {
  return params.filter((p) => p.required && !values[p.key]?.trim()).map((p) => p.label)
}

/** "Only reads" or "Asks before it changes anything": computed from the rules, not from a claim on the card. */
export function safetyBadge(card: GalleryCard): { text: string; tone: 'reads' | 'asks' } {
  return card.writes ? { text: tr("pn.skills.gallerymodel.asksBeforeItChangesAnything"), tone: 'asks' } : { text: tr("pn.skills.gallerymodel.onlyReadsNeverBuysSends"), tone: 'reads' }
}

/** Plain-words lines about what the skill's rules do. Never raw rule data. */
export function ruleSummary(rules: readonly GalleryRule[]): string[] {
  const list = (d: GalleryRule['decision'], scope: GalleryRule['scope']) => [
    ...new Set(rules.filter((r) => r.decision === d && r.scope === scope).map((r) => CLASS_LABEL[r.actionClass as keyof typeof CLASS_LABEL] ?? r.actionClass)),
  ]
  const out: string[] = []
  const never = list('block', 'general')
  const asks = list('ask', 'general')
  const free = list('allow', 'website')
  if (never.length) out.push(tr('pn.skills.gallerymodel.never', { join: listFacts(never) }))
  if (asks.length) out.push(tr("pn.skills.gallerymodel.asksYouBefore", { join: listFacts(asks) }))
  if (free.length) out.push(tr("pn.skills.gallerymodel.onTheSiteYouEnter", { join: listFacts(free) }))
  return out
}

/** What a brand-new chat shows first. */
export const FEATURED_IDS: readonly string[] = ['inbox-triage', 'compare-products', 'summarize-article', 'cheapest-price', 'monitor-page', 'form-fill']

export const DAY_WORDS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
