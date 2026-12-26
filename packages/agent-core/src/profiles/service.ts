// SPDX-License-Identifier: AGPL-3.0-only
// ProfileService: the one object R (dispatcher / run manager / workers), F (IPC bridge, host) and B (prompt slot)
// talk to for cross-profile work. It owns the grant store, the per-run account labels, the pending consent cards
// and the registry of tabs opened in other profiles, and wires revoke / expiry / Stop to "release those tabs now".
//
// Authority: only `answerGrant` creates a grant, only after F's bridge has checked the sender is the trusted panel
// (`ctx.senderIsPanel`). The model-facing tools (see meta-tools.ts) can only raise a card.

import { randomUUID } from 'node:crypto'
import type {
  BrowserHost,
  ActionFacts,
  AciraTool,
  Grant,
  GrantOp,
  GrantRequest,
  PolicyInput,
  Principal,
  ProfileId,
  ProfileRef,
  Repo,
  ToolContext,
  ToolErr,
  Verdict,
} from '../contracts'
import { AccountDirectory, describeAccountsForPrompt, maskEmail, maskEmailsApart, sanitizeName } from './accounts'
import { checkCrossAccountFlow, flowFacts, type FlowResult } from './flow'
import { GrantError, GrantStoreImpl, normalizeOps, type GrantChange } from './grants'
import { accountFacts, accountIdentity, detectActingAccount, hashAccount, MultiAccountTracker, namedAccountEmails, namedAccountPhrase, namedKnownAccounts, type AccountFacts, type DetectedAccount } from './multi-account'
import { createProfileTools } from './meta-tools'
import { isValidEmail, offerableEmail, signInUrlFor, suggestProfileName } from './onboarding'
import { evaluateForProfile, evaluateForProfileVia } from './precedence'
import { anySiteCovers, displaySite, isLocalHostname, normalizeSite, originOf, siteSubsumed } from './sites'
import { accountNamedInText, detectNamedAccounts, serviceFamilyOfEmail, serviceFamilyOfHost, siteNamedInText } from './providers'
import { ProfileTabClaims, type WorkerBinding } from './tab-claim'
import { ACCOUNT_NOT_GRANTED_MESSAGE } from './templates'
import {
  GRANT_LIMITS,
  NEW_ACCOUNT_PREFIX,
  type AddAccountOffer,
  type EmitProfileEvent,
  type GrantAnswerContext,
  type GrantAnswerResult,
  type GrantEdits,
  type GuardPort,
  type GrantAuditRow,
  type PanelListing,
  type PendingGrantView,
  type PolicyPort,
  type ProfileAdminPort,
  type ProfileHostPort,
  type PromptAccountLike,
  type SignInFn,
  type StandingGrantInput,
} from './types.local'

export interface ProfileServiceDeps {
  host: ProfileHostPort
  /** F's Store `grants` repo. */
  grantRepo: Repo<Grant>
  policy: PolicyPort
  guard: GuardPort
  /** R stamps chatId/seq/at and persists + pushes. */
  emit: EmitProfileEvent
  now?: () => number
  newId?: () => string
  /** The user's own messages of a run (R). Used for the "Not in your request" provenance flag. */
  userMessages?: (runId: string) => readonly string[]
  /** True once a run saw an injection tripwire (R: run.suspicious). Account requests are then refused with no card. */
  isSuspicious?: (runId: string) => boolean
  requestTimeoutMs?: number
  /** S2 (NG-6): an access request / add-account card nobody answered within requestTimeoutMs: R stops the task (frees its slot) and offers "Ask again". */
  onRequestExpired?: (runId: string, waitedMs: number) => void
  /** The schedule a run belongs to (R: principal.kind === 'schedule'), for schedule-scoped grants. Absent => none is ever usable. */
  scheduleOf?: (runId: string) => string | undefined
  /** NEW-D: who started a run (R: run.principal). Saved (standing) grants are only usable by the person's own chat runs; see GrantStoreOptions.principalOf. */
  principalOf?: (runId: string) => Principal | undefined
  /** Deletes replay frames taken in a profile (XP-10): wired to the recorder's deleteProfileFrames. */
  purgeAccountFrames?: (i: { profileId: ProfileId; runId?: string }) => number
  onError?: (where: string, error: unknown) => void
  /** Receives every grant audit row (XP-8) for persistence in the person's history. Optional; the service also keeps the last 500. */
  onAudit?: (row: GrantAuditRow) => void
  /** Account onboarding: creates the profile for an account the user named (main). Absent => the offer is not made. */
  profileAdmin?: ProfileAdminPort
  /** Account onboarding: locks the new profile's sign-in tab for the user (R takeover, reason login). Absent => the grant card follows at once. */
  requestSignIn?: SignInFn
}

export type AccessOutcome =
  | { granted: true; ref: ProfileRef; grant: Grant }
  | { granted: false; reason: 'not_granted' | 'blocked' | 'limit' }

interface PendingRequest {
  view: PendingGrantView
  resolve: (o: AccessOutcome) => void
  timer?: ReturnType<typeof setTimeout>
  cleanup?: () => void
}

/** An add-account card: resolves with the profile to continue with, or null (declined, failed, Stop, timeout). */
interface OfferEntry {
  view: PendingGrantView
  offer: AddAccountOffer & { sites: string[]; workerId: string; signal: AbortSignal }
  resolve: (p: { profileId: ProfileId } | null) => void
  working: boolean
  cancelled: boolean
  timer?: ReturnType<typeof setTimeout>
  cleanup?: () => void
}

export const NOT_GRANTED_ERR = (): ToolErr => ({
  ok: false,
  delivery: 'not_sent',
  code: 'account_not_granted',
  message: ACCOUNT_NOT_GRANTED_MESSAGE,
  retryable: false,
})

export class ProfileService {
  readonly accounts: AccountDirectory
  readonly grants: GrantStoreImpl
  readonly claims = new ProfileTabClaims()
  readonly multiAccount = new MultiAccountTracker()
  readonly tools: AciraTool[]

  readonly now: () => number
  private readonly newId: () => string
  private readonly pending = new Map<string, PendingRequest>()
  private readonly offers = new Map<string, OfferEntry>()
  private readonly answered = new Set<string>()
  private readonly requestCounts = new Map<string, number>()
  /** R101 ENGINE8b2: runs whose refused account request already put its one notice in the chat */
  private readonly unavailableNoticed = new Set<string>()
  private readonly workers = new Map<string, WorkerBinding>()
  /** Which account a page showed on its last read, per (run, tab): fed by `notePageRead`, read by `accountFactsHook`. `origin` = the site it was seen on (a tab that moved on is stale). */
  private readonly pageAccounts = new Map<string, DetectedAccount & { origin?: string }>()
  /** PRO-2: display names the pages showed for an address ("jane@x.com" -> "Jane Doe"): alias matching ("my Jane account") only; page text, never a decision on its own. */
  private readonly accountNames = new Map<string, string>()
  /** PRO-2: (run, tab, acting, asked-for) combinations already announced in the chat, so a page read many times says it once. */
  private readonly mismatchNoticed = new Set<string>()
  /** FIX-4: (run, tab) -> the site where the page's own account signals were last read live (before an action), whether or not they showed an account. */
  private readonly liveChecked = new Map<string, string>()

  constructor(readonly deps: ProfileServiceDeps) {
    this.now = deps.now ?? Date.now
    this.newId = deps.newId ?? (() => randomUUID())
    this.accounts = new AccountDirectory(deps.host)
    this.grants = new GrantStoreImpl({
      ...(deps.scheduleOf ? { scheduleOf: deps.scheduleOf } : {}),
      ...(deps.principalOf ? { principalOf: deps.principalOf } : {}),
      repo: deps.grantRepo,
      now: this.now,
      isRestricted: id => this.accounts.isRestricted(id),
    })
    this.grants.onChange(c => this.onGrantChange(c))
    this.accounts.setDetected(profileId => this.multiAccount.accountsSeen(profileId))
    this.tools = createProfileTools(this)
  }

  // ---- run lifecycle ---------------------------------------------------------------------------------------

