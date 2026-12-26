// SPDX-License-Identifier: AGPL-3.0-only
// The page title and lede the browser sent for the Settings page being shown (already translated). A page that draws its own head (Activity: the History page's head with a
// button on the right) reads them here, so the words stay the browser's. SettingsSheet provides them; with no provider (a test) they are empty.
import { createContext, useContext } from 'react'

/** `anchor`: the row or section a Settings search result named (R101 W-REC: the Audit log opens its Recordings view for the Recordings result). */
export interface SettingsPageWords { title: string; lede: string; anchor?: string }
export const SettingsPageWordsContext = createContext<SettingsPageWords>({ title: '', lede: '' })
export const useSettingsPageWords = (): SettingsPageWords => useContext(SettingsPageWordsContext)
