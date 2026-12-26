// SPDX-License-Identifier: AGPL-3.0-only
// USAGE: the side panel reads the plan / quota usage through its own IPC (`usage.get`); the shared browser code (features/usage) asks through this transport. Imported for its effect by the
// chip and by Settings > Models.
import { setFullViewOpener, setUsageTransport } from '@browser/features/usage/usage'
import { ipc } from '../../ipc/client'
import { openSettings } from '../../state/app'
import '../account/creditsFeed' // LIMUI1: Acira credits, the inner arc of the limits ring

setUsageTransport(request => ipc().invoke('usage.get', request))
// LIMUI1: the limits card's one link opens the full view (Settings > Plan and usage)
setFullViewOpener(() => openSettings('plan'))
