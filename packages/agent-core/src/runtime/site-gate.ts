// SPDX-License-Identifier: AGPL-3.0-only
// SHOP1: what one task remembers about a site that refuses it. Runtime only, per run, never persisted (a restored task starts clean: stricter for nothing, but never an invented "refused").
//
// Two small facts, both decided from what the browser and the person said, never from the words of a page and never from a list of sites:
//   - a hop the person said no to (or let time out): a page-initiated navigation of a tab the agent holds (a site's own redirect, a page that moves itself). The "no" stands for the rest of the task, whatever
//     the address now carries (a shop's refusal page changes its visit id on every try), so the same question is never asked again. Keyed by the site and the KIND of hop (the site's own, or another site's).
//   - a refused site: the site sent the agent's visit to its own page and the person did not allow that page, or its document answered with a refusal status, or its robot check was left to the person and nobody did it.
//     From then on the task opens no further address of that site (tab_open, navigate): trying again is no different, and every try is another question or another wait.
// Nothing here solves, avoids or gets around a block: it only recognises, stops and tells.

/** why the task treats a site as refusing it (a code, never page text) */
export type SiteRefusalWhy = 'hop_denied' | 'status' | 'check'

/** the document statuses that say "this site is refusing this visit" (a forbidden or rate-limited or legally blocked answer): facts of the document, never its words. 401 is a sign-in, not a refusal. */
export const REFUSAL_STATUSES: ReadonlySet<number> = new Set([403, 429, 451])

/**
 * FIX47: how many rate-limit answers (429) in a row, with no page of the site answering normally between them, are the site refusing. A first answer of the site that is a refusal is the site refusing the visit itself
 * (nothing was read of it yet); after a page of it answered normally ONE rate-limit answer is "slow down": the walk over a list goes back to one page at a time (extract), the pages that answered are kept, nothing is
 * retried. Three in a row (the three lanes of a burst can all be told to slow down) is the site: no further address of it is opened.
 */
export const RATE_LIMIT_ANSWERS = 3

export class SiteGate {
  private readonly hopsDenied = new Set<string>()
  private readonly refused = new Map<string, SiteRefusalWhy>()
  /** sites of which a page of this task was read with a normal answer (a forbidden answer after that is one page, not the site) */
  private readonly readOk = new Set<string>()
  /** diagnostic only: how many repeats of a denied hop were refused without asking */
  hopRepeats = 0

  /** the key of a hop: the site (registrable domain) and the kind of hop (the site's own page-initiated move, or another site's) */
  static hopKey(site: string, own: boolean): string {
    return `${site}|${own ? 'own' : 'other'}`
  }

  denyHop(key: string): void {
    this.hopsDenied.add(key)
  }

  hopDenied(key: string): boolean {
    return this.hopsDenied.has(key)
  }

  /** true when the site was newly marked (the person is told once per site) */
  refuse(site: string, why: SiteRefusalWhy): boolean {
    if (!site || this.refused.has(site)) return false
    this.refused.set(site, why)
    return true
  }

  /** sites whose refusal the person lifted with their own Hand back: lifted ONCE per task (a second refusal of the site stands for good, with no further hand-over) */
  private readonly lifted = new Set<string>()
  /** tab -> site: the tab that shows a refusal and carries the existing hand-over (the take-over bar of that tab) for the person's own press */
  private readonly offers = new Map<string, string>()
  /** what the model is told, once, after a lift (fixed words, queued for the next result) */
  private readonly liftNotes: Array<{ site: string; tab: string }> = []

  wasLifted(site: string): boolean {
    return !!site && this.lifted.has(site)
  }

  offer(tabId: string, site: string): void {
    if (tabId && site) this.offers.set(tabId, site)
  }

  offerSite(tabId: string | undefined): string | undefined {
    return tabId ? this.offers.get(tabId) : undefined
  }

  dropOffer(tabId: string | undefined): void {
    if (tabId) this.offers.delete(tabId)
  }

  get offeredTabs(): Array<[string, string]> {
    return [...this.offers.entries()]
  }

