// SPDX-License-Identifier: AGPL-3.0-only
// Capture withhold registry. After the vault fills a login or card, screenshots and replay frames of that
// document must not be kept or sent to the model until the page navigates: the filled values can be on screen
// (a payment iframe, an unmasked username) even though password/card inputs are masked by the capture path.
//
// The registry is keyed by tab. `markCaptureWithheld` is called by the vault fill (desktop/agent/vault-fill.cjs)
// right after a successful fill; `isCaptureWithheld(tabId, current?)` is asked by R's recorder and F's capture
// before every frame. When the caller passes the tab's current documentId or URL, a change of either clears the
// mark (navigation ends the withhold). Without `current`, the mark stays until `clearCaptureWithheld`.

export interface WithheldMark {
  tabId: string
  /** `${frameId}:${loaderId}` of the top document when known (A's documentId format). */
  documentId?: string
  /** Top document URL at fill time, fragment removed. */
  url?: string
  runId?: string
  at: number
  /** AP-4: the fields the vault filled in this document (backend node + frame), so a covered approval screenshot can paint over exactly them. */
  fields?: WithheldField[]
}

export interface WithheldField {
  ref: string
  backendNodeId?: number
  frameId?: string
}

const MAX_FIELDS = 40

const marks = new Map<string, WithheldMark>()
// Agent review (RULED 17 Dec 2026): a mark goes when its tab closes (the content guard's forgetTab, called on every tab close) or navigates; this is only a safety cap on memory.
const MAX_MARKS = 1000

function stripFragment(url: string | undefined): string | undefined {
  if (!url) return undefined
  const i = url.indexOf('#')
  return i < 0 ? url : url.slice(0, i)
}

export function markCaptureWithheld(
  tabId: string,
  info: { documentId?: string; url?: string; runId?: string } = {},
  now: number = Date.now(),
): void {
  if (!tabId) return
  if (marks.size >= MAX_MARKS && !marks.has(tabId)) {
    const oldest = [...marks.values()].sort((a, b) => a.at - b.at)[0]
    if (oldest) marks.delete(oldest.tabId)
  }
  // A second fill in the same document (the card after the login) keeps what the first one filled.
  const before = marks.get(tabId)
  const sameDocument = before && (info.documentId && before.documentId ? info.documentId === before.documentId : stripFragment(info.url) === before.url)
  marks.set(tabId, {
    tabId,
    ...(info.documentId ? { documentId: info.documentId } : {}),
    ...(info.url ? { url: stripFragment(info.url) } : {}),
    ...(info.runId ? { runId: info.runId } : {}),
    at: now,
    ...(sameDocument && before?.fields?.length ? { fields: before.fields } : {}),
  })
}

/** AP-4: remember which fields a vault fill typed into (no-op when the tab is not withheld: nothing was filled). */
export function addWithheldFields(tabId: string, fields: WithheldField[]): void {
  const mark = marks.get(tabId)
  if (!mark) return
  const known = mark.fields ?? []
  for (const field of fields) {
    if (!field.ref || known.some((k) => k.ref === field.ref && k.backendNodeId === field.backendNodeId)) continue
    if (known.length >= MAX_FIELDS) known.shift()
    known.push({ ref: field.ref, ...(field.backendNodeId !== undefined ? { backendNodeId: field.backendNodeId } : {}), ...(field.frameId ? { frameId: field.frameId } : {}) })
  }
  mark.fields = known
}

/** AP-4: the fields filled in the withheld document of this tab (empty when none are known). */
export function withheldFields(tabId: string): WithheldField[] {
  return (marks.get(tabId)?.fields ?? []).map((f) => ({ ...f }))
}

/**
 * True while frames of this tab must be withheld. `current` is what the caller knows about the tab right now:
 * a different documentId or a different URL (ignoring the fragment) means the page navigated, which clears the mark.
 */
export function isCaptureWithheld(
  tabId: string,
  current: { documentId?: string; url?: string } = {},
): boolean {
  const mark = marks.get(tabId)
  if (!mark) return false
  // With a document id on both sides the document decides: a single-page app that rewrites its URL (pushState) is still the same document, so the filled
  // values may still be on screen and the withhold stays. The URL only decides when a caller knows no document id (fragment ignored).
  if (current.documentId && mark.documentId) {
    if (current.documentId !== mark.documentId) {
      marks.delete(tabId)
      return false
    }
    return true
  }
  const url = stripFragment(current.url)
  if (url && mark.url && url !== mark.url) {
    marks.delete(tabId)
    return false
  }
  return true
}

export function clearCaptureWithheld(tabId: string): void {
  marks.delete(tabId)
}

/** Navigation or tab-close hook: drops the mark when the tab moved on. */
export function noteTabNavigated(tabId: string, current: { documentId?: string; url?: string }): void {
  void isCaptureWithheld(tabId, current)
}

export function withheldMark(tabId: string): WithheldMark | undefined {
  const mark = marks.get(tabId)
  return mark ? { ...mark, ...(mark.fields ? { fields: mark.fields.map((f) => ({ ...f })) } : {}) } : undefined
}

export function withheldTabs(): string[] {
  return [...marks.keys()]
}

export function resetWithholdRegistry(): void {
  marks.clear()
}
