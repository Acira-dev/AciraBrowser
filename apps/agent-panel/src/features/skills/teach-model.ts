import { tr } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: "Teach Acira" (show once -> reusable skill). Shapes of the teach answers (packages/agent-core/src/skills/teach).
// The panel never sees a typed value: only counts and hints like "12 characters", until the user presses Show on one value.

export type Handoff = 'credential' | 'payment' | 'otp'
export type ValueMode = 'param' | 'fixed'

export interface TeachStep {
  id: string
  kind: string
  text: string
  actionClass?: string
  asks?: boolean
  handoff?: Handoff
  valueMode?: ValueMode
  paramKey?: string
  valueHint?: string
}

export interface TeachParam {
  key: string
  stepId: string
  label: string
  kind: 'text' | 'url' | 'multiline'
  required: boolean
  valueHint: string
}

export interface TeachDraft {
  draftId: string
  name: string
  description: string
  startUrl?: string
  steps: TeachStep[]
  params: TeachParam[]
  rulesSummary: string[]
  notes: string[]
  hosts: string[]
}

export type StopReason = 'user' | 'tab_closed' | 'limit' | 'time' | 'error' | 'detached'

export interface TeachStatus {
  state: 'idle' | 'recording' | 'review'
  steps?: number
  host?: string
  startedAt?: number
  draft?: TeachDraft
  endedBecause?: StopReason
  note?: string
}

export const END_TEXT: Partial<Record<StopReason, string>> = {
  tab_closed: tr("pn.skills.teachmodel.theTabWasClosedSo"),
  limit: tr("pn.skills.teachmodel.aciraStoppedWatchingBecauseThe"),
  time: tr("pn.skills.teachmodel.aciraStoppedWatchingAfter10"),
  error: tr("pn.skills.teachmodel.aciraLostThePageAnd"),
  detached: tr("pn.skills.teachmodel.anotherToolTookOverThe"),
}

export const HANDOFF_BADGE: Record<Handoff, string> = {
  credential: tr("pn.skills.teachmodel.youTakeOverPassword"),
  payment: tr("pn.skills.teachmodel.youTakeOverCard"),
  otp: tr("pn.skills.teachmodel.youTakeOverCode"),
}

export function normalizeTeach(raw: unknown): TeachStatus {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const t = (r.teach && typeof r.teach === 'object' ? r.teach : r) as Record<string, unknown>
  const state = t.state === 'recording' || t.state === 'review' ? t.state : 'idle'
  return {
    state,
    ...(typeof t.steps === 'number' ? { steps: t.steps } : {}),
    ...(typeof t.host === 'string' ? { host: t.host } : {}),
    ...(typeof t.startedAt === 'number' ? { startedAt: t.startedAt } : {}),
    ...(t.draft && typeof t.draft === 'object' ? { draft: t.draft as TeachDraft } : {}),
    ...(typeof t.endedBecause === 'string' ? { endedBecause: t.endedBecause as StopReason } : {}),
    ...(typeof t.note === 'string' ? { note: t.note } : {}),
  }
}

/** What the user changed in review, per step. Sent as `edits` when saving. */
export interface StepEdit {
  text?: string
  removed?: boolean
  valueMode?: ValueMode
  label?: string
  keepExample?: boolean
}

export function buildEdits(name: string, description: string, edits: Record<string, StepEdit>): { name: string; description: string; steps: Array<{ id: string } & StepEdit> } {
  return {
    name: name.trim(),
    description: description.trim(),
    steps: Object.entries(edits)
      .filter(([, e]) => Object.keys(e).length > 0)
      .map(([id, e]) => ({ id, ...e })),
  }
}

export const DEFAULT_DISCLOSURE =
  tr("pn.skills.teachmodel.aciraWillWatchThisTab")
