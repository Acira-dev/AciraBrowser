// SPDX-License-Identifier: AGPL-3.0-only
// Feature registry: every `src/features/<name>/index.ts` exports `feature: PanelFeature`. The panel shell reads
// the slots below and tolerates empty features (`export const feature = {}`), so streams land independently.
import type { ComponentType } from 'react'
import type { ApprovalRequest, CardRow, Decision, PermissionCard, ProfileRef, Rule, RunEvent, RunState } from '@contracts'

import { tr } from '../ui/tr'
/** The RunEvent member whose `type` includes T (some members cover two types, e.g. schedule.fired | schedule.missed). */
export type EventOf<T extends RunEvent['type']> = RunEvent extends infer E ? (E extends { type: infer U } ? ([T] extends [U] ? E : never) : never) : never

/** Props for a renderer of one RunEvent type (quarantine lines, consent cards, lease/schedule/memory cards ...). */
export interface EventRendererProps<T extends RunEvent['type'] = RunEvent['type']> {
  event: EventOf<T>
  chatId: string
  runId: string
  /** True when the shell pins this card above the composer (it needs the user now). */
  pinned?: boolean
  /** Run state at render time; lets a card show itself as answered once the run moved on. */
  runState?: RunState
  /** CALM: drawn in the Activity drawer (every event in full), not in the thread's work log. */
  activity?: boolean
}

export interface SettingsSectionDef {
  /** Canonical ids in shell order: model rules accounts vault agents connectors schedules skills memory phone privacy import safety. */
  id: string
  title: string
  /** One plain sentence shown under the title (optional). */
  description?: string
  order?: number
  /** The section draws its own head (title, lede and a button on the right, as the browser's History page does): Settings leaves its own h1 and lede out and gives the words through SettingsPageWordsContext. */
  ownHead?: boolean
  /** The section is drawn INSIDE another section of the same page (that section places it with `<EmbeddedSection id=…>`), not as a group of its own: Settings > Model's Advanced fold holds "Let other apps control Acira". */
  within?: string
  Component: ComponentType
}

export interface RuleRowProps {
  row: CardRow
  /** Locked rows render read-only with row.lockedReason. */
  editable?: boolean
  /** Edits are proposals: the shell sends them to main (`card.edit`), the policy engine clamps and returns the card. */
  onChange?: (patch: { decision?: Decision; enabled?: boolean; scope?: 'task' | 'saved' }) => void
  /** 90 §4 (the rules card): the decision word swaps for a segmented control in place, on the same line. */
  inline?: boolean
}

export interface RuleEditorProps {
  rule: Rule
  /** Site label for the scope toggle "This task | Always on <site>". */
  site?: string
  locked?: boolean
  lockedReason?: string
  onChange: (patch: { decision?: Decision; scope?: 'task' | 'saved' }) => void
  onClose?: () => void
}

export interface RulesChipPopoverProps {
  chatId: string
  runId?: string
  onOpenSettings: () => void
  onClose: () => void
}

/** 100 §3.2: a result action is a menu row in the answer's More menu that opens its form in a panel: `view="row"` draws only the row (`onOpen` opens the form),
 *  `view="form"` draws the form (`onClose` closes it, `onDone` says what happened). With no `view` it is the older standalone trigger with its inline form. */
export interface ResultActionProps { runId: string; chatId: string; view?: 'row' | 'form'; onOpen?: () => void; onClose?: () => void; onDone?: (message: string) => void }

