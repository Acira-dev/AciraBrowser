// SPDX-License-Identifier: AGPL-3.0-only
// Panel feature: Settings > Acira > Audit log (R101 UI-9). Registered through the feature glob (app/registry.ts); the browser's Settings nav entry is `aciraSettingsPages` in
// src/features/settings/AciraAgentSettings.tsx.
import type { PanelFeature } from '../../app/registry'
import { tr } from '../../ui/tr'
import { AuditSection } from './AuditSection'

export const feature: PanelFeature = {
  settings: {
    id: 'auditlog',
    // read when the page is drawn, in the browser's language (the shell normally sends its own words for the page; these are the catalog's, for a shell that does not)
    get title() { return tr('aciraSettings.auditlog') },
    get description() { return tr('aciraSettings.lede.auditlog') },
    ownHead: true,
    Component: AuditSection,
  },
}

export { AuditSection } from './AuditSection'
export { openAuditSession, openBacktest } from './handoff'
