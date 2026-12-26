// SPDX-License-Identifier: AGPL-3.0-only
// Panel feature: Settings > Acira > Activity (R101 UI-5). Registered through the feature glob (app/registry.ts); the browser's Settings nav entry is `aciraSettingsPages` in
// src/features/settings/AciraAgentSettings.tsx.
import type { PanelFeature } from '../../app/registry'
import { ActivitySection } from './ActivitySection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'activity',
    title: tr("aciraSettings.activity"),
    description: tr("aciraSettings.lede.activity"),
    ownHead: true,
    Component: ActivitySection,
  },
}

export { ActivitySection } from './ActivitySection'
export { rememberReplayStep, takeReplayStep } from './watchFrom'
export * from './model'