  /** `home` = the profile that is active when the run starts (R passes it; default asks the host). */
  async startRun(runId: string, homeProfileId?: ProfileId): Promise<ProfileRef> {
    const home = homeProfileId ?? (await this.deps.host.activeProfileId())
    const ref = await this.accounts.startRun(runId, home)
    // PRO-1: learn who is signed in from the open tabs' titles before the run's first badge is drawn
    await this.refreshDetectedFromTabs()
    return this.accounts.homeRef(runId) ?? ref
  }

  /**
   * PRO-1: a passive refresh of "who is signed in where" from what the browser already says about its open tabs (their title and address; Gmail
   * puts the signed-in address in the title). It makes no request and reads no page: page text still only comes through the gated read tools
   * (`notePageRead`). Private / Tor / secured profiles are never looked at. Failures are silent: detection is a convenience, never a gate.
   */
  async refreshDetectedFromTabs(): Promise<void> {
    let tabs: Array<{ profileId: string; url: string; title?: string }> = []
    try {
      tabs = (await (this.deps.host as Partial<BrowserHost>).listTabs?.()) ?? []
    } catch {
      return
    }
    for (const t of tabs) {
      if (!t.title || !t.profileId || this.accounts.isRestricted(t.profileId)) continue
      const origin = originOf(t.url)
      if (!origin) continue
      const d = detectActingAccount({ url: t.url, title: t.title })
      if (!d.email) continue
      this.multiAccount.observe(t.profileId, origin, d.email)
    }
  }

  /**
   * R's `runStopped` hook (synchronous, right after the epoch moved): pending cards close and task grants end NOW, so
   * nothing can start in another profile after Stop; the tabs of this run start releasing (the host calls are async).
   */
  stopRun(runId: string): void {
    this.cancelPending(runId, 'cancelled')
    this.grants.revokeRun(runId)
    for (const c of this.claims.forRun(runId)) void this.releaseClaim(c.tabId, runId)
  }

  /** Task end, Stop or error: pending cards close, task grants end, every tab this run opened in another profile is released. */
  async endRun(runId: string): Promise<void> {
    this.stopRun(runId)
    const claims = this.claims.forRun(runId)
    await Promise.all(claims.map(c => this.releaseClaim(c.tabId, runId)))
    for (const [id, w] of this.workers) if (w.runId === runId) this.workers.delete(id)
    this.requestCounts.delete(runId)
    for (const key of [...this.pageAccounts.keys()]) if (key.startsWith(`${runId}|`)) this.pageAccounts.delete(key)
    for (const key of [...this.mismatchNoticed]) if (key.startsWith(`${runId}|`)) this.mismatchNoticed.delete(key)
    for (const key of [...this.liveChecked.keys()]) if (key.startsWith(`${runId}|`)) this.liveChecked.delete(key)
    this.accounts.endRun(runId)
  }

  homeProfileId(runId: string): ProfileId | undefined {
    return this.accounts.homeProfileId(runId)
  }

  // ---- labels / prompt -------------------------------------------------------------------------------------

  refForProfile(runId: string, profileId: ProfileId): ProfileRef | undefined {
    return this.accounts.refFor(runId, profileId)
  }

  /**
   * The account a tab REALLY belongs to, from the host (main's tab record), never from the model. R builds every
   * StepEvent.profile / ApprovalRequest.profile / badge from this, so a B step can never be labelled A.
   */
  async accountForTab(runId: string, tabId: string): Promise<ProfileRef | undefined> {
    const tab = await this.deps.host.getTab(tabId)
    if (!tab) return undefined
    return this.accounts.refFor(runId, tab.profileId)
  }

  /** Granted accounts of this run (never ungranted ones). */
  grantedAccounts(runId: string): Array<{ ref: ProfileRef; grant: Grant }> {
    const home = this.accounts.homeProfileId(runId)
    if (!home) return []
    const out: Array<{ ref: ProfileRef; grant: Grant }> = []
    for (const g of this.grants.activeFor(runId, home, this.now())) {
      const ref = this.accounts.refFor(runId, g.target.profileId)
      if (ref) out.push({ ref, grant: g })
    }
    return out
  }

  /** B's system-prompt slot: "Accounts in this task: [A] Personal (home); [B] Work (granted: ...)". */
  promptSlot(runId: string): string {
    return describeAccountsForPrompt(this.accounts.homeRef(runId), this.grantedAccounts(runId))
  }

  /** Home plus granted accounts as refs, for C's `PermissionCard.profiles` (the card lists which accounts the task may touch). */
  cardProfiles(runId: string): ProfileRef[] {
    const home = this.accounts.homeRef(runId)
    return home ? [home, ...this.grantedAccounts(runId).map(a => a.ref)] : []
  }

  /** Structured accounts for B's system prompt (`AciraPromptContext.accounts`): home first, then granted accounts with sites and ops. */
  promptAccounts(runId: string): PromptAccountLike[] {
    const home = this.accounts.homeRef(runId)
    if (!home) return []
    const out: PromptAccountLike[] = [{ label: home.label, name: home.name, ...(home.emailMasked ? { emailMasked: home.emailMasked } : {}), home: true }]
    const byProfile = new Map<string, { ref: ProfileRef; sites: Set<string>; ops: Set<string> }>()
    for (const { ref, grant } of this.grantedAccounts(runId)) {
      const e = byProfile.get(ref.profileId) ?? { ref, sites: new Set<string>(), ops: new Set<string>() }
      for (const s of grant.sites) e.sites.add(displaySite(s))
      for (const o of grant.ops) e.ops.add(o)
      byProfile.set(ref.profileId, e)
    }
    for (const { ref, sites, ops } of byProfile.values()) {
      out.push({ label: ref.label, name: ref.name, ...(ref.emailMasked ? { emailMasked: ref.emailMasked } : {}), home: false, granted: { sites: [...sites], ops: [...ops] } })
    }
    return out
  }

  /** Label -> granted account of this run (home included). Unknown, ungranted, expired, restricted: undefined (one answer for all). */
  resolveAccount(runId: string, label: string): { ref: ProfileRef; grant?: Grant } | undefined {
    const home = this.accounts.homeProfileId(runId)
    if (!home) return undefined
    const granted = this.grantedAccounts(runId)
    const allowed = new Set(granted.map(g => g.ref.profileId))
    const ref = this.accounts.resolveLabel(runId, label, allowed)
    if (!ref) return undefined
    if (ref.profileId === home) return { ref }
    const grant = granted.find(g => g.ref.profileId === ref.profileId)?.grant
    return grant ? { ref, grant } : undefined
  }

  // ---- policy ----------------------------------------------------------------------------------------------

  /** R's dispatcher calls this for any action whose tab profile is not the run's home (same profile: policy.evaluate). */
  evaluate(input: PolicyInput): Verdict {
    return evaluateForProfile({ policy: this.deps.policy }, input)
  }

  /**
   * R's `GateDeps.profileEvaluator(input, base)`: grant ceiling (origin, destinations, op) plus the other profile's own
   * rules without task rules, merged with the verdict R already got from C (`base`). Block from either side wins.
   */
  readonly profileEvaluator = Object.assign((input: PolicyInput, base: Verdict): Verdict => evaluateForProfile({ policy: this.deps.policy }, input, base), {
    // SEAM5 part 2: the asynchronous form the dispatcher uses (its caller can wait): every policy evaluation of the composition through the DecisionClient
    via: (input: PolicyInput, base: Verdict, decide: Parameters<typeof evaluateForProfileVia>[3]): Promise<Verdict> => evaluateForProfileVia({ policy: this.deps.policy }, input, base, decide),
  })

  /** Is this origin of that profile inside a live grant for the run? R adds such origins to `scopeOrigins` (the user just allowed the site on the card). */
  inGrantScope(runId: string, profileId: ProfileId, origin: string): boolean {
    const home = this.accounts.homeProfileId(runId)
    if (!home || !originOf(origin)) return false
    return this.grants.activeFor(runId, home, this.now()).some(g => g.target.profileId === profileId && anySiteCovers(g.sites, origin))
  }

  /** D-facts helper: what a typed value flowing to (toOrigin, toProfileId) means across accounts. */
  checkFlow(runId: string, value: string, toOrigin: string, toProfileId: ProfileId): FlowResult {
    return checkCrossAccountFlow({ guard: this.deps.guard, grants: this.grants, runId, value, toOrigin, toProfileId })
  }

  flowFacts = flowFacts

