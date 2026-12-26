// SPDX-License-Identifier: AGPL-3.0-only
// Native `target:{role,name,nth?}` addressing for act (the batch steps use it for elements that only exist after an earlier
// step). The match runs against the refs of a FRESH snapshot, so the model never has to grep first; the resolved ref then goes
// through the same facts -> policy -> approval -> digest path as an explicit ref.
//
// Matching: role equal (case-insensitive); name (when given) compared case-insensitively on trimmed, whitespace-collapsed text:
// exact matches win over substring matches. Several candidates without `nth` is ambiguous and refused (nothing is sent) with a
// short candidate list so the model can retry with nth or an exact name.

import { CdpToolError } from '../cdp/errors'
import type { RefEntry } from '../cdp/snapshot/refs'

export interface TargetSpec {
  role: string
  name?: string
  nth?: number
}

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** Page-derived text in an error message: keep it short and free of anything that could pass as markup or instructions. */
function safeName(name: string): string {
  return name.replace(/[^\p{L}\p{N} .,'&@#+/-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40)
}

/** Entries matching `spec` in ref order, exact-name matches only when there are any. */
export function targetCandidates(entries: Iterable<RefEntry>, spec: TargetSpec): RefEntry[] {
  const role = spec.role.trim().toLowerCase()
  const byRole = [...entries].filter((e) => e.role.toLowerCase() === role)
  byRole.sort((a, b) => Number(a.ref.slice(1)) - Number(b.ref.slice(1)))
  if (spec.name === undefined || norm(spec.name) === '') return byRole
  const wanted = norm(spec.name)
  const exact = byRole.filter((e) => norm(e.name) === wanted)
  if (exact.length > 0) return exact
  return byRole.filter((e) => norm(e.name).includes(wanted))
}

/** The one entry `spec` designates, or a CdpToolError (element_not_found / invalid_args) describing why not. */
export function resolveTarget(entries: Iterable<RefEntry>, spec: TargetSpec): RefEntry {
  const candidates = targetCandidates(entries, spec)
  const label = `${spec.role}${spec.name ? ` "${safeName(spec.name)}"` : ''}`
  if (candidates.length === 0) {
    throw new CdpToolError(
      'element_not_found',
      `No ${label} on the page right now. Take a snapshot (or grep over "ax") to see what is there.`,
    )
  }
  if (spec.nth !== undefined) {
    const picked = candidates[spec.nth - 1]
    if (!picked) {
      throw new CdpToolError(
        'element_not_found',
        `Only ${candidates.length} ${label} on the page; nth ${spec.nth} does not exist.`,
      )
    }
    return picked
  }
  if (candidates.length > 1) {
    const listed = candidates
      .slice(0, 8)
      .map((e) => `${e.ref} ${e.role}${e.name ? ` "${safeName(e.name)}"` : ''}`)
      .join('; ')
    throw new CdpToolError(
      'invalid_args',
      `${candidates.length} elements match ${label}: ${listed}${candidates.length > 8 ? '; ...' : ''}. Add nth (1-based), a more exact name, or use a ref. Nothing was sent.`,
    )
  }
  return candidates[0] as RefEntry
}
