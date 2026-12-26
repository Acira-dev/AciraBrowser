// SPDX-License-Identifier: AGPL-3.0-only
// Stream V panel feature: Settings > Phone (pair, devices, revoke). The phone page itself lives in apps/agent-panel/phone/.
import type { PanelFeature } from '../../app/registry'
import { PhoneSection } from './PhoneSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'phone',
    title: tr("aciraSettings.phone"),
    description: tr("pn.phone.approveOrStopTasksFrom"),
    Component: PhoneSection,
  },
}

export { PhoneSection } from './PhoneSection'
export { QrCode } from './QrCode'
export * from './model'
