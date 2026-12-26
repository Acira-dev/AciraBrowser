// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Ask Acira shortcut (NG-3): the on/off switch of the global "ask from anywhere" key. See src/app/registry.ts for the slots.
import type { PanelFeature } from '../../app/registry'
import { QuickAskSection } from './QuickAskSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'quick-ask',
    title: tr("pn.shortcuts.askAciraShortcut"),
    get description() { return tr("pn.shortcuts.theKeyThatOpensA") }, // worded when shown, not when this file loads: the AI the chat uses is the actor (i18n setAiName)
    Component: QuickAskSection,
  },
}

export { QuickAskSection, acceleratorLabel } from './QuickAskSection'
