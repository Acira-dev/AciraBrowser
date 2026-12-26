// SPDX-License-Identifier: AGPL-3.0-only
// LIMUI1: Acira credits are the INNER arc of the limits ring at the model chip. The ring lives in the shared browser code (features/usage), which cannot see this panel's account snapshot, so the snapshot
// is handed over the way the usage transport is (features/model/usageFeed.ts): imported for its effect by the chip. Nothing here asks the network: it follows the account gate's own copy, which the chat
// already keeps fresh. Signed out, no account service or no credits in the plan: nothing is handed over, and the ring has no credits arc.
import { setCredits } from '@browser/features/usage/usage'
import { accountGateStore } from './gate'
import type { AccountSnapshot } from './model'
import { creditsView } from './model'

/** What the ring needs of the snapshot (used is what the server settled, as the meter shows it, LIM1 E; what running tasks hold is `held`, and is already kept back from `left`), or nothing. */
export function creditsOf(s: AccountSnapshot | null): Parameters<typeof setCredits>[0] {
  if (!s || !s.account.signedIn || s.account.offline) return undefined
  const v = creditsView(s)
  if (!v) return undefined
  const end = s.guardCredits?.periodEnd ?? 0
  return { used: v.used, limit: v.limit, held: v.held, left: v.left, ...(end > 0 ? { resetsAt: end } : {}) }
}

const sync = () => setCredits(creditsOf(accountGateStore.get().snapshot))
accountGateStore.subscribe(sync)
sync()
