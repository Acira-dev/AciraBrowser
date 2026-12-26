// SPDX-License-Identifier: AGPL-3.0-only
// Stream G panel feature: the Skills gallery (Settings > Skills: ready-made + My skills), the "Save as skill" result
// action, and the pieces the shell can place elsewhere:
//   * `SkillsEmptyState` - six featured ready-made tasks for a brand-new chat (REQUEST to U: `PanelFeature.emptyState`).
//   * `TeachPanel` - "Teach by showing" (record once, review, save as a skill). `<TeachPanel compact />` is just the button for a chat's
//     toolbar (REQUEST to U: a chat-header / `/`-menu slot); it shows the recording bar and the review itself when needed.
//   * `SkillRunForm` + `useGallery` - for the composer's "/" menu: list `useGallery().gallery.cards` and open the form.
import type { ComponentType } from 'react'
import type { PanelFeature } from '../../app/registry'
import { SaveAsSkill } from './SaveAsSkill'
import { SkillsEmptyState, SkillsGallery } from './SkillsGallery'

import { tr } from '../../ui/tr'
/** `emptyState` is not in PanelFeature yet (REQUEST to U); the shell reads it once the slot exists. */
type WithEmptyState = PanelFeature & { emptyState?: ComponentType<{ chatId: string }> }

export const feature: WithEmptyState = {
  settings: {
    id: 'skills',
    title: tr("aciraSettings.skills"),
    description: tr("pn.skills.readyMadeTasksAndThe"),
    Component: SkillsGallery,
  },
  resultActions: [SaveAsSkill],
  emptyState: SkillsEmptyState,
}

export { SaveAsSkill } from './SaveAsSkill'
export { SkillRunForm } from './SkillRunForm'
export { SkillsEmptyState, SkillsGallery, useGallery } from './SkillsGallery'
export { SkillsSection } from './SkillsSection'
export { TeachPanel } from './TeachPanel'
export { TeachReview } from './TeachReview'
export * from './gallery-model'
export * from './model'
export * from './teach-model'
