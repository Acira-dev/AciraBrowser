// SPDX-License-Identifier: AGPL-3.0-only
// S3 panel feature: Settings > "What leaves this computer". The per-run line is rendered by RunBlock's result footer (LeavesReceipt).
import type { PanelFeature } from '../../app/registry'
import { LeavesSettings } from './LeavesSettings'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'leaves',
    title: tr("pn.registry.whatLeavesThisComputer"),
    description: tr("pn.leaves.whatYourRunsSentTo"),
    Component: LeavesSettings,
  },
}

export { LeavesReceipt } from './LeavesReceipt'
export { LeavesSettings } from './LeavesSettings'
export * from './model'
