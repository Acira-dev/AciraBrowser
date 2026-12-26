// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: the provider preset table (providers.presets), loaded once (it is static). The Connect component's provider list and the Model page's "Edit settings" form both read it.
import { ipc } from '../../ipc/client'
import type { PresetsResult } from '../../ipc/types'

let presetCache: Promise<PresetsResult> | undefined

/** The preset table, loaded once; a failure is not cached. */
export function loadPresets(): Promise<PresetsResult> {
  if (!presetCache) {
    presetCache = ipc().invoke<PresetsResult>('providers.presets').then(r => r ?? { presets: [], catalogFetchedAt: 0, catalogStale: false }).catch(error => { presetCache = undefined; throw error })
  }
  return presetCache
}

/** Test hook. */
export function resetPresetCache(): void { presetCache = undefined }