  /**
   * R calls this with the RAW text of every read/snapshot of a tab (before enveloping). A positive sighting of the acting
   * account ("Google Account: Name (email)", "Signed in as ...", `authuser`) is remembered for `accountFactsHook`.
   * A page can fake its banner; this is a guard against honest mistakes (see multi-account.ts).
   */
  notePageRead(runId: string, tabId: string, url: string | undefined, rawText: string): void {
    const key = `${runId}|${tabId}`
    const first = detectActingAccount({ axText: rawText, url })
    const found = (d: DetectedAccount) => !!accountIdentity(d) || d.authuser !== undefined
    if (found(first)) this.recordPage(key, first, url)
    // the tab title is a second, free signal (Gmail: "Inbox - jane@gmail.com - Gmail"); the tab record also says which profile the page belongs to
    void this.deps.host.getTab(tabId).then(
      tab => {
        if (!tab) return
        let seen = first
        if (!accountIdentity(seen) && tab.title) {
          const byTitle = detectActingAccount({ axText: rawText, url: url ?? tab.url, title: tab.title })
          if (accountIdentity(byTitle)) {
            seen = byTitle
            this.recordPage(key, byTitle, url ?? tab.url)
          }
        }
        const origin = originOf(url ?? tab.url) ?? originOf(tab.url)
        const rec = this.pageAccounts.get(key)
        if (rec && !rec.origin && origin) rec.origin = origin
        if (seen.email && origin) this.multiAccount.observe(tab.profileId, origin, seen.email)
        if (!accountIdentity(seen)) return
        this.noteMismatch(runId, tabId, tab.profileId)
      },
      () => undefined,
    )
  }

  private recordPage(key: string, d: DetectedAccount, url: string | undefined): void {
    const origin = originOf(url ?? '') ?? undefined
    this.pageAccounts.set(key, { ...d, ...(origin ? { origin } : {}) })
    if (d.email && d.name) this.accountNames.set(d.email.toLowerCase(), d.name)
  }

  /** PRO-2: a short label for the account a page showed (masked address, `@handle`, or the display name). Never the full address. */
  private labelOfPage(d: DetectedAccount): string | undefined {
    if (d.email) return maskEmail(d.email) ?? undefined
    if (d.handle) return `@${d.handle}`
    if (d.name) return sanitizeName(d.name, '')
    return undefined
  }

  /** Accounts of a profile that are KNOWN (declared on the profile or seen signed in on its pages), with the display name a page showed for them. */
  private knownAccounts(profileId: ProfileId): Array<{ email: string; name?: string }> {
    return this.accounts.emailsOf(profileId).map(email => ({ email, ...(this.accountNames.get(email) ? { name: this.accountNames.get(email)! } : {}) }))
  }

  /** The family of service a site belongs to (google, microsoft ...), from its origin; undefined = not a known one. */
  private hostFamOf(origin: string | undefined): string | undefined {
    try {
      return serviceFamilyOfHost(origin ? new URL(origin).hostname : undefined)
    } catch {
      return undefined
    }
  }

  /** The addresses the person's own words name as THE ACCOUNT, left out where the comparison means nothing (a Gmail address is not "the wrong account" on a GitHub page). */
  private namedComparable(runId: string, profileId: ProfileId, hostFam: string | undefined, strict = false): string[] {
    const msgs = this.deps.userMessages?.(runId) ?? []
    const named = [...new Set([...namedAccountEmails(msgs, strict), ...namedKnownAccounts(msgs, this.knownAccounts(profileId))])]
    return named.filter(e => {
      const fam = serviceFamilyOfEmail(e)
      return !(fam && hostFam && fam !== hostFam)
    })
  }

  /** FIX-4: an account the person named by words only ("my second account"), unless the word is the NAME OF A PROFILE ("my Work inbox"): that one is resolved by the profile and its grant, not by the page. */
  private phraseNamed(runId: string): string | undefined {
    const phrase = namedAccountPhrase(this.deps.userMessages?.(runId) ?? [])
    if (!phrase) return undefined
    const word = phrase.split(' ')[0]!
    return this.accounts.listable().some(p => p.name.trim().toLowerCase() === word) ? undefined : phrase
  }

  /** FIX-4: is there an account to compare the page with on this site? The one the request names, or this profile's own where it is the same kind of account as the site. */
  expectsAccount(runId: string, profileId: ProfileId, url?: string): boolean {
    const hostFam = this.hostFamOf(originOf(url ?? '') ?? undefined)
    // strict: a live read (and a question about an account that cannot be read) only ever follows an explicit naming, never "the email sam@x" of a form task
    if (this.namedComparable(runId, profileId, hostFam, true).length > 0 || this.phraseNamed(runId)) return true
    const declared = this.accounts.info(profileId)?.email?.trim().toLowerCase()
    const fam = declared ? serviceFamilyOfEmail(declared) : undefined
    return !!(fam && hostFam && fam === hostFam)
  }

  /**
   * FIX-4: R reads the page's own account signals (header, account button, title, address) right before an action when `expectsAccount`, so the comparison
   * never depends on whether an earlier snapshot happened to show the account. `signals` undefined = the read failed: the account is then unread, and an
   * account the request named is asked about (never assumed to be the right one).
   */
  noteLive(runId: string, tabId: string, url: string | undefined, signals: { text?: string; title?: string; url?: string } | undefined): void {
    const key = `${runId}|${tabId}`
    const at = signals?.url ?? url
    const origin = originOf(at ?? '') ?? undefined
    if (signals) {
      const found = (d: DetectedAccount) => !!accountIdentity(d) || d.authuser !== undefined
      const seen = detectActingAccount({ axText: signals.text ?? '', ...(at ? { url: at } : {}), ...(signals.title ? { title: signals.title } : {}) })
      if (found(seen)) this.recordPage(key, seen, at)
    }
    if (origin) this.liveChecked.set(key, origin)
    const rec = this.pageAccounts.get(key)
    if (rec && !rec.origin && origin) rec.origin = origin
    if (rec?.email && origin) {
      void this.deps.host.getTab(tabId).then(tab => {
        if (!tab) return
        this.multiAccount.observe(tab.profileId, origin, rec.email!)
        this.noteMismatch(runId, tabId, tab.profileId)
      }, () => undefined)
    }
  }

  /** FIX-4: the request names an account that could be compared here, a live read of this tab (at this site) showed no account, so the page's account is UNREAD. Masked. */
  private unreadOf(runId: string, tabId: string, profileId: ProfileId, url: string | undefined, known: boolean): { askedFor: string } | undefined {
    const checked = this.liveChecked.get(`${runId}|${tabId}`)
    if (!checked) return undefined
    const origin = originOf(url ?? '') ?? checked
    if (checked !== origin) return undefined
    const named = this.namedComparable(runId, profileId, this.hostFamOf(origin), true)
    if (!named.length) {
      // an account named by words only ("my second account"): the page cannot be compared with it, whatever it shows
      const phrase = this.phraseNamed(runId)
      return phrase ? { askedFor: `your ${phrase}` } : undefined
    }
    if (known) return undefined
    const e = named[0]!
    return { askedFor: /[^ -~]/.test(e) ? maskEmailsApart(e, e)[0] : (maskEmail(e) ?? e) }
  }

  /**
   * PRO-2: the page of this tab is signed in as an account OTHER than the one the person named ("use bob@x", "my randomdude account", the
   * profile's own account when it can be compared on this site). Comparison only happens where it is meaningful: a Gmail address is not
   * "the wrong account" on a GitHub page, and an unknown acting account (no marker on the page) is never compared. Returns masked addresses.
   */
  private mismatchOf(runId: string, profileId: ProfileId, seen: DetectedAccount & { origin?: string }): { signedInAs: string; askedFor: string } | undefined {
    const acting = seen.email?.toLowerCase()
    if (!acting) return undefined
    const hostFam = this.hostFamOf(seen.origin)
    const comparable = this.namedComparable(runId, profileId, hostFam)
    // the two addresses are shown so the person can TELL THEM APART (same first letters, look-alike letters): see maskEmailsApart
    const apart = (other: string): { signedInAs: string; askedFor: string } => {
      const [signedInAs, askedFor] = maskEmailsApart(acting, other)
      return { signedInAs, askedFor }
    }
    if (comparable.length) return comparable.includes(acting) ? undefined : apart(comparable[0]!)
    // nothing named in the request: the profile's own account, where it is the same kind of account as the page's site
    const declared = this.accounts.info(profileId)?.email?.trim().toLowerCase()
    if (declared && declared !== acting) {
      const fam = serviceFamilyOfEmail(declared)
      if (fam && hostFam && fam === hostFam) return apart(declared)
    }
    return undefined
  }

