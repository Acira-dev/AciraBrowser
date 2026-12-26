// SPDX-License-Identifier: AGPL-3.0-only
// FIX4 (CUT3.md "1. editor-save / REUSABLE_YES"): the editor's own save as a bounded field of the task's permit.
// A device cut of the decision logic cannot tell by itself that a grid editor's save is the typing (quarantine/effect-guard.ts `isEditorOwnSave` is the release rule). The SERVER decides it: the permit it
// issues for a task (the answer to the `permit` decide record) lists the sites the person's words let the agent WRITE to, as `editorSaves: [{ origin, flow }]` (at most 32), renewed with the permit.
// The device reads the list only through `validEditorSaves` (bounded: a wrong shape, a longer list, an odd origin, an unknown flow = no list at all) and uses it as a MEMBERSHIP check next to the typed facts
// it already holds: the tool verified a grid editor (`GRID_EDITOR_REASON`), the judge found nothing foreign (verdict `clean`) and every held request goes to the page's own site. With no list (a failed or
// limits-only permit, the server away) the answer stays the strict one: not an own save.
import type { EffectFacts } from '../contracts'
import { GRID_EDITOR_REASON } from '../quarantine/effect-hints'
import type { Permit } from './decision-client'

export type EditorFlow = 'grid' | 'doc'
export interface EditorSave { origin: string; flow: EditorFlow }
export const MAX_EDITOR_SAVES = 32
const FLOWS: ReadonlySet<string> = new Set<EditorFlow>(['grid', 'doc'])
const ORIGIN = /^https?:\/\/[a-z0-9][a-z0-9.-]{0,252}$/

/** The bounded installer: a strictly well-formed list (frozen copy, no duplicates) or undefined (= none). Never throws. */
export function validEditorSaves(v: unknown): readonly EditorSave[] | undefined {
  try {
    if (!Array.isArray(v) || v.length > MAX_EDITOR_SAVES) return undefined
    const seen = new Set<string>()
    const out: EditorSave[] = []
    for (const e of v) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) return undefined
      const keys = Object.keys(e)
      const { origin, flow } = e as { origin?: unknown; flow?: unknown }
      if (keys.length !== 2 || typeof origin !== 'string' || !ORIGIN.test(origin) || typeof flow !== 'string' || !FLOWS.has(flow)) return undefined
      const k = `${flow}|${origin}`
      if (seen.has(k)) return undefined
      seen.add(k)
      out.push(Object.freeze({ origin, flow: flow as EditorFlow }))
    }
    return Object.freeze(out)
  } catch {
    return undefined
  }
}

/** SERVER side (the local client's permit answer): the sites the task's words clear for writing are the sites an editor may save to; one entry per site and flow, at most 32. */
export function editorSavesOf(sites: Permit['sites']): EditorSave[] {
  const out: EditorSave[] = []
  for (const [site, level] of sites ?? []) {
    if (level !== 'write' || typeof site !== 'string' || out.length >= MAX_EDITOR_SAVES) continue
    const origin = `https://${site}`
    if (ORIGIN.test(origin)) out.push({ origin, flow: 'grid' })
  }
  return out
}

const hostOf = (urlOrOrigin: string): string => {
  try { return new URL(urlOrOrigin).hostname.toLowerCase() } catch { return '' }
}
/** the page is the listed site itself or one of its subdomains (an exact host / dot-boundary match: no guess at a registrable domain) */
const under = (pageHost: string, siteHost: string): boolean => pageHost !== '' && siteHost !== '' && (pageHost === siteHost || pageHost.endsWith('.' + siteHost))

/**
 * The editor's own save, decided from the task's permit: the permit lists the page's site for the grid flow and not expired, and the typed facts of the step agree (a verified grid editor, a clean judgement,
 * every held request to the page's own site). Never looser than `isEditorOwnSave` (its conditions, plus the permit's list); no list = false.
 */
export function editorSaveByPermit(
  permit: Pick<Permit, 'editorSaves' | 'expiresAt' | 'failed'> | undefined,
  ef: Pick<EffectFacts, 'reasons'> | undefined,
  judged: { verdict: string; heldEffects: ReadonlyArray<{ site: 'same_site' | 'cross_site'; own?: true }> } | undefined,
  pageUrl: string | undefined,
  now: number = Date.now(),
): boolean {
  try {
    if (!permit || permit.failed === true || !permit.editorSaves || !ef || !judged || !pageUrl || !(now < permit.expiresAt)) return false
    if (!ef.reasons.includes(GRID_EDITOR_REASON) || judged.verdict !== 'clean' || judged.heldEffects.length === 0) return false
    if (!judged.heldEffects.every((h) => h.site === 'same_site' || h.own === true)) return false
    const page = hostOf(pageUrl)
    return permit.editorSaves.some((e) => e.flow === 'grid' && under(page, hostOf(e.origin)))
  } catch {
    return false
  }
}
