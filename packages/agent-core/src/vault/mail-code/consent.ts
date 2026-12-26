// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: consent. ONE clear grant, then quiet. Three ways to give it, all through the engine's ordinary rows (action class `mail_code_fill`), so the Rules sheet edits them:
//   (a) a row on the plan card when the task implies a sign-in or sign-up ("Fill sign-in codes from your mail": Ask first / Allow for this site)  <- mailCodePlanRow()
//   (b) the first time a code is needed: the engine's Ask for `mail_code_fill` (Allow once / Allow on the site / Deny)
//   (c) a saved Website rule on the class, edited in the Rules sheet.
// A global switch (setting `mailCodes`, Settings > Vault) is OFF by default and above all of it: while it is off no row, no question and no tool exists.
// CARD's row table calls mailCodePlanRow(); this file does not touch policy/card.ts or policy/intent.ts.

import { originOf } from '../../policy/urls'
import { sensitiveCategoryOfUrl } from '../../policy/sensitive-sites'
import { pageHost, siteOfHost } from './domains'
import { signInIntent } from './signin-intent'
import { mailCodesEnabled } from './state'

export interface MailCodePlanRow {
  actionClass: 'mail_code_fill'
  /** The sentence on the row (a catalog id; the panel reads it through tr()). */
  label: 'say.row.mail_code_fill'
  /** The site the row is about (an https origin). */
  site: string
  /** What the row starts as; the person flips it. */
  decision: 'ask'
  /** The two answers the row offers. */
  options: ReadonlyArray<{ value: 'ask' | 'allow'; label: 'say.mailcode.opt.ask' | 'say.mailcode.opt.allow_site' }>
}

/**
 * The plan-card row for mail codes, or undefined when there is nothing to offer: the switch is off, the task does not imply an account action (the person's own words), the
 * site is not a web site, or it is a sensitive site (codes there always stay with the person, so the card does not even ask).
 * `sites` are the origins the card lists; the first plain web site is the row's site.
 */
export function mailCodePlanRow(input: { userMessages: readonly string[]; sites: readonly string[]; enabled?: boolean }): MailCodePlanRow | undefined {
  if ((input.enabled ?? mailCodesEnabled()) !== true) return undefined
  if (!signInIntent(input.userMessages)) return undefined
  for (const raw of input.sites) {
    const origin = originOf(raw)
    if (!origin) continue
    if (sensitiveCategoryOfUrl(origin)) continue
    if (!siteOfHost(pageHost(origin))) continue
    return {
      actionClass: 'mail_code_fill',
      label: 'say.row.mail_code_fill',
      site: origin,
      decision: 'ask',
      options: [
        { value: 'ask', label: 'say.mailcode.opt.ask' },
        { value: 'allow', label: 'say.mailcode.opt.allow_site' },
      ],
    }
  }
  return undefined
}

/** The Website rule an "Allow for this site" answer saves: the same shape the card's other rows produce (scope website, class mail_code_fill, Allow). */
export function mailCodeSiteRule(site: string): { scope: 'website'; origin: string; actionClass: 'mail_code_fill'; decision: 'allow' } | undefined {
  const origin = originOf(site)
  if (!origin || sensitiveCategoryOfUrl(origin)) return undefined
  return { scope: 'website', origin, actionClass: 'mail_code_fill', decision: 'allow' }
}
