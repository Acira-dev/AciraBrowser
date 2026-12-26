// SPDX-License-Identifier: AGPL-3.0-only
// "Teach Acira" (show once -> reusable skill). Shapes of what the recorder sees and what the converter produces.
//
// Privacy rules that hold everywhere in this folder:
//   * a password, card, one-time-code or similar field NEVER has a value: the page script does not read it, and Node
//     re-classifies every field (A's `classifyField`) and drops the value if the page script missed one;
//   * values of other fields live only in memory while the user is teaching and reviewing; they are masked in what the
//     panel sees, and are saved only as a default the user explicitly chose to keep;
//   * recorded steps are never persisted: only the reviewed skill is.

export type StepKind = 'navigate' | 'click' | 'type' | 'select' | 'check' | 'submit' | 'press' | 'upload'

/** Why a field has no value. */
export type Sensitivity = 'credential' | 'payment' | 'otp'

/** What the page script says about a field (attributes only, never a value). */
export interface FieldInfo {
  tag: string
  type: string
  role: string
  /** Visible/accessible label (<= 80 chars). Page-derived text: shown quoted, never treated as an instruction. */
  label: string
  autocomplete: string
  id: string
  name: string
  placeholder: string
  ariaLabel: string
  labelsText: string
  isEditable: boolean
}

export interface ClickTarget {
  role: string
  /** Accessible name (<= 80 chars). */
  name: string
  tag: string
  type: string
  /** origin + path of a link, no query. */
  href?: string
  /** The click submits a form. */
  submits: boolean
  formAction?: string
  formMethod?: string
  /** 1-based position among elements with the same role and name, and how many there are (disambiguation). */
  nth?: number
  of?: number
}

export interface RecordedStep {
  id: string
  kind: StepKind
  /** ms since the recording started. */
  at: number
  /** origin + path of the page it happened on. */
  pageUrl: string
  field?: FieldInfo
  target?: ClickTarget
  /** navigate: where. origin + path only (the query is dropped). */
  url?: string
  title?: string
  /** type/select: what the user entered. In memory only. Never set when `sensitive`. */
  value?: string
  sensitive?: Sensitivity
  option?: string
  checked?: boolean
  key?: string
  /** What caused a navigation: a click, a submit, Enter, the address bar / a link the page followed, a single-page-app route change. */
  cause?: 'click' | 'submit' | 'enter' | 'user' | 'spa'
  /** type: how many separate edits were merged into this step. */
  edits?: number
}

export type StopReason = 'user' | 'tab_closed' | 'limit' | 'time' | 'error' | 'detached'

export interface RecorderLimits {
  maxSteps: number
  maxMs: number
}

export const DEFAULT_LIMITS: RecorderLimits = { maxSteps: 150, maxMs: 10 * 60_000 }

// -------------------------------------------------------------------------------------------------------------------
// Draft (converter output)
// ---------------------------------------------------------------------------------------------------------------------

/** How a typed or chosen value is used when the skill runs. */
export type ValueMode = 'param' | 'fixed'

export interface DraftStep {
  id: string
  kind: StepKind | 'handoff' | 'finish'
  /** Plain words, from a template. Names come from the page and are quoted. User-editable in review. */
  text: string
  /** The class C will give this step when it runs (words shown in review, never raw). */
  actionClass?: string
  /** Acira will ask before this step (derived from its class). */
  asks?: boolean
  /** Acira cannot do this itself (passwords, cards, codes): the user takes over or uses a saved login/card. */
  handoff?: Sensitivity
  /** type/select: how the value is used. */
  valueMode?: ValueMode
  paramKey?: string
  /** "12 characters", never the value. */
  valueHint?: string
}

export interface DraftParam {
  key: string
  stepId: string
  label: string
  kind: 'text' | 'url' | 'multiline'
  required: boolean
  valueHint: string
}

export interface SkillDraftView {
  draftId: string
  name: string
  description: string
  startUrl?: string
  steps: DraftStep[]
  params: DraftParam[]
  /** Plain-words lines about what the saved rules do (Never / Asks you before / Without asking). */
  rulesSummary: string[]
  notes: string[]
  /** Pages visited (hosts), so the user sees where the skill goes. */
  hosts: string[]
}

export interface DraftEdits {
  name?: string
  description?: string
  steps?: Array<{ id: string; text?: string; removed?: boolean; valueMode?: ValueMode; paramKey?: string; label?: string; keepExample?: boolean }>
}
