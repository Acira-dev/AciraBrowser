// SPDX-License-Identifier: AGPL-3.0-only
// Stream Q panel feature: Settings > Safety (last injection-test result). Registry slot: settings.
import type { PanelFeature } from '../../app/registry'
import { SafetySettings } from './SafetySettings'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'safety',
    title: tr("pn.safety.securityChecks"),
    description: tr("pn.safety.howAciraHoldsUpAgainst"),
    Component: SafetySettings,
  },
}

export { SafetySettings } from './SafetySettings'
export * from './model'