  /**
   * The person's own Hand back on the tab of a refusal: the site is judged newly again, ONCE (a second lift of the same site never happens), the tab opens again for the model's reads (it reads the tab as it is now),
   * and the model is told so once. Returns false when there was nothing to lift. Only RunManager.handback calls this, with by === 'person'.
   */
  lift(tabId: string): boolean {
    const site = this.offers.get(tabId)
    this.offers.delete(tabId)
    if (!site || this.lifted.has(site)) return false
    this.lifted.add(site)
    this.refused.delete(site)
    this.withheldTabs.delete(tabId)
    this.liftNotes.push({ site, tab: tabId })
    return true
  }

  /** the notes of lifts not yet told to the model (each once) */
  takeLiftNotes(): Array<{ site: string; tab: string }> {
    return this.liftNotes.length ? this.liftNotes.splice(0) : []
  }

  refusal(site: string): SiteRefusalWhy | undefined {
    return site ? this.refused.get(site) : undefined
  }

  /** tabs whose refusal page was NOT passed on to the model: closed to its reads until the person hands the tab back */
  private readonly withheldTabs = new Map<string, string>()

  /** `site` (SHOP2): the refusing site of that tab, kept so a later request for help on it can name it */
  withholdTab(tabId: string, site = ''): void {
    if (tabId) this.withheldTabs.set(tabId, site)
  }

  /** SHOP2: the site whose refusal this tab shows (its offer, or its withheld page), or undefined */
  siteOfTab(tabId: string | undefined): string | undefined {
    return tabId ? this.offers.get(tabId) || this.withheldTabs.get(tabId) || undefined : undefined
  }

  /** SHOP2: sites the model already asked help for once (that ask was turned back with the words "answer now"; the next one is a real pause) */
  private readonly helpTurnedBack = new Set<string>()

  /** true the FIRST time the model asks for help because of this site's refusal (the caller turns it back); false after that (the ask goes through) */
  firstHelpAsk(site: string): boolean {
    if (!site || this.helpTurnedBack.has(site)) return false
    this.helpTurnedBack.add(site)
    return true
  }

  tabWithheld(tabId: string | undefined): boolean {
    return !!tabId && this.withheldTabs.has(tabId)
  }

  releaseTab(tabId: string | undefined): void {
    if (tabId) this.withheldTabs.delete(tabId)
  }

  noteReadOk(site: string): void {
    if (!site) return
    this.readOk.add(site)
    this.limited.delete(site) // a page that answered normally ends the run of rate-limit answers
  }

  /** consecutive rate-limit answers (429) of a site since one of its pages last answered normally */
  private readonly limited = new Map<string, number>()

  /** counts one more rate-limit answer of the site and returns how many in a row there are now */
  noteRateLimit(site: string): number {
    const n = (this.limited.get(site) ?? 0) + 1
    this.limited.set(site, n)
    return n
  }

  hasReadOk(site: string): boolean {
    return this.readOk.has(site)
  }

  get refusedSites(): string[] {
    return [...this.refused.keys()]
  }
}

/**
 * Marks a site as refusing this task and tells the person ONCE per site (and once more if the refusal stands after their own Hand back), in the chat's own line (notice.site_refusing: the site, a code and two flags, never
 * page text). `button`: the take-over bar of the refusal tab really carries Hand back right now (the line promises it only then); `again`: the refusal stood after the person's own Hand back. Returns true when it was new.
 * `emit` is the caller's ledger (the run-manager's and the dispatcher's each have their own).
 */
export function refuseSite(
  run: { siteGate: SiteGate },
  emit: (e: { type: 'notice'; level: 'warn'; tpl: 'notice.site_refusing'; values: { site: string; why: SiteRefusalWhy; button?: true; again?: true; tab?: string } }) => void,
  site: string,
  why: SiteRefusalWhy,
  /** `tab` (SHOP3): the refusal tab that carries the person's bar: the panel's "Open <site>" brings exactly that tab to the front (it never lifts anything itself) */
  opts: { button?: boolean; tab?: string } = {},
): boolean {
  const again = run.siteGate.wasLifted(site)
  if (!run.siteGate.refuse(site, why)) return false
  emit({ type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site: site.slice(0, 80), why, ...(opts.button && !again ? { button: true as const } : {}), ...(opts.button && !again && opts.tab ? { tab: opts.tab.slice(0, 60) } : {}), ...(again ? { again: true as const } : {}) } })
  return true
}
