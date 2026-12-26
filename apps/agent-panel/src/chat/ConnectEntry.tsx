// SPDX-License-Identifier: AGPL-3.0-only
// R101 D1/D2 (spec 2.3 / 2.5): the empty panel with no AI is ONE centred block (the Acira mark, "Connect your AI to start", one Connect button) and no composer.
// Pressing Connect opens the ways inside the panel, a way opens its whole view with a back arrow. That is the shared Connect-your-AI component of
// features/connect-ai (UI-2), mounted through its host adapter `ConnectPanel` (features/model/connectHost). The panel keeps it mounted until it says it is done
// (`useConnectHold`: its connected state, with the Done button, stays visible), and only then shows the composer.
import { ConnectPanel, useConnectHold } from '../features/model/connectHost'

export { useConnectHold }

export function ConnectEntry({ onDone }: { onDone?: () => void }) {
  return <ConnectPanel start="entry" layout="fill" {...(onDone ? { onDone } : {})} />
}
