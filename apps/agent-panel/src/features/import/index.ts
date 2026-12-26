// SPDX-License-Identifier: AGPL-3.0-only
// Stream V panel feature: Settings > Import and the first-run card "Bring your browser data".
import type { PanelFeature } from '../../app/registry'
import { FirstRunImport, ImportSection } from './ImportSection'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'import',
    title: tr("setup.import"),
    description: tr("pn.import.bringBookmarksHistoryAndPasswords"),
    Component: ImportSection,
  },
  firstRun: FirstRunImport,
}

export { FirstRunImport, ImportSection, BrowserDataImport, ExportHelper, PasswordsCsvImport } from './ImportSection'
export * from './model'