  /** Tells the person once, in the chat, that a page they asked Acira to use is signed in as a different account (reads are not blocked: nothing is changed by reading). */
  private noteMismatch(runId: string, tabId: string, profileId: ProfileId): void {
    const seen = this.pageAccounts.get(`${runId}|${tabId}`)
    if (!seen) return
    const m = this.mismatchOf(runId, profileId, seen)
    if (!m) return
    const once = `${runId}|${tabId}|${m.signedInAs}|${m.askedFor}`
    if (this.mismatchNoticed.has(once)) return
    this.mismatchNoticed.add(once)
    this.deps.emit({ type: 'notice', runId, level: 'warn', tpl: 'profile.account_mismatch', values: { signedInAs: m.signedInAs, askedFor: m.askedFor } })
  }

  /**
   * Wraps A's observation tools (`snapshot`, `read`, `diff`) so every raw result feeds `notePageRead`. Compose it where the
   * tool list is built: `[...svc.observeTools(createBrowserTools()), ...svc.tools]`. Results pass through untouched.
   */
  observeTools(tools: readonly AciraTool[]): AciraTool[] {
    return tools.map(t => {
      if (t.name !== 'snapshot' && t.name !== 'read' && t.name !== 'diff') return t
      return {
        ...t,
        run: async (ctx, args, facts) => {
          const r = await t.run(ctx, args, facts)
          try {
            if (r.ok && facts.tabId) {
              const d = r.data as { text?: unknown; url?: unknown } | string | undefined
              const text = typeof d === 'string' ? d : typeof d?.text === 'string' ? d.text : ''
              if (text) this.notePageRead(ctx.runId, facts.tabId, typeof (d as { url?: unknown })?.url === 'string' ? ((d as { url: string }).url) : facts.url, text)
            }
          } catch {
            /* observation must never break a tool */
          }
          return r
        },
      } as AciraTool
    })
  }

  /**
   * R's `RuntimeDeps.accountFacts`: the account a tab's page is acting as (undefined until a page read showed it, or after the tab moved to another
   * site). PRO-2: `acting` labels every step and approval card (masked, from the page, never from the model); `mismatch` makes R ask the person
   * (locked, one answer) before a WRITE when the page is signed in as another account than the one named; `wrongAccount` stays false here because
   * that decision is now the question, not the old quarantine floor that blocked it (a recipient's address used to trip it).
   */
  readonly accountFactsHook = (i: { runId: string; tabId: string; profileId: ProfileId; url?: string }): { hash?: string; wrongAccount: boolean; acting?: string; shared?: boolean; mismatch?: { signedInAs: string; askedFor: string }; unread?: { askedFor: string } } | undefined => {
    const seen = this.pageAccounts.get(`${i.runId}|${i.tabId}`)
    // the tab moved on to another site since the page showed its account: what we saw says nothing about the new page
    const nowOrigin = i.url ? originOf(i.url) : undefined
    const stale = !seen || (!!nowOrigin && !!seen.origin && nowOrigin !== seen.origin)
    // FIX-4: a live read of this page's own signals showed no account while the request names one (or names one by words only): R asks, locked, once; the account is never assumed to be the right one
    const unread = this.unreadOf(i.runId, i.tabId, i.profileId, i.url, !stale && !!accountIdentity(seen!))
    if (stale || !seen) return unread ? { wrongAccount: false, unread } : undefined
    const id = accountIdentity(seen)
    // W-GAPS-C (3.4): a page that exposes only an account INDEX (Google /u/1, ?authuser=1) names no address to compare with, so nothing is asked; but a non-default account is a fact the card states ("Account 2"),
    // read from the page's own address, never guessed. The default account (/u/0) says nothing.
    if (!id) {
      const index = seen.authuser !== undefined && seen.authuser >= 1 ? { acting: `Account ${seen.authuser + 1}` } : {}
      return unread || index.acting ? { wrongAccount: false, ...index, ...(unread ? { unread } : {}) } : undefined
    }
    const acting = this.labelOfPage(seen)
    const shared = !!(seen.email && seen.origin && this.multiAccount.hasMultipleAccounts(i.profileId, seen.origin))
    const mismatch = this.mismatchOf(i.runId, i.profileId, seen)
    return { hash: hashAccount(id), wrongAccount: false, ...(acting ? { acting } : {}), ...(shared ? { shared: true } : {}), ...(mismatch ? { mismatch } : {}), ...(unread ? { unread } : {}) }
  }

  /** D-facts helper: acting account + wrong_account from the page's AX text/URL and the user's messages. */
  accountFactsFor(runId: string, page: { axText?: string; url?: string; profileId?: ProfileId }): AccountFacts {
    const facts = accountFacts({ axText: page.axText, url: page.url, userMessages: this.deps.userMessages?.(runId) ?? [] })
    if (page.profileId && page.url && facts.acting_account_email) this.multiAccount.observe(page.profileId, originOf(page.url) ?? '', facts.acting_account_email)
    return facts
  }

  // ---- consent cards ---------------------------------------------------------------------------------------

  /**
   * Raises a consent card and waits for the user. Never grants by itself. Identical `not_granted` for "no such account"
   * and "user said no" so a model cannot probe which profiles exist.
   */
  async requestAccess(
    runId: string,
    req: { accountHint: string; sites: string[]; ops: GrantOp[]; reason?: string; /** The pre-flight: account AND sites come from the person's own words / own open tabs. */ fromUserWords?: boolean },
    signal: AbortSignal,
    workerId = 'root',
  ): Promise<AccessOutcome> {
    if (this.deps.isSuspicious?.(runId)) {
      // a page tried to instruct the assistant: no card at all (the card itself would be the attack), but the person is told once, in the chat, why and what they can do
      if (!this.unavailableNoticed.has(runId)) {
        this.unavailableNoticed.add(runId)
        this.deps.emit({ type: 'notice', runId, level: 'warn', tpl: 'notice.account_unavailable', values: {} })
      }
      return { granted: false, reason: 'blocked' }
    }
    const count = (this.requestCounts.get(runId) ?? 0) + 1
    this.requestCounts.set(runId, count)
    if (count > GRANT_LIMITS.maxRequestsPerRun) return { granted: false, reason: 'limit' }
    const home = this.accounts.homeProfileId(runId)
    if (!home) return { granted: false, reason: 'not_granted' }
    await this.accounts.refresh()
    const sites = [...new Set(req.sites.map(s => normalizeSite(s)).filter((s): s is string => !!s))]
    if (!sites.length) return { granted: false, reason: 'not_granted' }
    let candidate = this.accounts.findCandidate(runId, req.accountHint)
    if (!candidate) {
      // Account onboarding: only when the USER named an email no profile holds, and the model passed that email as the hint.
      const email = this.deps.profileAdmin
        ? offerableEmail(req.accountHint, this.deps.userMessages?.(runId) ?? [], this.accounts.listable().flatMap(p => this.accounts.emailsOf(p.profileId)))
        : undefined
      if (!email) return { granted: false, reason: 'not_granted' }
      const added = await this.offerAddAccount(runId, workerId, { email, sites }, signal)
      if (!added) return { granted: false, reason: 'not_granted' }
      candidate = this.accounts.info(added.profileId)
      if (!candidate) return { granted: false, reason: 'not_granted' }
    }
    const target = this.accounts.refFor(runId, candidate.profileId)
    const homeRef = this.accounts.homeRef(runId)
    if (!target || !homeRef) return { granted: false, reason: 'not_granted' }
    const ops = normalizeOps(req.ops.length ? req.ops : ['read'])

    // Already covered by a live grant: no new card.
    const existing = this.grants
      .activeFor(runId, home, this.now())
      .find(g => g.target.profileId === target.profileId && sites.every(s => siteSubsumed(g.sites, s)) && ops.every(o => g.ops.includes(o)))
    if (existing) {
      // XP-3: a call a live grant already covers is not a new card and must not use up the run's card allowance
      this.requestCounts.set(runId, Math.max(0, count - 1))
      return { granted: true, ref: target, grant: existing }
    }

    const requestId = `grq-${this.newId()}`
    const request: GrantRequest = {
      requestId,
      runId,
      target,
      sites,
      ops,
      flows: [],
      inUserRequest: req.fromUserWords === true ? true : this.inUserRequest(runId, candidate.name, candidate.email, req.accountHint, sites),
      source: 'agent',
    }
    const requestedBy = this.requesterOf(runId)
    const view: PendingGrantView = {
      request,
      home: homeRef,
      targetEmail: candidate.email,
      homeEmail: this.accounts.info(home)?.email,
      ...(requestedBy ? { requestedBy } : {}),
      createdAt: this.now(),
    }
    return new Promise<AccessOutcome>(resolve => {
      const entry: PendingRequest = { view, resolve }
      const finish = (o: AccessOutcome, outcome: 'cancelled' | 'timeout') => {
        if (!this.pending.delete(requestId)) return
        if (entry.timer) clearTimeout(entry.timer)
        signal.removeEventListener('abort', onAbort)
        this.closeNotice(runId, requestId, outcome)
        resolve(o)
      }
      const onAbort = () => finish({ granted: false, reason: 'not_granted' }, 'cancelled')
      entry.cleanup = () => signal.removeEventListener('abort', onAbort)
      if (signal.aborted) return resolve({ granted: false, reason: 'not_granted' })
      signal.addEventListener('abort', onAbort, { once: true })
      const waitMs = this.deps.requestTimeoutMs ?? GRANT_LIMITS.requestTimeoutMs
      entry.timer = setTimeout(() => {
        const unanswered = this.pending.has(requestId)
        finish({ granted: false, reason: 'not_granted' }, 'timeout')
        if (unanswered) this.expired(runId, waitMs)
      }, waitMs)
      ;(entry.timer as { unref?: () => void }).unref?.()
      this.pending.set(requestId, entry)
      this.deps.emit({ type: 'grant.requested', runId, request })
    })
  }

