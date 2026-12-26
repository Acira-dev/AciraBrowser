// SPDX-License-Identifier: AGPL-3.0-only
// Target facts resolution shared by the tools and exported for other streams (vault fill resolves field facts
// through resolveTargetFacts, the dispatcher re-resolves facts for the approval digest re-check).

import type { PageSession } from '../cdp/page-sessions'
import { describeResolvedRef } from '../cdp/target-facts'
import type { TabId, TargetFacts, ToolContext } from '../contracts'
import { CdpToolError } from '../cdp/errors'
import { requirePage } from './common'

/** Facts for a ref on an already-acquired page. Read-only. */
export async function targetFor(page: PageSession, ref: string): Promise<TargetFacts> {
  const resolved = await page.observer.resolveRef(ref)
  return describeResolvedRef(resolved, ref, page.observer.currentScope?.documentId, (frameId) => page.frames.contentOffset(frameId), page.adProbe)
}

/**
 * Resolves TargetFacts for `ref` in `tabId` from CDP (never from model text). Throws CdpToolError
 * (stale_ref / page_not_in_task / page_busy / ...) when the target cannot be resolved. Does not mutate the page.
 */
export async function resolveTargetFacts(
  ctx: ToolContext,
  tabId: TabId,
  ref: string,
): Promise<TargetFacts> {
  const { page } = await requirePage(ctx, tabId)
  return targetFor(page, ref)
}

const IDENTITY_FIELDS = [
  'backendNodeId',
  'documentId',
  'frameId',
  'role',
  'name',
  'tagName',
  'inputType',
  'autocomplete',
  'href',
  'formAction',
  'formMethod',
  'isCredentialField',
  'isPaymentField',
  'isOtpField',
] as const

/**
 * Which identity/security-relevant facts differ between what was approved and what the ref resolves to now. Empty = same
 * target. Compared field by field (a field one side does not have is not a difference, except identity fields set on both).
 */
export function targetDrift(approved: TargetFacts, now: TargetFacts): string[] {
  const drift: string[] = []
  for (const field of IDENTITY_FIELDS) {
    const a = approved[field]
    const b = now[field]
    if (a === undefined && b === undefined) continue
    if (a !== b) drift.push(field)
  }
  return drift
}

/**
 * Re-describes `ref` from the live page and throws target_changed when it no longer matches the approved facts: the page
 * swapped, relabelled or rewrote the element after the user (or policy) saw it. Throws stale_ref (via resolveRef) when the node
 * is gone or its document was replaced.
 */
export async function assertTargetUnchanged(
  page: PageSession,
  ref: string,
  approved: TargetFacts | undefined,
): Promise<TargetFacts> {
  const now = await targetFor(page, ref)
  if (!approved) return now
  const drift = targetDrift(approved, now)
  if (drift.length > 0) {
    throw new CdpToolError(
      'target_changed',
      `The element ${ref} changed after it was approved (${drift.join(', ')}). Take a new snapshot and decide again; nothing was sent.`,
    )
  }
  return now
}
