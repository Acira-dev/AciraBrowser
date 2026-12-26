// SPDX-License-Identifier: AGPL-3.0-only
// Builder I3 panel feature: Settings > Integrations (connector platforms, Google / Microsoft accounts, remote channels, registry browse).
import type { PanelFeature } from '../../app/registry'
import { IntegrationsSection } from './IntegrationsSection'
import { NudgeCard } from './NudgeCard'
import { ShareAction } from './ShareAction'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  // "Send this to Slack / Gmail / Outlook / Telegram" next to the finished task's buttons; the one-click Connect card for an app a task named
  eventRenderers: { 'integration.nudge': NudgeCard },
  resultActions: [ShareAction],
  settings: {
    id: 'integrations',
    title: tr("pn.registry.moreAppsAndChatApps"),
    get description() { return tr("pn.integrations.connectManyAppsAtOnce") }, // worded when shown, not when this file loads: the AI the chat uses is the actor (i18n setAiName)
    Component: IntegrationsSection,
  },
}

export { IntegrationsSection } from './IntegrationsSection'
export * from './model'
