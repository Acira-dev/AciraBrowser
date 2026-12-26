// SPDX-License-Identifier: AGPL-3.0-only
// Stream F panel feature: the replay player (opens as a sheet from a finished run's [Watch replay]) and Settings > Privacy & recording.
import type { PanelFeature } from '../../app/registry'
import { PrivacySection } from './PrivacySection'
import { ReplayView } from './ReplayView'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  ReplayView,
  settings: {
    id: 'privacy',
    title: tr("pn.registry.privacyRecording"),
    description: tr("pn.replay.whatAciraSavesAboutA"),
    Component: PrivacySection,
  },
}

export { ReplayView, REPLAY_NOTE } from './ReplayView'
export { PrivacySection } from './PrivacySection'
export * from './plan'
