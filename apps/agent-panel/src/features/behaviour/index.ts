// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Behaviour (audit 99 SET-1): how Acira behaves, in one page. See keys.ts for the rows and useBehaviour.ts for reading them.
import type { PanelFeature } from '../../app/registry'
import { BehaviourSection } from './BehaviourSection'
import { installBehaviourEffects } from './effects'

import { tr } from '../../ui/tr'
installBehaviourEffects()

export const feature: PanelFeature = {
  settings: {
    id: 'behaviour',
    title: tr("aciraSettings.behaviour"),
    description: tr("aciraSettings.lede.behaviour"),
    Component: BehaviourSection,
  },
}

export { BehaviourSection } from './BehaviourSection'
export * from './keys'
export { getBehaviour, setBehaviour, useBehaviour } from './useBehaviour'