export interface PanelFeature {
  /** Settings sheet sections (one or several). */
  settings?: SettingsSectionDef | SettingsSectionDef[]
  /** Inline renderers by event type, drawn at the event's chronological position in the chat. */
  eventRenderers?: { [T in RunEvent['type']]?: ComponentType<EventRendererProps<T>> }
  /** Account badge (colour dot + initial + name); used on every step, card and pill. E owns the real one. */
  ProfileBadge?: ComponentType<{ profile: ProfileRef; size?: 'sm' | 'md' }>
  RuleRow?: ComponentType<RuleRowProps>
  RuleEditor?: ComponentType<RuleEditorProps>
  RulesChipPopover?: ComponentType<RulesChipPopoverProps>
  /** D: "Why you are asked" row for an approval raised by a quarantine case. */
  WhyAskedRow?: ComponentType<{ caseId: string; runId?: string }>
  /** F: replay player for a finished run (opens as a sheet over the chat). */
  ReplayView?: ComponentType<{ runId: string; onClose?: () => void; /** Round 101 (S-20): said once, as a plain line under the header, never as a toast over the steps: the replay opened in a new tab, and the way back. */ movedNote?: { text: string; actionLabel: string; onAction: () => void } }>
  /** G: extra buttons next to [Watch replay] [Copy] [Run again] (e.g. "Save as skill"). */
  resultActions?: ComponentType<ResultActionProps>[]
  /** Extra block inside the approval card (e.g. D's case details). */
  approvalExtras?: ComponentType<{ approval: ApprovalRequest }>
  /** Shown under the first-run model card (V: "Bring your browser data"). */
  firstRun?: ComponentType
  /** P: the "Acira account" option of the Connect AI step (Sign in / Pro includes the AI). Call onConnected once the account can run tasks. */
  accountConnect?: ComponentType<{ onConnected: () => void }>
  /** C: the card for a plain-language rule change or "Save to my rules" (card.target === 'saved'): Apply / Edit / Cancel, no Run. A module may instead export `RuleChangeCard`. */
  RuleChangeCard?: ComponentType<RuleChangeCardSlotProps>
  /** C: live count for the Rules chip. A module may instead export `useRulesChipCount`. */
  useRulesChipCount?: (chatId: string, runId?: string) => number
  /** G: "Teach by showing" (show a task once, get a skill). `compact` is just the button. A module may instead export `TeachPanel`. */
  TeachPanel?: ComponentType<TeachPanelSlotProps>
  /** G: the ready-made task cards of a brand-new chat (one click starts the task in this chat). It is also the "Try one" step of the first run. */
  emptyState?: ComponentType<{ chatId: string }>
  /** G: the form a ready-made task opens from the composer's "/" menu. A module may instead export `SkillRunForm`. */
  SkillRunForm?: ComponentType<SkillRunFormSlotProps>
  /** G: gallery of starter tasks (skills) drawn in the empty chat and in the first-run "Try one" step. */
  starterGallery?: ComponentType<StarterGalleryProps>
  /** Extra chips in the composer's chip row (G: MemoryChip). A module may instead export `ComposerChip` or `MemoryChip`. */
  composerChips?: ComponentType<{ chatId: string }>[]
}

export interface StarterTask { prompt: string; skillId?: string; title?: string }
export interface StarterGalleryProps {
  chatId: string
  /** Start this task now (the shell sends it like a typed message; a skill id is passed as the chat's skill). */
  onStart: (task: StarterTask) => void
  /** Show at most this many cards (the empty chat shows 3, the first-run step 3). */
  limit?: number
}

export interface SkillRunFormSlotProps {
  card: any
  chatId?: string
  mode: 'run' | 'schedule'
  onClose: () => void
  onDone?: (message: string) => void
}

export interface RuleChangeCardSlotProps {
  card: PermissionCard
  interactive?: boolean
  onApplied?: (r: { applied: number; saved: number }) => void
  onCancel?: () => void
  onRevised?: (card: PermissionCard, notes: any[]) => void
}

export interface TeachPanelSlotProps {
  compact?: boolean
  onSaved?: (name: string) => void
}

export interface PermissionCardProps { card: PermissionCard }

export const CANONICAL_SECTIONS: Array<{ id: string; title: string }> = [
  { id: 'model', title: tr("aciraSettings.model") },
  { id: 'plan', title: tr("pn.registry.planUsage") },
  { id: 'rules', title: tr("aciraSettings.rules") },
  { id: 'activity', title: tr("aciraSettings.activity") },
  { id: 'auditlog', title: tr("aciraSettings.auditlog") },
  { id: 'backtest', title: tr("aciraSettings.backtest") },
  { id: 'websearch', title: tr("pn.registry.webSearch") },
  { id: 'accounts', title: tr("pn.registry.accountAccess") },
  { id: 'vault', title: tr("aciraSettings.vault") },
  { id: 'agents', title: tr("pn.registry.letOtherAppsControlAcira") },
  { id: 'connectors', title: tr("aciraSettings.connectors") },
  { id: 'integrations', title: tr("pn.registry.moreAppsAndChatApps") },
  { id: 'schedules', title: tr("aciraSettings.schedules") },
  { id: 'skills', title: tr("aciraSettings.skills") },
  { id: 'files', title: tr("settings.groupFiles") },
  { id: 'memory', title: tr("aciraSettings.memory") },
  { id: 'phone', title: tr("aciraSettings.phone") },
  { id: 'privacy', title: tr("pn.registry.privacyRecording") },
  { id: 'leaves', title: tr("pn.registry.whatLeavesThisComputer") },
  { id: 'enterprise', title: tr('ent.title') },
  { id: 'import', title: tr("setup.import") },
  { id: 'safety', title: tr("pn.registry.safety") },
  { id: 'help', title: tr("pn.registry.helpFeedback") },
  { id: 'about', title: tr("section.about") },
  { id: 'plans', title: tr("aciraSettings.plans") }, // PLANS (24 Dec 2026): its own page under Your AI, opened by every "See plans"
]

