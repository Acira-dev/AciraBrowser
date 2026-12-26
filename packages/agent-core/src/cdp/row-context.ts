// SPDX-License-Identifier: AGPL-3.0-or-later
// EXEC5a item 7: the row a control belongs to. A "Delete" / "Approve" / "Pay" button in a table or list row means that row's item; in a virtualized list or a re-rendering table the same
// element can show ANOTHER item by the time the step runs. The row's text is read when the step is judged and again when it runs; a different row is refused (nothing is sent), and the
// receipt names the row.
//
// Ported for Acira from nanobrowser (https://github.com/nanobrowser/nanobrowser, Apache-2.0) src/browser-control/probe/source.ts lines 776-807 (`contextOf`: the digest of the text of the
// enclosing block, `hasText`) and src/browser-control/core/perception/window.ts / outline.ts (the row's text printed with the ref), as the DEEPREAD-A item 8 describes. REBUILT (reason):
// nanobrowser compares digests inside its own outline model; here the row text is read from the page on both sides and compared in memory. The row text is page text: it is compared
// as a digest-like normalised string and shown only clipped and scrubbed; it is never shown for a run that holds vault-filled values, and a text that looks like a card number is hidden.

import type { ProtocolApi } from './protocol'

/** `this` is the target element. Returns the row text, or null when the target is not inside a repeated row (a table row, a list item, a grid row, a card in a list). */
const ROW_FN = String.raw`function(){
  var el = this, ROW = 'tr, [role=row], li, [role=listitem], [role=option], [role=treeitem], [role=gridcell], article';
  var n = el.closest ? el.closest(ROW) : null;
  for (var up = 0; n && up < 3; up++) {
    // a row has siblings of its own kind: a lone list item is a layout wrapper, not a row
    var p = n.parentElement, same = 0;
    if (p) for (var i = 0; i < p.children.length; i++) { var c = p.children[i]; if (c.tagName === n.tagName && ((c.getAttribute('role') || '') === (n.getAttribute('role') || ''))) same++; }
    if (same >= 2) break;
    n = n.parentElement && n.parentElement.closest ? n.parentElement.closest(ROW) : null;
  }
  if (!n) return null;
  var clone = n.innerText == null ? '' : String(n.innerText);
  clone = clone.replace(/\s+/g, ' ').trim();
  if (!clone) return null;
  return { text: clone.slice(0, 300), tag: n.tagName.toLowerCase() };
}`

/** Volatile words that change by themselves ("3 min ago", "just now") are not part of a row's identity. */
const VOLATILE = /\b\d+\s*(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)\s+ago\b|\bjust now\b|\bupdated\s+\d+\s*\w+\b/gi

export function rowKey(text: string): string {
  return text.replace(VOLATILE, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export interface RowContext {
  text: string
  tag: string
}

/** Never throws: undefined when the target is in no row, or the page cannot answer. */
export async function readRowContext(session: ProtocolApi, backendNodeId: number): Promise<RowContext | undefined> {
  try {
    const node = (await session.DOM.resolveNode({ backendNodeId, objectGroup: 'acira-row' })) as { object?: { objectId?: string } }
    const objectId = node?.object?.objectId
    if (!objectId) return undefined
    const r = (await Promise.race([
      session.Runtime.callFunctionOn({ functionDeclaration: ROW_FN, objectId, returnByValue: true }),
      new Promise((resolve) => setTimeout(() => resolve(undefined), 1_200)),
    ])) as { result?: { value?: RowContext | null } } | undefined
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-row' }).catch(() => undefined)
    const v = r?.result?.value
    return v && typeof v.text === 'string' ? v : undefined
  } catch {
    return undefined
  }
}

/** An approval can wait for minutes: the row seen when the step was FIRST judged is the one that counts, for as long as an approval may stay open. */
const REMEMBER_MS = 15 * 60_000
const remembered = new Map<string, { key: string; at: number }>()

const keyFor = (tabId: string | undefined, ref: string, backendNodeId: number): string => `${tabId ?? ''}|${ref}|${backendNodeId}`

/** Remembers the row text of a target at the time the step is judged (facts). Bounded and short-lived. */
export function rememberRow(tabId: string | undefined, ref: string, backendNodeId: number, row: RowContext | undefined): void {
  const k = keyFor(tabId, ref, backendNodeId)
  if (!row) {
    remembered.delete(k)
    return
  }
  const old = remembered.get(k)
  if (old && Date.now() - old.at <= REMEMBER_MS) return // the first judgement wins (the re-check after an approval must not refresh it)
  remembered.set(k, { key: rowKey(row.text), at: Date.now() })
  if (remembered.size > 200) for (const [key, v] of remembered) if (Date.now() - v.at > REMEMBER_MS || remembered.size > 200) remembered.delete(key)
}

/** The row text remembered for this target when it was judged, if it is still fresh. Consumed: a second run of the same step is judged again. */
export function takeRememberedRow(tabId: string | undefined, ref: string, backendNodeId: number): string | undefined {
  const k = keyFor(tabId, ref, backendNodeId)
  const v = remembered.get(k)
  remembered.delete(k)
  return v && Date.now() - v.at <= REMEMBER_MS ? v.key : undefined
}

const CARD_LOOKING = /\d(?:[ -]?\d){12,18}/

/** The receipt words for the row: clipped, scrubbed; hidden for a card-looking number or when the caller says not to echo values. */
export function rowReceipt(row: RowContext, opts: { hide: boolean; scrub?: (t: string) => string }): string {
  if (opts.hide) return ''
  const t = row.text.length > 100 ? `${row.text.slice(0, 99)}…` : row.text
  const s = opts.scrub ? opts.scrub(t) : t
  if (CARD_LOOKING.test(s) || s !== t) return `Row: (text hidden).`
  return `Row: "${s}".`
}
