// SPDX-License-Identifier: AGPL-3.0-only
// Stream C panel feature: Settings > Rules (General | Websites | Elements), the permission card row, the shared rule
// editor and the Rules chip popover. Registry slots: see src/app/registry.ts.
import type { PanelFeature } from '../../app/registry'
import { RuleEditor } from './RuleEditor'
import { RuleRow } from './RuleRow'
import { RulesChipPopover } from './RulesChipPopover'
import { RulesSettings } from './RulesSettings'
import { SitePostureChip } from './SitePosture'


import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  // S2: one-tap posture chip for the current tab's site (effective rules + sensitive-site packs)
  composerChips: [SitePostureChip],
  settings: {
    id: 'rules',
    title: tr("aciraSettings.rules"),
    get description() { return tr("pn.rules.whatAciraMayDoOn") }, // worded when shown, not when this file loads: the AI the chat uses is the actor (i18n setAiName)
    Component: RulesSettings,
  },
  RuleRow,
  RuleEditor,
  RulesChipPopover,
}

export { RuleEditor } from './RuleEditor'
export { RuleRow } from './RuleRow'
export { RulesChipPopover } from './RulesChipPopover'
export { RulesSettings } from './RulesSettings'
export { SitePostureChip } from './SitePosture'
export { RuleChangeCard } from './RuleChangeCard'
export { AddRule } from './AddRule'
export { useRulesChipCount } from './useRules'
export * from './model'
