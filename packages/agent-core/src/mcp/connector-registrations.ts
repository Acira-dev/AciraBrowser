// SPDX-License-Identifier: AGPL-3.0-only
// R101 CONN-SPLIT: which "own app" connectors Acira's company has registered an app for.
//
// Some vendors (Slack, HubSpot, Asana, Box, PagerDuty, Xero, Google, Salesforce, Discord) give no automatic registration: a sign-in only works with a client id of an app registered
// WITH that vendor. A company registration is one client id per vendor, bundled here; nobody types it. Until one exists the row says "Not available yet" and offers no Connect button
// (the person's own app, if they have one, still connects from the row's details: "Use my own app").
//
// Never invent a client id and never copy one from another product: a wrong id fails at the vendor's sign-in page. The map is empty in this build because no registration has been made.
// To register: see the "Register" list in .scratch/builders/UXAUDIT/r101/MARKET.md (section CONN-SPLIT). Then add `<catalog id>: '<client id>'` below.
import type { CatalogEntry } from './connector-catalog'

export const COMPANY_CLIENT_IDS: Readonly<Record<string, string>> = {}

let override: Readonly<Record<string, string>> | undefined

/** Tests only: pretend these registrations exist (or pass undefined to go back to the real, empty map). */
export function setCompanyClientIdsForTest(map: Readonly<Record<string, string>> | undefined): void {
  override = map
}

export function companyClientId(catalogId: string): string | undefined {
  const v = (override ?? COMPANY_CLIENT_IDS)[catalogId]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/** Can the person press Connect on this row and have it work with nothing else typed? Rows that sign in without our own app always can. */
export function isRegistered(e: Pick<CatalogEntry, 'id' | 'auth'>): boolean {
  return e.auth !== 'oauth_client' || companyClientId(e.id) !== undefined
}
