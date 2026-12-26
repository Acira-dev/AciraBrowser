// SPDX-License-Identifier: AGPL-3.0-only
// Stream G panel feature: Settings > Connectors (MCP servers Acira's agent can use).
import type { PanelFeature } from '../../app/registry'
import { ConnectorsSection } from './ConnectorsSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'connectors',
    title: tr("aciraSettings.connectors"),
    description: tr("pn.connectors.extraToolsFromMcpServers"),
    Component: ConnectorsSection,
  },
}

export { ConnectorsSection } from './ConnectorsSection'
export * from './model'
