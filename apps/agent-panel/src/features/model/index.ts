// SPDX-License-Identifier: AGPL-3.0-only
import type { PanelFeature } from '../../app/registry'
import { ModelSection } from './ModelSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: { id: 'model', title: tr("aciraSettings.model"), description: tr("pn.model.connectAnAiChooseWhich"), Component: ModelSection },
}
