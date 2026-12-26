// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Files (D2): the folder the agent's Word / PowerPoint / Excel / PDF / CSV files are saved in.
import type { PanelFeature } from '../../app/registry'
import { FilesSettings } from './FilesSettings'

import { tr } from '../../ui/tr'
export const feature: PanelFeature = {
  settings: {
    id: 'files',
    title: tr("settings.groupFiles"),
    get description() { return tr("pn.files.whereTheFilesAciraMakes") }, // worded when shown, not when this file loads: the AI the chat uses is the actor (i18n setAiName)
    Component: FilesSettings,
  },
}

export { FilesSettings, folderProblem } from './FilesSettings'
