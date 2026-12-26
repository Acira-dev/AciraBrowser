// SPDX-License-Identifier: AGPL-3.0-only
// Panel feature: Settings > Privacy > "Limits and sensitive data" (the kill switch, the circuit-breaker limits, masking before a cloud model sees a value, and what an organisation set).
import type { PanelFeature } from '../../app/registry'
import { tr } from '../../ui/tr'
import { EnterpriseSettings } from './EnterpriseSettings'

export const feature: PanelFeature = {
  settings: {
    id: 'enterprise',
    title: tr('ent.title'),
    description: tr('ent.lede'),
    Component: EnterpriseSettings,
  },
}

export { EnterpriseSettings } from './EnterpriseSettings'