  /**
   * The user's answer from the consent card (F's `grants.answer` IPC). `ctx.senderIsPanel` is set by F's bridge after
   * ITS sender/nonce check; anything else is refused here too. First answer wins.
   */
  answerGrant(requestId: string, edits: GrantEdits | undefined, allow: boolean, ctx: GrantAnswerContext): GrantAnswerResult | Promise<GrantAnswerResult> {
    if (!ctx || ctx.senderIsPanel !== true) return { ok: false, code: 'untrusted_sender', message: 'Only the Acira panel can answer this.' }
    // Commands from Settings ride the same trusted channel (no new IPC name): `add-account` and `standing-grant`.
    if (requestId === 'add-account') return this.addAccountStandalone(edits, allow)
    if (requestId === 'standing-grant') return this.createStandingGrant(edits, allow)
    const offer = this.offers.get(requestId)
    if (offer) return this.answerOffer(offer, requestId, edits, allow)
    const entry = this.pending.get(requestId)
    if (!entry) {
      return this.answered.has(requestId)
        ? { ok: false, code: 'already_answered', message: 'This request was already answered.' }
        : { ok: false, code: 'unknown_request', message: 'That request is not waiting for an answer.' }
    }
    const { request, home } = entry.view
    if (!allow) {
      this.settle(entry, requestId, { granted: false, reason: 'not_granted' })
      this.closeNotice(request.runId, requestId, 'denied')
      return { ok: true, decision: 'denied' }
    }
    if (this.accounts.isRestricted(request.target.profileId)) return { ok: false, code: 'restricted_profile', message: 'That profile cannot be used.' }
    const e = edits ?? {}
    try {
      const flows = [...(e.flows ?? [])]
      if (e.flowTargetToHome) flows.push({ from: request.target.profileId, to: home.profileId, sites: [] })
      if (e.flowHomeToTarget) flows.push({ from: home.profileId, to: request.target.profileId, sites: [] })
      // The card shows each site as a host (`mail.example:8080`) and posts those strings back: a site the person did NOT change keeps the exact origin of
      // the request (scheme included). Turning `http://localhost:3000` into `https://localhost:3000` made a granted http site unreachable for the grant.
      const sitesIn = e.sites ? e.sites.map(s => request.sites.find(rs => displaySite(rs).toLowerCase() === String(s).trim().toLowerCase()) ?? s) : request.sites
      const grant = this.grants.create({
        home,
        target: request.target,
        sites: sitesIn,
        ops: e.ops ?? request.ops,
        flows,
        // NEW-D: a run the person did not start themselves (delegated external agent, schedule) can only ever use a task grant: a saved grant
        // made from its card would be unusable by it and would sit there for the person's next chat run instead. The card offers one option.
        expiry: entry.view.requestedBy ? 'task' : (e.expiry ?? 'task'),
        runId: request.runId,
        maxTabs: e.maxTabs,
      })
      this.settle(entry, requestId, { granted: true, ref: request.target, grant })
      this.deps.emit({ type: 'grant.changed', runId: request.runId, grant, change: 'created' })
      return { ok: true, decision: 'allowed', grant }
    } catch (err) {
      if (err instanceof GrantError) return { ok: false, code: err.code === 'restricted_profile' ? 'restricted_profile' : 'invalid_edits', message: err.message }
      return { ok: false, code: 'invalid_edits', message: 'The answer could not be applied.' }
    }
  }

  /** NEW-D: who is behind this run when it is not the person's own chat (the card says "<agent> asks"). */
  private requesterOf(runId: string): PendingGrantView['requestedBy'] | undefined {
    let p: Principal | undefined
    try {
      p = this.deps.principalOf?.(runId)
    } catch {
      p = undefined
    }
    if (!p || p.kind === 'agent') return undefined
    if (p.kind === 'mcp') return { kind: 'mcp', client: sanitizeName(p.client, 'An outside agent') }
    return { kind: 'schedule', scheduleId: String(p.scheduleId).slice(0, 80) }
  }

  pendingViews(runId?: string): PendingGrantView[] {
    return [...this.pending.values(), ...this.offers.values()].map(p => p.view).filter(v => !runId || v.request.runId === runId)
  }

  /**
   * `grants.list` IPC (trusted panel): pending cards, every grant with its state, the profiles that may be granted
   * (never private/Tor/secured) and the places where two accounts share one profile's cookie jar.
   */
  async listForPanel(): Promise<PanelListing> {
    try {
      await this.accounts.refresh()
    } catch {
      /* the last known profile list is better than none */
    }
    await this.refreshDetectedFromTabs()
    const now = this.now()
    let active: ProfileId | undefined
    try {
      active = await this.deps.host.activeProfileId()
    } catch {
      active = undefined
    }
    return {
      pending: this.pendingViews(),
      grants: this.grants.list().map(g => ({ grant: g, state: this.grants.stateOf(g, now) })),
      profiles: this.accounts.listable().map(p => ({
        profileId: p.profileId,
        name: sanitizeName(p.name),
        ...(p.color ? { color: p.color } : {}),
        ...(p.email ? { email: p.email, emailMasked: maskEmail(p.email) } : {}),
        ...(this.accounts.emailsOf(p.profileId).filter(e => e !== (p.email ?? '').toLowerCase()).length
          ? { detectedMasked: this.accounts.emailsOf(p.profileId).filter(e => e !== (p.email ?? '').toLowerCase()).map(e => maskEmail(e) ?? e) }
          : {}),
        isActive: p.profileId === active,
      })),
      multiAccount: this.multiAccount.multi().map(m => ({ ...m, profileName: sanitizeName(this.accounts.info(m.profileId)?.name, 'Profile'), accounts: m.accounts.map(e => maskEmail(e) ?? e) })),
      audit: this.grantAudit().slice(-200),
    }
  }

  // ---- account onboarding ------------------------------------------------------------------------------------

