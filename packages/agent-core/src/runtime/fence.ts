// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES B: the FENCE of a run (Run.fence). When the person removes a site from a task that is running, or says "only use X", the rules (task Block
// rows, saved rules) refuse every LATER action. This is the part that stops a call that was already past its decision: it waited in a question, a safety
// check or the write lock while the person changed the rules. The dispatcher asks `fenced` at its last synchronous gate (right before the action is marked
// as sent): a fenced call is refused as `not_sent`. Pure helpers, no state of their own.

import { inScope, originOf, parseUrl } from '../policy/urls'

export interface Fence {
  /** Sites (https origins) the person removed: the site and its subdomains. */
  removed: string[]
  /** Allow-lists ("only use X"): every list must cover the web site an action is on. */
  only: string[][]
}

export interface FenceFacts {
  url?: string
  origin?: string
  destinationUrl?: string
}

const web = (o: string | undefined): o is string => !!o && /^https?:\/\//i.test(o)
const covers = (sites: readonly string[], origin: string): boolean => {
  const u = parseUrl(origin)
  return !!u && sites.some((s) => inScope(u, [s]))
}

/** The web sites an action touches: where it goes (a navigation) and the page it is on. */
export function factsSites(f: FenceFacts): string[] {
  const page = f.origin ?? originOf(f.url)
  const dest = f.destinationUrl ? originOf(f.destinationUrl) : undefined
  return [...new Set([page, dest].filter(web))]
}

/** True when the action touches a site the person removed, or (an allow-list is set) a site that is not on it. */
export function fenced(fence: Fence, f: FenceFacts): boolean {
  if (fence.removed.length === 0 && fence.only.length === 0) return false
  const sites = factsSites(f)
  if (sites.some((o) => covers(fence.removed, o))) return true
  if (fence.only.length === 0) return false
  // an allow-list judges where the action goes (a navigation) or else the page it is on: leaving a page that is off the list for one that is on it stays possible
  const dest = f.destinationUrl ? originOf(f.destinationUrl) : undefined
  const judged = web(dest) ? dest : web(f.origin ?? originOf(f.url)) ? (f.origin ?? originOf(f.url)) : undefined
  return !!judged && fence.only.some((list) => !covers(list, judged))
}

/** Does `origin` (a tab's current address) belong to a removed site or fall off an allow-list? */
export function originFenced(fence: Fence, origin: string | undefined): boolean {
  if (!web(origin)) return false
  if (covers(fence.removed, origin)) return true
  return fence.only.some((list) => !covers(list, origin))
}
