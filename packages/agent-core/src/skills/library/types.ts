// SPDX-License-Identifier: AGPL-3.0-only
// The built-in Skills gallery (F27 paid-value pack): curated, ready-to-run tasks. A library skill is a TEMPLATE: a prompt
// with {{params}}, a start page, task-rule templates, a posture and a suggested schedule. Nothing here executes anything:
// running one renders it and hands the prompt + seed rules to R's startRun, so every action still passes the gate.

import type { ActionClass, Decision } from '../../contracts'

export type LibraryGroupId = 'inbox' | 'research' | 'shopping' | 'work' | 'jobs' | 'social' | 'travel' | 'dev'

export interface LibraryGroup {
  id: LibraryGroupId
  title: string
  blurb: string
}

export interface LibraryParam {
  key: string
  label: string
  placeholder?: string
  /** Pre-filled value; the user can change it. */
  default?: string
  required?: boolean
  /** text (one line) | url (a web address) | multiline (pasted text, one item per line). */
  kind?: 'text' | 'url' | 'multiline'
}

/** A task rule before the run: no id/revision/createdAt (R assigns them), always layer 'task', source 'skill'. */
export interface RuleTemplate {
  scope: 'general' | 'website'
  actionClass: ActionClass
  decision: Decision
  /** website scope only: the param whose value names the site(s) (a web address or a list of sites). */
  originFrom?: string
  note?: string
}

export interface ScheduleSuggestion {
  frequency: 'once' | 'hourly' | 'daily' | 'weekdays' | 'weekly'
  /** HH:MM local. */
  time: string
  /** 0 = Sunday (weekly). */
  day?: number
  every?: number
  /** Plain words shown on the card, e.g. "Every weekday at 8:00". */
  label: string
}

export interface LibrarySkill {
  id: string
  group: LibraryGroupId
  title: string
  /** One line: what you get. */
  tagline: string
  /**
   * The task in the user's own voice, with `{{key}}` or `{{key|fallback words}}` placeholders. The fallback is used when
   * the user leaves the param empty.
   */
  prompt: string
  params: LibraryParam[]
  /** Template for the page to start on, e.g. `{{inbox}}`. */
  startUrl?: string
  rules: RuleTemplate[]
  /** read_only: Acira can look but never change anything. ask_first: it can act and asks before anything that matters. */
  posture: 'read_only' | 'ask_first'
  schedule?: ScheduleSuggestion
  /** The task reads what it reported last time (price drops, page changes) through the `previous_result` tool. */
  usesPreviousResult?: boolean
  /** A prompt to paste into an external agent (Claude Code, Codex) connected to Acira: it works under the same rules. */
  externalPrompt?: string
}

/** What the panel gets: the template without anything it cannot show. */
export interface LibraryCard extends Omit<LibrarySkill, 'rules'> {
  library: true
  /** Always true for the card; lets a mixed list tell the built-in from "My skills". */
  writes: boolean
  rules: Array<Pick<RuleTemplate, 'scope' | 'actionClass' | 'decision' | 'originFrom'>>
}
