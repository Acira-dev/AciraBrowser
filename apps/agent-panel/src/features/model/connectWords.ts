// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-13: the Connect component's words in the person's language, for every part of the panel that draws one of its pieces (the Connect view itself, the "Limited isolation" badge in
// Settings, the confirm sheet the chat opens). The words are `connect.<id>` in the browser's catalogs (ui/tr.ts); the core's own sentences (a coding agent's isolation lines) are catalog
// messages too, and an id the catalogs lack keeps the English the core wrote beside it.
import { setConnectSay, setConnectText, type ConnectText, type CoreSay } from '@browser/features/connect-ai'
import { sayText, tr, type MessageId } from '../../ui/tr'

export const panelConnectText: ConnectText = (id, params) => tr(`connect.${id}` as MessageId, params)
export const panelConnectSay: CoreSay = (said, fallback) => sayText(said, fallback)

/** The pieces of the component that are drawn outside a mounted Connect view (the badge in Settings, the chat's confirm) speak the panel's language too. */
export function useConnectWords(): void {
  setConnectText(panelConnectText)
  setConnectSay(panelConnectSay)
}
