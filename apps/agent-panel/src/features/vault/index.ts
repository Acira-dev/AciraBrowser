// SPDX-License-Identifier: AGPL-3.0-only
// Stream V panel feature: Settings > Passwords & cards. See src/app/registry.ts for the slots.
import type { PanelFeature } from '../../app/registry'
import { VaultSection } from './VaultSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'vault',
    title: tr("aciraSettings.vault"),
    description: tr("pn.vault.whatAciraMayFillFor"),
    Component: VaultSection,
  },
}

export { VaultSection } from './VaultSection'
export * from './model'
