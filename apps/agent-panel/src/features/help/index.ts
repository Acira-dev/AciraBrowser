// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Help & feedback (builder P2): support contacts, "Send feedback / Report a problem" to the founder's own Acira Cloud project, and the OFF-by-default
// switch for anonymous crash reports. See src/app/registry.ts for the slots.
import type { PanelFeature } from '../../app/registry'
import { HelpSection } from './HelpSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'help',
    title: tr("pn.registry.helpFeedback"),
    description: tr("pn.help.reportAProblemSendAn"),
    order: 0,
    Component: HelpSection,
  },
}

export { HelpSection } from './HelpSection'
