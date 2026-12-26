// SPDX-License-Identifier: AGPL-3.0-only
// Stream F panel feature: Settings > About (version, licence, third-party notices, source code, legal and support pages). Registry slot: settings.
import type { PanelFeature } from '../../app/registry'
import { AboutSection } from './AboutSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'about',
    title: tr("section.about"),
    description: tr("pn.about.versionLicenceSourceCodeAnd"),
    Component: AboutSection,
  },
}

export { AboutSection } from './AboutSection'
export * from './about'
