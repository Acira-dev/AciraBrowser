// SPDX-License-Identifier: AGPL-3.0-only
// GUARD VAULT1 (RULED 11 Dec 2026 by the founder: "if a card doesn't show up, then I don't think we should give the agent access to the vault"): the rows of the rules card that carry a vault fill.
// A fill from the vault (a saved login, a saved card) is allowed without a question only by an accepted card row of this task for this site (policy/step-decide.ts, guard/person-floor.ts), so the card
// must SHOW the row: "Fill a saved login" / "Fill a saved card" with the site, starting at Allow (accepting the card is the consent), editable like every row. Labels only: no item, no secret.
// Which sites have a saved item comes from the composition (`configureVaultFillRows`, the vault's own listing by site); without it the rows follow the person's own words: a login row for a named site
// when they asked to sign in, a card row for a named site when the plan buys.

import { originOf } from '../policy/urls'
import { signInIntent } from './mail-code/signin-intent'

export interface VaultFillRow {
  actionClass: 'credential_fill' | 'card_fill'
  /** the site the row is about (an origin) */
  site: string
}
/** True when the active profile's vault holds a saved item of that kind for the site (a login or a card). Labels only: the caller never sees the item. */
export type SavedItemsFor = (kind: 'login' | 'card', site: string) => boolean

let configured: SavedItemsFor | undefined
export const configureVaultFillRows = (f: SavedItemsFor | undefined): void => void (configured = f)

export function vaultFillRows(input: { userMessages: readonly string[]; sites: readonly string[]; buys: boolean; saved?: SavedItemsFor; stepClasses?: readonly string[] }): VaultFillRow[] {
  const has = input.saved ?? configured
  const signIn = signInIntent(input.userMessages)
  const out: VaultFillRow[] = []
  const seen = new Set<string>()
  for (const raw of input.sites) {
    const site = originOf(raw.replace('://*.', '://'))
    if (!site || seen.has(site)) continue
    seen.add(site)
    const step = (c: string): boolean => (input.stepClasses ?? []).includes(c) // the card was raised from a fill step (the cutoff card): its row is on it
    if (step('credential_fill') || (has ? has('login', site) : signIn)) out.push({ actionClass: 'credential_fill', site })
    if (step('card_fill') || (input.buys && (has ? has('card', site) : true))) out.push({ actionClass: 'card_fill', site })
  }
  return out
}