  /**
   * The user named an account no profile holds. Raises an add-account card (a `grant.requested` whose target is a
   * placeholder: the panel recognises `NEW_ACCOUNT_PREFIX`) and waits. The answer creates the profile, opens its
   * sign-in page for the user, waits for Hand back and resolves with the new profile; the caller then raises the usual
   * grant card. Null on any other outcome.
   */
  private offerAddAccount(runId: string, workerId: string, o: { email: string; sites: string[] }, signal: AbortSignal): Promise<{ profileId: ProfileId } | null> {
    const homeRef = this.accounts.homeRef(runId)
    const home = this.accounts.homeProfileId(runId)
    if (!homeRef || !home) return Promise.resolve(null)
    const requestId = `grq-${this.newId()}`
    const candidates = this.accounts
      .listable()
      .filter(p => p.profileId !== home)
      .map(p => ({ profileId: p.profileId, name: sanitizeName(p.name), ...(maskEmail(p.email) ? { emailMasked: maskEmail(p.email) } : {}) }))
    const offer = { email: o.email, suggestedName: suggestProfileName(o.email), signInHost: new URL(signInUrlFor(o.email, o.sites)).host, candidates, sites: o.sites, workerId, signal }
    const request: GrantRequest = {
      requestId,
      runId,
      target: { profileId: NEW_ACCOUNT_PREFIX + requestId, label: '?', name: maskEmail(o.email) ?? 'New account', ...(maskEmail(o.email) ? { emailMasked: maskEmail(o.email) } : {}), home: false },
      sites: o.sites,
      ops: ['read'],
      flows: [],
      inUserRequest: true,
      source: 'proposal',
    }
    const view: PendingGrantView = { request, home: homeRef, homeEmail: this.accounts.info(home)?.email, addAccount: { email: offer.email, suggestedName: offer.suggestedName, signInHost: offer.signInHost, candidates }, createdAt: this.now() }
    return new Promise(resolve => {
      const entry: OfferEntry = { view, offer, resolve, working: false, cancelled: false }
      const onAbort = () => {
        entry.cancelled = true
        if (!entry.working) this.finishOffer(entry, null, 'cancelled')
      }
      entry.cleanup = () => signal.removeEventListener('abort', onAbort)
      if (signal.aborted) return resolve(null)
      signal.addEventListener('abort', onAbort, { once: true })
      const waitMs = this.deps.requestTimeoutMs ?? GRANT_LIMITS.requestTimeoutMs
      entry.timer = setTimeout(() => {
        // a card the person was already working through (creating the profile, signing in) was answered: only the offer ends
        const unanswered = !entry.working
        this.finishOffer(entry, null, 'timeout')
        if (unanswered) this.expired(runId, waitMs)
      }, waitMs)
      ;(entry.timer as { unref?: () => void }).unref?.()
      this.offers.set(requestId, entry)
      this.deps.emit({ type: 'grant.requested', runId, request })
    })
  }

  /** S2 (NG-6): tell R the request expired unanswered (R stops the task; a hook failure never breaks the service). */
  private expired(runId: string, waitedMs: number): void {
    try {
      this.deps.onRequestExpired?.(runId, waitedMs)
    } catch (error) {
      this.deps.onError?.('profiles.requestExpired', error)
    }
  }

  private finishOffer(entry: OfferEntry, result: { profileId: ProfileId } | null, outcome: string): void {
    const requestId = entry.view.request.requestId
    if (!this.offers.delete(requestId)) return
    this.answered.add(requestId)
    if (entry.timer) clearTimeout(entry.timer)
    entry.cleanup?.()
    this.closeNotice(entry.view.request.runId, requestId, outcome)
    entry.resolve(result)
  }

  private offerStep(entry: OfferEntry, step: 'creating' | 'sign_in'): void {
    this.deps.emit({ type: 'notice', runId: entry.view.request.runId, level: 'info', tpl: 'profile.add_account_step', values: { requestId: entry.view.request.requestId, step } })
  }

  private answerOffer(entry: OfferEntry, requestId: string, edits: GrantEdits | undefined, allow: boolean): GrantAnswerResult {
    if (entry.working) return { ok: false, code: 'already_answered', message: 'This request was already answered.' }
    if (!allow) {
      this.finishOffer(entry, null, 'denied')
      return { ok: true, decision: 'denied' }
    }
    const e = edits ?? {}
    if (e.useProfileId) {
      const pick = entry.offer.candidates.find(c => c.profileId === e.useProfileId)
      if (!pick || this.accounts.isRestricted(pick.profileId)) return { ok: false, code: 'invalid_edits', message: 'That profile cannot be used.' }
      this.finishOffer(entry, { profileId: pick.profileId }, 'existing')
      return { ok: true, decision: 'allowed' }
    }
    const admin = this.deps.profileAdmin
    if (!admin) return { ok: false, code: 'unavailable', message: 'Adding a profile is not available in this build.' }
    const name = sanitizeName(e.profileName, entry.offer.suggestedName)
    entry.working = true
    if (entry.timer) clearTimeout(entry.timer)
    void this.completeAddAccount(entry, admin, name)
    return { ok: true, decision: 'allowed' }
  }

  private async completeAddAccount(entry: OfferEntry, admin: ProfileAdminPort, name: string): Promise<void> {
    const { offer } = entry
    const runId = entry.view.request.runId
    const requestId = entry.view.request.requestId
    const fail = (reason: string) => {
      this.deps.emit({ type: 'notice', runId, level: 'warn', tpl: 'profile.add_account_failed', values: { requestId, reason } })
      this.finishOffer(entry, null, 'failed')
    }
    try {
      this.offerStep(entry, 'creating')
      const created = await admin.createProfile({ name, email: offer.email })
      await this.accounts.refresh()
      const info = this.accounts.info(created.profileId)
      if (!info) return fail('profile_gone')
      if (entry.cancelled) return this.finishOffer(entry, null, 'cancelled')
      this.offerStep(entry, 'sign_in')
      const previous = await this.deps.host.activeTab().catch(() => undefined)
      const tab = await this.deps.host.openTab({ url: signInUrlFor(offer.email, offer.sites), profileId: info.profileId, background: false })
      if (tab.profileId !== info.profileId) {
        await this.deps.host.closeTab(tab.tabId).catch(() => undefined)
        return fail('wrong_profile')
      }
      let outcome: 'handed_back' | 'cancelled' | 'timed_out' = 'handed_back'
      if (this.deps.requestSignIn) outcome = await this.deps.requestSignIn({ runId, workerId: offer.workerId, tabId: tab.tabId, signal: offer.signal })
      if (previous) await this.deps.host.activateTab(previous.tabId).catch(() => undefined)
      // a sign-in nobody finished in time counts as not done, like a cancelled one. SECFIX1: 'handed_back' already carries the evidence (see SignInFn): the account is recorded as added only after it, never because a page changed
      if (outcome !== 'handed_back' || entry.cancelled) return this.finishOffer(entry, null, 'cancelled')
      this.finishOffer(entry, { profileId: info.profileId }, 'added')
    } catch {
      fail('error')
    }
  }

  /** Settings > Account access > "Add an account": the same creation + sign-in page, without a run, takeover or grant. */
  private async addAccountStandalone(edits: GrantEdits | undefined, allow: boolean): Promise<GrantAnswerResult> {
    if (!allow) return { ok: true, decision: 'denied' }
    const admin = this.deps.profileAdmin
    if (!admin) return { ok: false, code: 'unavailable', message: 'Adding a profile is not available in this build.' }
    const email = edits?.addAccount?.email?.trim().toLowerCase()
    if (!isValidEmail(email)) return { ok: false, code: 'invalid_account', message: 'Enter the email of the account.' }
    await this.accounts.refresh()
    const existing = this.accounts.profileWithEmail(email ?? '')
    if (existing) {
      // PRO-1: also when the account is only SEEN signed in there (the profile record has no e-mail): warn before making a duplicate
      return { ok: false, code: 'exists', message: `This account is already signed in in the profile "${sanitizeName(existing.name)}". Use that profile instead of adding another.` }
    }
    try {
      const created = await admin.createProfile({ name: sanitizeName(edits?.addAccount?.name, suggestProfileName(email)), email })
      await this.accounts.refresh()
      const info = this.accounts.info(created.profileId)
      if (!info) return { ok: false, code: 'profile_gone', message: 'The profile could not be created.' }
      const tab = await this.deps.host.openTab({ url: signInUrlFor(email), profileId: info.profileId, background: false })
      if (tab.profileId !== info.profileId) await this.deps.host.closeTab(tab.tabId).catch(() => undefined)
      return { ok: true, decision: 'allowed' }
    } catch {
      return { ok: false, code: 'unavailable', message: 'The profile could not be created.' }
    }
  }

