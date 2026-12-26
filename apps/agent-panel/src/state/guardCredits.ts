// SPDX-License-Identifier: AGPL-3.0-only
// CREDITUI2: the wire shape of what the device puts in a run receipt, COPIED from packages/agent-core/src/guard/credits.ts (branch guard/credit1-worker, `GuardCredits`) so the panel's reader and its tests are typed
// against it: when the core changes the shape, this copy is changed with it and every use fails to compile until it is read again. Remove the copy once the panel imports the core's own type.
export interface GuardCredits { task: number; left: number; out?: true; /** counts of the task's steps by kind (display only) */ kinds?: { look: number; change: number; commit: number } }
/** `receipt.guardReceipt` as the device sends it. */
export interface GuardReceiptWire { decisions: number; credits?: GuardCredits }
