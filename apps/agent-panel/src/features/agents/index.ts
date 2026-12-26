// SPDX-License-Identifier: AGPL-3.0-only
// Stream G panel feature: Settings > Connect an agent, the lease consent card (`lease.requested`) and the external
// session line (`external.session`). See src/app/registry.ts for the slots.
import type { PanelFeature } from '../../app/registry'
import { AgentsSection } from './AgentsSection'
import { ExternalSessionLine, LeaseEvent } from './LeaseEvent'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'agents',
    within: 'model',
    title: tr("pn.registry.letOtherAppsControlAcira"),
    description: tr("pn.agents.letClaudeCodeCodexCursor"),
    Component: AgentsSection,
  },
  eventRenderers: { 'lease.requested': LeaseEvent, 'external.session': ExternalSessionLine },
}

export { AgentsSection } from './AgentsSection'
export { LeaseCard } from './LeaseCard'
export * from './model'