  /** Settings > Account access > "Standing access": a saved grant (1 h or 24 h, never forever) between two profiles. */
  private createStandingGrant(edits: GrantEdits | undefined, allow: boolean): GrantAnswerResult {
    if (!allow) return { ok: true, decision: 'denied' }
    const s: StandingGrantInput | undefined = edits?.standing
    if (!s || (s.expiry !== '1h' && s.expiry !== '24h' && s.expiry !== 'schedule')) return { ok: false, code: 'invalid_edits', message: 'Standing access lasts 1 hour, 24 hours, or belongs to one schedule (up to 30 days).' }
    if (this.accounts.isRestricted(s.homeProfileId) || this.accounts.isRestricted(s.targetProfileId)) return { ok: false, code: 'restricted_profile', message: 'That profile cannot be used.' }
    const home = this.accounts.snapshotRef(s.homeProfileId, 'A', true)
    const target = this.accounts.snapshotRef(s.targetProfileId, 'B', false)
    if (!home || !target) return { ok: false, code: 'profile_gone', message: 'That profile is not available.' }
    try {
      const flows = []
      if (s.flowTargetToHome) flows.push({ from: target.profileId, to: home.profileId, sites: [] as string[] })
      if (s.flowHomeToTarget) flows.push({ from: home.profileId, to: target.profileId, sites: [] as string[] })
      const grant = this.grants.create({ home, target, sites: s.sites, ops: s.ops, flows, expiry: s.expiry, maxTabs: s.maxTabs, ...(s.scheduleId ? { scheduleId: s.scheduleId } : {}), ...(s.days !== undefined ? { days: s.days } : {}) })
      return { ok: true, decision: 'allowed', grant }
    } catch (err) {
      if (err instanceof GrantError) return { ok: false, code: err.code === 'restricted_profile' ? 'restricted_profile' : 'invalid_edits', message: err.message }
      return { ok: false, code: 'invalid_edits', message: 'The grant could not be created.' }
    }
  }

  /**
   * `grants.revoke` IPC (sender checked by F). Instant. With `deleteRecordings` (the person's choice) the replay frames taken in the
   * revoked account are deleted too (XP-10): B's private screenshots otherwise live as long as A's retention.
   */
  revokeGrant(grantId: string, opts: { deleteRecordings?: boolean } = {}): boolean {
    const g = this.grants.get(grantId)
    if (!g) return false
    this.grants.revoke(grantId)
    if (opts.deleteRecordings === true) {
      try {
        this.deps.purgeAccountFrames?.({ profileId: g.target.profileId, ...(g.scope === 'task' && g.runId ? { runId: g.runId } : {}) })
      } catch (error) {
        this.deps.onError?.('profiles.purge_frames', error)
      }
    }
    return true
  }

  // ---- tabs and workers ------------------------------------------------------------------------------------

  /** ToolContext-free helper for R: aborted when the grant behind a B tab is revoked or expires. */
  signalForTab(tabId: string): AbortSignal | undefined {
    const c = this.claims.get(tabId)
    return c ? this.grants.signalFor(c.grantId) : undefined
  }

  /** Worker binding for `run_parallel({account})`. Undefined = account_not_granted. */
  bindWorker(runId: string, workerId: string, label: string): WorkerBinding | undefined {
    const acc = this.resolveAccount(runId, label)
    if (!acc) return undefined
    const binding: WorkerBinding = { runId, workerId, profileId: acc.ref.profileId, ...(acc.grant ? { grantId: acc.grant.id } : {}) }
    this.workers.set(workerId, binding)
    if (acc.grant) this.grants.markUsed(acc.grant.id, runId)
    return binding
  }

  /** null = allowed; otherwise the error to return. A worker may only use the profile (and grant) it was bound to. */
  workerMayUse(workerId: string, tabProfileId: ProfileId): ToolErr | null {
    const b = this.workers.get(workerId)
    if (!b) return null // unbound workers are the run's lead agent; the dispatcher's profile check still applies
    if (b.profileId !== tabProfileId) return NOT_GRANTED_ERR()
    if (b.grantId && !this.grants.isLive(b.grantId, this.now())) {
      return { ok: false, delivery: 'not_sent', code: 'grant_revoked', message: 'Your access to that account ended.', retryable: false }
    }
    return null
  }

  /** Closes one tab opened in another profile and forgets its claim. Safe to call twice. */
  async releaseClaim(tabId: string, runId?: string): Promise<void> {
    const c = this.claims.remove(tabId)
    if (!c) return
    try {
      await this.deps.host.releaseAgentTab(tabId)
    } catch {
      /* the tab may be gone already */
    }
    try {
      await this.deps.host.closeTab(tabId)
    } catch {
      /* ditto */
    }
    this.deps.emit({ type: 'tab.released', runId: runId ?? c.runId, tabId })
  }

  // ---- tool plumbing (used by meta-tools.ts) -----------------------------------------------------------------

  notGrantedError(): ToolErr {
    return NOT_GRANTED_ERR()
  }

  /**
   * facts() for open_account_tab. An unresolvable label (unknown, ungranted, expired, revoked, restricted) throws the
   * one `account_not_granted` error BEFORE the gate: no policy evaluation, no quarantine, no approval card for an action
   * that cannot happen, and the same answer for every kind of "no". A granted label names the target profile so the
   * dispatcher evaluates the right account's rules.
   */
  /**
   * The address open_account_tab opens. A small model cannot guess the exact origin a grant is for (scheme AND port), so the URL may be
   * left out or be a path ("/inbox"): it then resolves against the account's granted site. A full address is used as given (and still has to
   * be inside the grant). Undefined when it cannot be resolved (no grant yet, or a wildcard grant with no path to anchor on).
   */
  resolveOpenUrl(runId: string, label: string, url?: string): string | undefined {
    const raw = (url ?? '').trim()
    if (/^https?:\/\//i.test(raw)) {
      // A small model guesses the scheme ("https://mail.example:8080" for a site the person allowed as "http://mail.example:8080"). The grant is for that exact
      // origin, so the address is opened on the GRANTED scheme (same host and port, same path); a site that is not granted stays exactly as given and is refused.
      const grant = this.resolveAccount(runId, label)?.grant
      try {
        const u = new URL(raw)
        const covered = !!grant && anySiteCovers(grant.sites, u.origin)
        const granted = grant?.sites.find(s => {
          if (s.includes('*')) return false
          try {
            const o = new URL(s)
            return o.host === u.host && o.protocol !== u.protocol
          } catch {
            return false
          }
        })
        // Never DOWN: an https address is not opened as clear-text http for a site that is not a local / development host (the person may not have noticed the grant was http);
        // correcting a guessed http up to a granted https is always fine.
        if (grant && !covered && granted && (new URL(granted).protocol === 'https:' || isLocalHostname(u.hostname))) {
          u.protocol = new URL(granted).protocol
          return u.toString()
        }
      } catch {
        /* an address that is not a URL is handled by the caller */
      }
      return raw
    }
    const site = this.resolveAccount(runId, label)?.grant?.sites.find(s => !s.includes('*'))
    if (!site) return raw || undefined
    if (!raw) return `${site}/`
    if (raw.startsWith('/')) return `${site}${raw}`
    return raw
  }

  openTabFacts(ctx: ToolContext, args: { account: string; url?: string }): ActionFacts {
    const acc = this.resolveAccount(ctx.runId, args.account)
    if (!acc) throw Object.assign(new Error(ACCOUNT_NOT_GRANTED_MESSAGE), { code: 'account_not_granted', retryable: false })
    const resolved = this.resolveOpenUrl(ctx.runId, args.account, args.url)
    if (!resolved) throw Object.assign(new Error('Say which page to open in that account (an address inside the sites the user allowed).'), { code: 'invalid_args', retryable: false })
    const origin = originOf(resolved) ?? undefined
    return {
      tool: 'open_account_tab',
      kind: 'tab_open',
      effect: 'write',
      url: resolved,
      destinationUrl: resolved,
      ...(origin ? { origin } : {}),
      profileId: acc.ref.profileId,
    }
  }

  // ---- internals ---------------------------------------------------------------------------------------------

  private settle(entry: PendingRequest, requestId: string, outcome: AccessOutcome): void {
    this.pending.delete(requestId)
    this.answered.add(requestId)
    if (entry.timer) clearTimeout(entry.timer)
    entry.cleanup?.()
    entry.resolve(outcome)
  }

