// SPDX-License-Identifier: AGPL-3.0-only
// The replay of one stored run, with the one decision how it ended (end-why.ts) handed in: the replay module itself stays inert and imports nothing of the runtime (test/replay/plan.test.ts asserts it).
// RULED 25 Dec 2026 (review round, finding 4).

import type { Store } from '../contracts'
import { buildReplay as build, type ReplayPlan } from '../replay'
import { endReader } from './end-why'

export function buildReplay(store: Store, runId: string): ReplayPlan {
  return build(store, runId, endReader())
}
