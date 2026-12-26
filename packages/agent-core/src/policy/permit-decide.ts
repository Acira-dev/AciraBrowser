// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT: what a cut bundle carries INSTEAD of policy/permit-decide.ts (packages/agent-core/scripts/guard-cut.mjs). The permit's own step check (set membership) is the real one; the permit
// DECISION is not on the device: a call fails with the "no server" marker (guard/task-permit.ts never calls it in a cut bundle: its floor there is the limit numbers, PERMIT_FLOOR 'limits').
import type { Permit } from '../guard/decision-client'
import { RemoteFailed } from '../guard/remote-decision-client'

export { permitCovers } from './permit-covers'

export function decideGrid(..._a: unknown[]): NonNullable<Permit['grid']> { throw new RemoteFailed('no_task') }
export function decideTaskPermit(..._a: unknown[]): never { throw new RemoteFailed('no_task') }
