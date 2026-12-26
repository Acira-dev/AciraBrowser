// SPDX-License-Identifier: AGPL-3.0-only
// The built-in Skills gallery: 21 curated tasks in 8 groups. See types.ts for the shape and render.ts for how a skill is
// turned into a prompt + seed rules. `libraryCards()` is what the panel shows.

import { DOCUMENTS } from './documents'
import { INBOX_RESEARCH } from './inbox-research'
import { JOBS_SOCIAL } from './jobs-social'
import { CHANGE_CLASSES } from './rules'
import { SHOPPING_WORK } from './shopping-work'
import { TRAVEL_DEV } from './travel-dev'
import type { LibraryCard, LibraryGroup, LibrarySkill } from './types'

export const LIBRARY_GROUPS: readonly LibraryGroup[] = [
  { id: 'inbox', title: 'Inbox & email', blurb: 'Know what needs you. Drafts wait for your OK.' },
  { id: 'research', title: 'Research', blurb: 'Tables and short answers, with where each fact came from.' },
  { id: 'shopping', title: 'Shopping', blurb: 'Find the best price. It never buys.' },
  { id: 'work', title: 'Work admin', blurb: 'Forms, tables and rows. It stops before it saves.' },
  { id: 'jobs', title: 'Jobs', blurb: 'Roles that fit, and notes you can copy.' },
  { id: 'social', title: 'Social', blurb: 'What people say. Posts are drafted for you to approve.' },
  { id: 'travel', title: 'Travel', blurb: 'Options side by side. It never books.' },
  { id: 'dev', title: 'Dev', blurb: 'Staging checks. Also works from Claude Code connected to Acira.' },
]

export const LIBRARY: readonly LibrarySkill[] = [...INBOX_RESEARCH, ...DOCUMENTS, ...SHOPPING_WORK, ...JOBS_SOCIAL, ...TRAVEL_DEV]

export function getLibrarySkill(id: string): LibrarySkill | undefined {
  return LIBRARY.find((s) => s.id === id)
}

/** Can this skill do something that changes things (with an Ask for each), or does it only look? */
export function canChangeThings(s: LibrarySkill): boolean {
  return s.posture !== 'read_only' && s.rules.some((r) => r.decision === 'ask' && CHANGE_CLASSES.filter((c) => c !== 'submit_form').includes(r.actionClass as never))
}

export function libraryCard(s: LibrarySkill): LibraryCard {
  return {
    library: true,
    id: s.id,
    group: s.group,
    title: s.title,
    tagline: s.tagline,
    prompt: s.prompt,
    params: s.params,
    ...(s.startUrl ? { startUrl: s.startUrl } : {}),
    posture: s.posture,
    ...(s.schedule ? { schedule: s.schedule } : {}),
    ...(s.usesPreviousResult ? { usesPreviousResult: true } : {}),
    ...(s.externalPrompt ? { externalPrompt: s.externalPrompt } : {}),
    writes: canChangeThings(s),
    rules: s.rules.map((r) => ({ scope: r.scope, actionClass: r.actionClass, decision: r.decision, ...(r.originFrom ? { originFrom: r.originFrom } : {}) })),
  }
}

export function libraryCards(): LibraryCard[] {
  return LIBRARY.map(libraryCard)
}

export { fillTemplate, originsFromValue, renderLibrarySkill, effectiveValues, missingParams } from './render'
export type { RenderedSkill } from './render'
export type { LibraryCard, LibraryGroup, LibraryGroupId, LibraryParam, LibrarySkill, RuleTemplate, ScheduleSuggestion } from './types'
