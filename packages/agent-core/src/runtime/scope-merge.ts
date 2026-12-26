// SCOPE1 (A): one question per site. A yes "for this task" / "always" to "this site is not in your plan" (opening a site in a new tab or page) is also the person's yes to
// "let the model read pages from this site" FOR THIS TASK (never saved), so the second question (approval.content_site) is not raised on top of it. Like for like: "allow once" covers this load
// only and merges nothing. Nothing merges for an ask that an attack sign, private data, a locked rule, a sign-in or a write raised, or for an address that carries data (query, fragment, userinfo).
import { isPlanMiss } from '../guard/gate-reasons'
import { siteKeyOf } from './content-gate'

export function contentSiteOfOpenAnswer(
  verdict: { reasonTpl: string; locked?: boolean; actionClass?: string; ruleIds?: readonly string[] },
  facts: { destinationUrl?: string },
  choice: string,
): string | undefined {
  if (choice !== 'allow_task' && choice !== 'always_site') return undefined
  if (verdict.locked || verdict.reasonTpl !== 'why.site_not_in_plan') return undefined
  if (verdict.actionClass !== 'nav_new_origin' && verdict.actionClass !== 'tab_open') return undefined
  if (!isPlanMiss(verdict as never)) return undefined
  try {
    const u = new URL(facts.destinationUrl ?? '')
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.search || u.hash || u.username || u.password) return undefined
  } catch {
    return undefined
  }
  const site = siteKeyOf(facts.destinationUrl)
  return site || undefined
}

/**
 * SCOPE1 (B): closing a tab is never "opening its address". The step's class for a close is tab_open and the tab's page is its destination, so a plan-miss ask (a sensitive or an unplanned site) reached a helper
 * closing its OWN tab. Only that ask is lifted, for the tabs tool's close (which closes a tab the agent itself opened and refuses every other: `claim.mode === 'owned'`); a block, a rule of the person, a locked ask
 * and every other reason stay as decided.
 */
export function closeOwnTabVerdict<V extends { decision: string; locked: boolean; reasonTpl: string; ruleIds: string[] }>(facts: { kind?: string; tool?: string }, verdict: V): V {
  if (facts.kind !== 'tab_close' || facts.tool !== 'tabs' || verdict.decision !== 'ask' || verdict.locked || verdict.reasonTpl !== 'why.site_not_in_plan' || !isPlanMiss(verdict as never)) return verdict
  return { ...verdict, decision: 'allow', ruleIds: [...verdict.ruleIds, 'scope.close_own_tab'] }
}