export interface Registry {
  settings: SettingsSectionDef[]
  eventRenderers: { [T in RunEvent['type']]?: ComponentType<EventRendererProps<any>> }
  ProfileBadge?: PanelFeature['ProfileBadge']
  RuleRow?: PanelFeature['RuleRow']
  RuleEditor?: PanelFeature['RuleEditor']
  RulesChipPopover?: PanelFeature['RulesChipPopover']
  WhyAskedRow?: PanelFeature['WhyAskedRow']
  ReplayView?: PanelFeature['ReplayView']
  resultActions: ComponentType<ResultActionProps>[]
  approvalExtras: ComponentType<{ approval: ApprovalRequest }>[]
  firstRun?: PanelFeature['firstRun']
  composerChips: ComponentType<{ chatId: string }>[]
  accountConnect?: PanelFeature['accountConnect']
  emptyState?: PanelFeature['emptyState']
  TeachPanel?: PanelFeature['TeachPanel']
  RuleChangeCard?: PanelFeature['RuleChangeCard']
  useRulesChipCount?: PanelFeature['useRulesChipCount']
  SkillRunForm?: PanelFeature['SkillRunForm']
  starterGallery?: PanelFeature['starterGallery']
}

type FeatureModule = { feature?: unknown; ComposerChip?: unknown; MemoryChip?: unknown; SkillRunForm?: unknown; RuleChangeCard?: unknown; useRulesChipCount?: unknown; TeachPanel?: unknown } | undefined | null

function asFeature(m: FeatureModule): PanelFeature {
  const f = m?.feature
  return f && typeof f === 'object' ? (f as PanelFeature) : {}
}

/** Pure merge (also used by tests). First feature (folder order) wins a single-component slot. */
export function buildRegistry(modules: Record<string, FeatureModule>): Registry {
  const reg: Registry = { settings: [], eventRenderers: {}, resultActions: [], approvalExtras: [], composerChips: [] }
  for (const key of Object.keys(modules).sort()) {
    const f = asFeature(modules[key])
    const list = Array.isArray(f.settings) ? f.settings : f.settings ? [f.settings] : []
    for (const s of list) if (s && typeof s.id === 'string' && s.Component) reg.settings.push(s)
    for (const [type, Comp] of Object.entries(f.eventRenderers ?? {})) {
      if (Comp && !(type in reg.eventRenderers)) (reg.eventRenderers as Record<string, unknown>)[type] = Comp
    }
    reg.ProfileBadge ??= f.ProfileBadge
    reg.RuleRow ??= f.RuleRow
    reg.RuleEditor ??= f.RuleEditor
    reg.RulesChipPopover ??= f.RulesChipPopover
    reg.WhyAskedRow ??= f.WhyAskedRow
    reg.ReplayView ??= f.ReplayView
    reg.resultActions.push(...(f.resultActions ?? []))
    if (f.approvalExtras) reg.approvalExtras.push(f.approvalExtras)
    reg.firstRun ??= f.firstRun
    reg.accountConnect ??= f.accountConnect
    reg.emptyState ??= f.emptyState
    reg.TeachPanel ??= f.TeachPanel ?? (typeof modules[key]?.TeachPanel === 'function' ? (modules[key]!.TeachPanel as PanelFeature['TeachPanel']) : undefined)
    reg.RuleChangeCard ??= f.RuleChangeCard ?? (typeof modules[key]?.RuleChangeCard === 'function' ? (modules[key]!.RuleChangeCard as PanelFeature['RuleChangeCard']) : undefined)
    reg.useRulesChipCount ??= f.useRulesChipCount ?? (typeof modules[key]?.useRulesChipCount === 'function' ? (modules[key]!.useRulesChipCount as PanelFeature['useRulesChipCount']) : undefined)
    reg.SkillRunForm ??= f.SkillRunForm ?? (typeof modules[key]?.SkillRunForm === 'function' ? (modules[key]!.SkillRunForm as PanelFeature['SkillRunForm']) : undefined)
    reg.starterGallery ??= f.starterGallery
    reg.composerChips.push(...(f.composerChips ?? []))
    for (const exported of [modules[key]?.ComposerChip, modules[key]?.MemoryChip]) {
      if (typeof exported === 'function' && !reg.composerChips.includes(exported as never)) reg.composerChips.push(exported as ComponentType<{ chatId: string }>)
    }
  }
  const rank = (id: string) => {
    const i = CANONICAL_SECTIONS.findIndex(c => c.id === id)
    return i < 0 ? 1000 : i
  }
  reg.settings.sort((a, b) => rank(a.id) - rank(b.id) || (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title))
  return reg
}

let cached: Registry | undefined

/** The live registry (eager glob of every features/<name>/index.ts). */
export function getRegistry(): Registry {
  if (!cached) {
    const mods = import.meta.glob('../features/*/index.ts', { eager: true }) as Record<string, FeatureModule>
    cached = buildRegistry(mods)
  }
  return cached
}

/** Test hook. */
export function setRegistryForTests(r: Registry | undefined): void {
  cached = r
}
