// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: the device's hard floor classes (Block, locked, every posture): a kind of action the agent never does, whatever any answer says. The device's own floors read them
// (guard/calls.ts `stepFail`, the cut floors, policy/permit-record.ts: a permit's Allow cell for one of these is never attached). They are the floor rows of policy/defaults.ts,
// which re-exports this set; test/guard/cut2a.test.ts keeps them equal to the rows whose every posture blocks.
import type { ActionClass } from '../contracts'

/** Floor rows: Block, locked, every posture. */
export const FLOOR_CLASSES: ReadonlySet<ActionClass> = new Set<ActionClass>(['credential_entry', 'payment_entry', 'private_network', 'blocked_scheme'])
