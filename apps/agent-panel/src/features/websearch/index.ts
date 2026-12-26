// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Web search (A2): provider picker, write-only API key, Test.
import type { PanelFeature } from '../../app/registry'
import { SearchSettings } from './SearchSettings'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'websearch',
    title: tr("pn.registry.webSearch"),
    description: tr("pn.websearch.whereTheAgentLooksThings"),
    Component: SearchSettings,
  },
}

export { SearchSettings, SEARCH_PROVIDERS } from './SearchSettings'
