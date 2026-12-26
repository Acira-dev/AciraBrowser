// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B (c): a device COLLECTOR moved out of quarantine/triggers.ts (which re-exports it unchanged): does the external agent's lease cover every site the step touches (it reads the step's
// addresses, which never leave the device; the trigger record carries the boolean: quarantine/case-record.ts triggerRecordOf).
import type { DFacts, QuarantineContext } from '../contracts'
import { originInLease } from '../runtime/util'
import { originOf } from './d-facts'

/**
 * SC-17: an external agent has no user message, so "is the recipient / amount / address in the person's words" says nothing about it. The lease the
 * person approved is the authority instead: the action is compared with ITS scope (every site it touches, a form's destination included, and, for a
 * state-changing action, whether the lease allows actions at all; opening and navigating are allowed under a read-only lease, as in the policy).
 * Always true for a run that has a user message (the lease is not the yardstick there).
 */
const PLAIN_NAVIGATION: ReadonlySet<string> = new Set(['navigate', 'tab_open', 'tab_close', 'tab_switch', 'tabs'])

export function leaseCovers(d: DFacts, ctx: QuarantineContext): boolean {
  const lease = ctx.lease
  if (!lease) return true
  if (ctx.facts.effect === 'write' && !lease.allowActions && !PLAIN_NAVIGATION.has(ctx.facts.kind)) return false
  const touched = [ctx.facts.origin ?? originOf(ctx.facts.url), originOf(ctx.facts.destinationUrl), d.form_action_origin].filter((o): o is string => !!o)
  // G2: a document the agent saves in the Acira folder touches no site. With "allow actions" on the lease that is exactly what the person allowed ("can save
  // files to your Acira folder"); a read-only lease was refused above, and a file with a screenshot of a tab outside the lease has an origin and fails below.
  if (touched.length === 0) return ctx.facts.kind === 'file_write' && ctx.facts.fileWrite?.folder === 'output'
  return touched.every((o) => originInLease(lease.origins, o))
}
