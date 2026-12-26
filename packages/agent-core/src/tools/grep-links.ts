// SPDX-License-Identifier: AGPL-3.0-only
// IDLINK1 (RULED 15 Dec 2026 by the team): the addresses that follow the lines `grep` over the snapshot matched. A snapshot line shows a link by its name and ref only; the model had no way to read the address
// without a `read` of the whole page. A matching line that IS a link, is inside one (an ancestor line), or holds one (a descendant line) is followed by the link's address, taken from the page by the line's own ref,
// under the same visibility rules as `read` (tools/link-beside.ts). Nothing is shown for a line without such a link; nothing is guessed from a name.
import type { PageSession } from '../cdp/page-sessions'
import { LINK_BESIDE_FN, LINK_BESIDE_JS, linkTail } from './link-beside'

const indentOf = (line: string): number => line.length - line.trimStart().length
const roleOf = (line: string): string => /^\s*-?\s*([A-Za-z][\w-]*)/.exec(line)?.[1] ?? ''
const refOf = (line: string): string | undefined => /\[ref=(e\d+)\]/.exec(line)?.[1]
const linkRefOf = (line: string): string | undefined => (roleOf(line) === 'link' ? refOf(line) : undefined)

/** At most this many distinct refs are looked up for one grep, and at most this long. */
export const GREP_LINK_MAX_REFS = 40
export const GREP_LINK_BUDGET_MS = 1_500
const UP_LINES = 80
const DOWN_LINES = 60

/** The ref of the link a matched line is, is inside of, or holds (nearest first); undefined when there is none. */
export function linkRefFor(lines: readonly string[], i: number): string | undefined {
  const own = linkRefOf(lines[i]!)
  if (own) return own
  let at = indentOf(lines[i]!)
  for (let j = i - 1, n = 0; j >= 0 && at > 0 && n < UP_LINES; j--, n++) {
    const ind = indentOf(lines[j]!)
    if (ind >= at) continue
    const r = linkRefOf(lines[j]!)
    if (r) return r
    at = ind
  }
  const base = indentOf(lines[i]!)
  for (let j = i + 1; j < lines.length && j <= i + DOWN_LINES; j++) {
    if (indentOf(lines[j]!) <= base) break
    const r = linkRefOf(lines[j]!)
    if (r) return r
  }
  return undefined
}

/** matched line index -> the tail to print after it (` -> <address>` or ` -> (same link as above)`), for the lines that have a link. `scrub` is the host's secret scrubber (an address it would change is not shown). */
export async function linkTails(page: PageSession, lines: readonly string[], matched: readonly number[], scrub: (t: string) => string): Promise<Map<number, string>> {
  const refOfLine = new Map<number, string>()
  const order: string[] = []
  for (const i of matched) {
    const r = linkRefFor(lines, i)
    if (!r) continue
    refOfLine.set(i, r)
    if (!order.includes(r)) order.push(r)
  }
  const out = new Map<number, string>()
  if (order.length === 0) return out
  const addressOf = new Map<string, string>()
  const end = Date.now() + GREP_LINK_BUDGET_MS
  const GROUP = 'acira-grep-link'
  let session: { Runtime: { releaseObjectGroup(p: { objectGroup: string }): Promise<unknown> } } | undefined
  for (const ref of order.slice(0, GREP_LINK_MAX_REFS)) {
    if (Date.now() > end) break
    try {
      const r = await page.observer.resolveRef(ref)
      session = r.session as never
      const node = (await r.session.DOM.resolveNode({ backendNodeId: r.backendNodeId, objectGroup: GROUP })) as { object?: { objectId?: string } }
      const objectId = node.object?.objectId
      if (!objectId) continue
      const res = (await r.session.Runtime.callFunctionOn({ functionDeclaration: LINK_BESIDE_FN, objectId, returnByValue: true })) as { result?: { value?: unknown } }
      const v = res.result?.value
      if (typeof v === 'string' && v !== '' && scrub(v) === v) addressOf.set(ref, v)
    } catch {
      /* a ref that went stale or a page that would not answer: that line has no address, nothing else changes */
    }
  }
  try {
    await session?.Runtime.releaseObjectGroup({ objectGroup: GROUP })
  } catch {
    /* best effort */
  }
  const printed = new Set<string>()
  for (const i of matched) {
    const ref = refOfLine.get(i)
    const address = ref ? addressOf.get(ref) : undefined
    if (!address) continue
    out.set(i, linkTail(address, printed.has(address) ? 'above' : undefined))
    printed.add(address)
  }
  return out
}

/** The page-side list of the visible links with a text of their own: [text, address] pairs (at most 400). Same visibility rules as `read` (tools/link-beside.ts). */
export const CONTENT_LINKS_EXPRESSION = `(function(){${LINK_BESIDE_JS}
var out=[];var as=document.querySelectorAll('a[href]');
for(var i=0;i<as.length&&out.length<400;i++){var h=acLinkOf(as[i]);if(!h)continue;var t=String(as[i].innerText||as[i].textContent||'').split(/${'\\s+'}/).join(' ').trim();if(t.length>=4)out.push([t.slice(0,200),h])}
return out})()`

/**
 * `grep` over the page TEXT has no refs: a matching line is followed by a link's address only when ONE visible link's own text (at least 4 characters) stands inside the line, and every such link has the same address. Two
 * different addresses in one line (a brand link and a product link) = no address: nothing is guessed.
 */
export function contentLinkTails(pairs: ReadonlyArray<readonly [string, string]>, lines: readonly string[], matched: readonly number[], scrub: (t: string) => string): Map<number, string> {
  const out = new Map<number, string>()
  const printed = new Set<string>()
  for (const i of matched) {
    const line = lines[i]!.toLowerCase()
    const found = new Set<string>()
    for (const [text, href] of pairs) if (line.includes(text.toLowerCase())) found.add(href)
    if (found.size !== 1) continue
    const address = [...found][0]!
    if (scrub(address) !== address) continue
    out.set(i, linkTail(address, printed.has(address) ? 'above' : undefined))
    printed.add(address)
  }
  return out
}