  private cancelPending(runId: string, outcome: 'cancelled' | 'timeout'): void {
    for (const [id, p] of [...this.pending]) {
      if (p.view.request.runId !== runId) continue
      this.pending.delete(id)
      this.answered.add(id)
      if (p.timer) clearTimeout(p.timer)
      p.cleanup?.()
      this.closeNotice(runId, id, outcome)
      p.resolve({ granted: false, reason: 'not_granted' })
    }
    for (const entry of [...this.offers.values()]) {
      if (entry.view.request.runId !== runId) continue
      entry.cancelled = true
      // a profile already being created stays (the user's choice); the wait for sign-in ends through the run's signal
      if (!entry.working) this.finishOffer(entry, null, outcome)
    }
  }

  private closeNotice(runId: string, requestId: string, outcome: string): void {
    this.deps.emit({ type: 'notice', runId, level: 'info', tpl: 'profile.request_closed', values: { requestId, outcome } })
  }

  private inUserRequest(runId: string, name: string, email: string | undefined, hint: string, sites: string[], label?: string): boolean {
    const text = (this.deps.userMessages?.(runId) ?? []).join('\n').toLowerCase()
    if (!text) return false
    // XP-2: the person's ordinary wording counts (profile name/label, account e-mail, provider brand words like "gmail" / "outlook",
    // an e-mail address of the provider), not only the literal host. A genuinely unrequested account or site still fails both checks.
    const hintOk = accountNamedInText(text, { name, ...(email ? { email } : {}), ...(label ? { label } : {}) }, hint) || this.safeProvenance(runId, hint)
    const sitesOk = sites.every(s => {
      const host = displaySite(s).replace(/^\*\./, '')
      return siteNamedInText(text, host) || this.safeProvenance(runId, host)
    })
    return hintOk && sitesOk
  }

  private safeProvenance(runId: string, value: string): boolean {
    try {
      return this.deps.guard.provenance(runId, value)
    } catch {
      return false
    }
  }

  /** runId -> number of user messages already checked by the pre-flight (one check per message). */
  private readonly preflighted = new Map<string, number>()

  /**
   * Account PRE-FLIGHT (dogfood T11): the person's own message names another profile's account ("In my Work account ...", "my work gmail",
   * "randomdude@gmail.com inbox"). A small local model never called request_profile_access for it and asked the person to sign in instead, so
   * the grant card is raised HERE, deterministically, before the first model turn: provider brand / address / URL gives the site, the profile
   * name with an account cue (or its e-mail) names the account, read-only unless the message uses an action verb. The person answers the
   * card exactly as if the model had asked; the model then sees the account in its prompt (promptAccounts) and just uses open_account_tab.
   * Interactive chats only (a schedule or an external agent has no one to answer). The card counts for the system, not for the model's allowance.
   */
  async preflightAccounts(runId: string, opts: { interactive: boolean }): Promise<void> {
    if (!opts.interactive || this.deps.isSuspicious?.(runId)) return
    const msgs = this.deps.userMessages?.(runId) ?? []
    const last = msgs[msgs.length - 1]
    if (!last || this.preflighted.get(runId) === msgs.length) return
    this.preflighted.set(runId, msgs.length)
    const home = this.accounts.homeProfileId(runId)
    if (!home) return
    try {
      await this.accounts.refresh()
    } catch {
      /* the last known profile list is better than none */
    }
    const profiles = this.accounts
      .listable()
      .filter(p => p.profileId !== home)
      .map(p => ({ profileId: p.profileId, name: sanitizeName(p.name), emails: this.accounts.emailsOf(p.profileId) }))
    if (!profiles.length) return
    let tabs: Array<{ profileId: string; url: string; title?: string; visible?: boolean }> = []
    try {
      tabs = (await (this.deps.host as Partial<BrowserHost>).listTabs?.()) ?? []
    } catch {
      tabs = []
    }
    // What the person is after decides which of that profile's tabs is meant: "the invoice e-mail" is the mail tab, not whatever else the profile has open.
    const topic = /\b(e-?mails?|inbox|unread|messages?)\b/i.test(last)
      ? /mail|inbox|outlook|gmail|webmail|proton/i
      : /\b(calendar|meeting|agenda)\b/i.test(last)
        ? /calendar|agenda/i
        : /\b(drive|documents?|spreadsheet|files?)\b/i.test(last)
          ? /drive|docs|sheets|files|notion/i
          : null
    // No site in the person's words: the ONE site that profile is on for that topic, else the one it is on right now (its visible tab, else its newest), never every open tab.
    const openSites = (profileId: string): string[] => {
      const mine = tabs.filter(t => t.profileId === profileId && (originOf(t.url) ?? '').startsWith('http'))
      // A tab that failed to load (the browser titles the error page with the address itself) or an empty page says nothing about where the account is: a
      // left-over sign-in page that never loaded must not win over the inbox the person actually has open.
      const dead = (t: { url: string; title?: string }): boolean => {
        const title = (t.title ?? '').trim().toLowerCase()
        let host = ''
        try {
          host = new URL(t.url).host.toLowerCase()
        } catch {
          host = ''
        }
        return !title || title === host || title === t.url.toLowerCase() || title === `${host}${(() => { try { return new URL(t.url).pathname } catch { return '' } })()}`.toLowerCase()
      }
      const live = mine.filter(t => !dead(t))
      const topicalIn = (list: typeof mine) => (topic ? [...list].reverse().find(t => topic.test(t.url) || topic.test(t.title ?? '')) : undefined)
      const pick = topicalIn(live) ?? topicalIn(mine) ?? live.find(t => t.visible) ?? live[live.length - 1] ?? mine.find(t => t.visible) ?? mine[mine.length - 1]
      const origin = pick ? originOf(pick.url) : undefined
      return origin ? [origin] : []
    }
    for (const hit of detectNamedAccounts(last, profiles, openSites).slice(0, 2)) {
      if (!hit.sites.length) continue
      // already covered by a live grant: nothing to ask
      try {
        await this.requestAccess(runId, { accountHint: hit.hint, sites: hit.sites, ops: hit.ops, reason: 'You named this account in your request.', fromUserWords: true }, new AbortController().signal)
      } finally {
        this.requestCounts.set(runId, Math.max(0, (this.requestCounts.get(runId) ?? 1) - 1))
      }
    }
  }

  /** XP-8: every grant event is recorded, whether or not a run is involved. */
  private readonly auditLog: GrantAuditRow[] = []

  /** The grant audit trail (all grants, or one), newest last. */
  grantAudit(grantId?: string): GrantAuditRow[] {
    return (grantId ? this.auditLog.filter(r => r.grantId === grantId) : this.auditLog).map(r => ({ ...r, sites: [...r.sites] }))
  }

  private recordAudit(c: GrantChange): void {
    const row: GrantAuditRow = {
      at: this.now(),
      grantId: c.grant.id,
      change: c.change,
      ...(c.runId ? { runId: c.runId } : {}),
      targetName: sanitizeName(c.grant.target.name, 'Account'),
      sites: [...c.grant.sites],
      ...(c.grant.scheduleId ? { scheduleId: c.grant.scheduleId } : {}),
      scope: c.grant.scope,
    }
    this.auditLog.push(row)
    while (this.auditLog.length > 500) this.auditLog.shift()
    try {
      this.deps.onAudit?.(row)
    } catch {
      /* an audit sink must never break a grant change */
    }
  }

  private onGrantChange(c: GrantChange): void {
    this.recordAudit(c)
    if (c.change === 'revoked' || c.change === 'expired') {
      // Instant: the grant is already dead for check(); now release the tabs it opened.
      for (const claim of this.claims.forGrant(c.grant.id)) void this.releaseClaim(claim.tabId)
      const runs = c.runId ? [c.runId] : this.runsHomedAt(c.grant.home.profileId)
      for (const runId of runs) this.deps.emit({ type: 'grant.changed', runId, grant: c.grant, change: c.change })
    } else if (c.change === 'used' && c.runId) {
      this.deps.emit({ type: 'grant.changed', runId: c.runId, grant: c.grant, change: 'used' })
    }
  }

  private runsHomedAt(profileId: ProfileId): string[] {
    return this.accounts.runIds().filter(r => this.accounts.homeProfileId(r) === profileId)
  }
}

export function createProfileService(deps: ProfileServiceDeps): ProfileService {
  return new ProfileService(deps)
}
