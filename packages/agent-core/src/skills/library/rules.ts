// SPDX-License-Identifier: AGPL-3.0-only
// Rule-template helpers for the built-in skills. Every library rule is a TASK rule that can only keep things as strict
// as the defaults or tighten them (Block / Ask), plus narrow Allows on the few ordinary classes below for sites the user
// typed into the skill. A skill never grants a floor or a locked class: C's rules service and engine refuse it, and the
// library tests check it for every skill.

import type { ActionClass } from '../../contracts'
import type { RuleTemplate } from './types'

/** The only classes a library skill may Allow, and only on a site the user named. All are ordinary, non-locked classes. */
export const SITE_ALLOWABLE: ReadonlySet<ActionClass> = new Set<ActionClass>(['read', 'navigate', 'input_text', 'select', 'click'])

/** "This skill never does that": Block for any site. */
export function never(...classes: ActionClass[]): RuleTemplate[] {
  return classes.map((c) => ({ scope: 'general' as const, actionClass: c, decision: 'block' as const }))
}

/** "Ask me first" for any site (same as the default, written down so it also beats a saved Always-allow for this task). */
export function asks(...classes: ActionClass[]): RuleTemplate[] {
  return classes.map((c) => ({ scope: 'general' as const, actionClass: c, decision: 'ask' as const }))
}

/** Allow ordinary page actions on the site(s) the user typed into `param`. */
export function onSite(param: string, ...classes: ActionClass[]): RuleTemplate[] {
  return classes.map((c) => ({ scope: 'website' as const, actionClass: c, decision: 'allow' as const, originFrom: param }))
}

/** Looking only: Acira reads and clicks around but can never send, post, buy, subscribe, submit or delete. */
export const LOOK_ONLY: RuleTemplate[] = never('purchase', 'send_message', 'post_public', 'subscribe', 'submit_form', 'delete', 'account_change')

/** Looking and searching: like LOOK_ONLY, but a search form that posts data asks instead of being blocked. */
export const LOOK_AND_SEARCH: RuleTemplate[] = [...never('purchase', 'send_message', 'post_public', 'subscribe', 'delete', 'account_change'), ...asks('submit_form')]

/** Classes that change the world; a skill that can do them must Ask for each. */
export const CHANGE_CLASSES: readonly ActionClass[] = ['send_message', 'submit_form', 'post_public', 'purchase']
