// SPDX-License-Identifier: AGPL-3.0-only
// S2 (CH-3 / RU-5): when may the task permission card be skipped?
//  - the person ticked "Don't show this for <site> again": that site is on the REVIEWED-SITES list (a setting, not a rule);
//  - the person turned on "Skip rule review when my saved rules already cover the task" (default OFF): every site of the task has a
//    saved website rule for every risky kind of action the task touches.
// Skipping the card never loosens anything: the actions still go through the rules, and locked Ask / Block (payments, passwords,
// deletes, sensitive sites) always apply. The old fake saved rule `read: Allow` ("from your message") that used to stand for
// "don't show again" is migrated into the list (see migrateReviewMarkers).

import type { ActionClass, ProfileId, Rule } from '../contracts'
import { TIER_OF } from './classify'
import { normalizeRuleOrigin } from './rules-service'
import { matchOriginPattern, sameSite } from './urls'

export interface ReviewPrefs {
  /** "Skip rule review when my saved rules already cover the task" (Settings). Default false. */
  skipWhenCovered: boolean
  /** Sites the person said "Don't show this for <site> again" for (normalized origins). */
  reviewedSites: readonly string[]
}

export const REVIEW_PREFS_OFF: ReviewPrefs = { skipWhenCovered: false, reviewedSites: [] }

/** Settings keys (panel-only writes; see compose.ts settings.set). */
export const SKIP_REVIEW_SETTING = 'skipRuleReviewWhenCovered'
export const REVIEWED_SITES_SETTING = 'reviewedSites'
export const MAX_REVIEWED_SITES = 500

/** The reviewed-sites list as stored: normalized web origins only, de-duplicated, capped. */
export function cleanReviewedSites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string' || v.length > 300) continue
    const o = normalizeRuleOrigin(v)
    if (!o || o === '*' || o.startsWith('mcp:') || o.includes('*')) continue
    if (!out.includes(o)) out.push(o)
    if (out.length >= MAX_REVIEWED_SITES) break
  }
  return out
}

export function siteReviewed(site: string, reviewed: readonly string[]): boolean {
  return Boolean(site) && reviewed.some((r) => matchOriginPattern(r, site, false))
}

/** A saved WEBSITE rule (not an element rule, not a task rule) that decides `cls` on `site` for this profile. */
export function savedRuleCovers(saved: readonly Rule[], site: string, cls: ActionClass | '*', profileId?: ProfileId): boolean {
  if (!site) return false
  return saved.some((r) => {
    if (r.scope !== 'website' || r.layer === 'task' || !r.origin) return false
    if (r.profileId && profileId && r.profileId !== profileId) return false
    if (r.pathPrefix) return false
    if (isReviewMarker(r)) return false
    if (!matchOriginPattern(r.origin, site, false)) return false
    // a read-only site is a decision about every write there
    if (r.readOnly) return true
    return r.actionClass === '*' || r.actionClass === cls
  })
}

/** Every (site, class) pair is decided by a saved website rule. */
export function savedRulesCoverTask(saved: readonly Rule[], sites: readonly string[], classes: readonly ActionClass[], profileId?: ProfileId): boolean {
  if (sites.length === 0) return false
  return sites.every((s) => classes.every((c) => savedRuleCovers(saved, s, c, profileId)))
}

/**
 * The fake marker the old "Don't show this again" wrote: a saved website `read: Allow` with source from_message and nothing else.
 * Read is allowed by default everywhere, so the row decided nothing; it only made the card disappear for the whole site.
 */
export function isReviewMarker(r: Rule): boolean {
  return (
    r.scope === 'website' &&
    r.layer !== 'task' &&
    r.actionClass === 'read' &&
    r.decision === 'allow' &&
    r.source === 'from_message' &&
    !r.locked &&
    !r.element &&
    !r.tool &&
    !r.toolHash &&
    !r.profileId &&
    !r.pathPrefix &&
    !r.readOnly &&
    r.amountCapMinor === undefined &&
    Boolean(r.origin)
  )
}

/**
 * S2 (NG-9): what the person reviewed in an earlier turn of the same chat (the sites in scope then, and the kinds of action the applied task
 * rules decide). A follow-up turn carries those rules silently only while it stays inside; anything beyond gets a compact card first.
 */
export interface ReviewedEnvelope {
  sites: readonly string[]
  /** Action classes of the carried task rules ('*' = every class). */
  classes: readonly string[]
}

export function siteInEnvelope(env: ReviewedEnvelope, site: string): boolean {
  if (!site) return false
  // the same site as one reviewed (login.shop.test is shop.test), like the task scope
  return env.sites.some((s) => s === site || sameSite(s, site) || matchOriginPattern(s, site, false))
}

export function classInEnvelope(env: ReviewedEnvelope, cls: string): boolean {
  return env.classes.includes('*') || env.classes.includes(cls)
}

/** A write of class `cls` on `site` stays inside what was reviewed (only risky classes are checked: tier < 2 never needs a card). */
export function withinReviewed(env: ReviewedEnvelope, site: string, cls: string): boolean {
  if (!siteInEnvelope(env, site)) return false
  const tier = (TIER_OF as Record<string, number | undefined>)[cls]
  if (tier !== undefined && tier < 2) return true
  return classInEnvelope(env, cls)
}

/** Moves old marker rules into the reviewed-sites list. Returns the ids of the rules to delete and the new list. */
export function migrateReviewMarkers(saved: readonly Rule[], reviewed: readonly string[]): { removeIds: string[]; reviewedSites: string[] } {
  const markers = saved.filter(isReviewMarker)
  return { removeIds: markers.map((r) => r.id), reviewedSites: cleanReviewedSites([...reviewed, ...markers.map((r) => r.origin as string)]) }
}
