// SPDX-License-Identifier: AGPL-3.0-only
// Action digest: what an approval (or a quarantine clearance) is bound to. 12-security.md 2.4:
// sha256 of the re-resolvable identity of the action. It deliberately does NOT include the model's reason text or
// anything else the model can vary without changing what happens on the page.

import type { ActionFacts, TargetFacts } from '../contracts'
import { canonicalJson, originOf, sha256Hex } from './util'

function targetIdentity(t: TargetFacts | undefined, text: string | undefined): Record<string, unknown> | null {
  if (!t) return null
  return {
    backendNodeId: t.backendNodeId,
    documentId: t.documentId ?? null,
    frameOrigin: originOf(t.frameUrl) ?? null,
    role: t.role,
    name: t.name,
    // where a click or submit goes: a swapped link / form keeps its label but not its destination
    href: t.href ?? null,
    formAction: t.formAction ?? null,
    textSha: sha256Hex(text ?? ''),
  }
}

/** Canonical identity of an action. Stable for the same target/value, changes when the page changes underneath. */
function vaultOf(facts: ActionFacts): Record<string, unknown> | null {
  const v = (facts as { vault?: { itemId?: string; revision?: number; kind?: string; part?: string; frameOrigin?: string; order?: { merchant?: string; totalMinor?: number; currency?: string } } }).vault
  // VAULT3 (card guard): a saved-card approval is also bound to the shop, the total and the currency the person was asked about: a page whose total changed after the answer is a different action (a new question)
  // R101 CARD14: and to WHAT is filled (the item's kind and the part: identifier / one-time code / generated password / save / card security code / mail code / mail link): an approval for one part of an item is not one for another
  return v ? { itemId: v.itemId ?? null, revision: v.revision ?? null, kind: v.kind ?? null, part: v.part ?? null, frameOrigin: v.frameOrigin ?? null, ...(v.order ? { order: { merchant: v.order.merchant ?? null, totalMinor: v.order.totalMinor ?? null, currency: v.order.currency ?? null } } : {}) } : null
}

export function actionIdentity(facts: ActionFacts): Record<string, unknown> {
  return {
    tool: facts.tool,
    kind: facts.kind,
    tabId: facts.tabId ?? null,
    // R101 CARD14: the profile the action acts in (account separation: an approval for A's tab is never one for B's)
    profileId: facts.profileId ?? null,
    origin: facts.origin ?? null,
    target: targetIdentity(facts.target, facts.text),
    fields: facts.fields?.map((f) => targetIdentity(f.target, f.text)) ?? null,
    textSha: facts.target ? null : sha256Hex(facts.text ?? ''),
    destinationUrl: facts.destinationUrl ?? null,
    // R101 CARD14: who the layer that reads the page says a message reaches (the recipient chips of a compose box): another recipient is another action, even when nothing else on the card changed
    recipients: facts.recipients ? [...new Set(facts.recipients.map((r) => r.toLowerCase().trim()))].sort() : null,
    keys: facts.keys ?? null,
    files: facts.files ? [...facts.files].sort() : null,
    // G2 (SC-02): an approval for a connector call is bound to its exact arguments and to the tool's schema as listed at the time
    // (a swapped argument or a rug-pulled tool is a different action). Absent args/hash leave the identity as it was.
    connector: facts.connector
      ? {
          server: facts.connector.server,
          tool: facts.connector.tool,
          ...(facts.connector.args !== undefined ? { argsSha: sha256Hex(facts.connector.args) } : {}),
          ...(facts.connector.schemaHash ? { schemaHash: facts.connector.schemaHash } : {}),
        }
      : null,
    // V's fill tools: an approval is bound to the saved item (and its revision), never to "a login on this site".
    vault: vaultOf(facts),
    // D2: an approval to save a generated file is bound to its name, place and exact content (a changed document is a different action).
    ...(facts.fileWrite ? { fileWrite: { format: facts.fileWrite.format, fileName: facts.fileWrite.fileName, folder: facts.fileWrite.folder, textSha: sha256Hex(facts.fileWrite.text ?? '') } } : {}),
  }
}

export function actionDigest(facts: ActionFacts): string {
  return sha256Hex(canonicalJson(actionIdentity(facts)))
}
