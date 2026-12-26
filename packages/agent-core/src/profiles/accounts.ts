// SPDX-License-Identifier: AGPL-3.0-only
// Per-run account labels (A = home, B, C ... as grants are raised) and the profiles that may ever be listed.
// The model only ever sees labels and masked emails; it never sees a profile id. Private, Tor and secured
// profiles (ProfileInfo.restricted) are never listed, never matched and never granted. A profile the user has
// not granted is not enumerable: label lookups for unknown, ungranted, restricted or expired accounts all end
// in the same `account_not_granted` result (see meta-tools).

import type { Grant, ProfileId, ProfileInfo, ProfileRef } from '../contracts'
import type { ProfileHostPort } from './types.local'
import { displaySite } from './sites'

const LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** "randomdude@gmail.com" -> "ran...@gmail.com". Short local parts keep one character. */
export function maskEmail(email: string | undefined | null): string | undefined {
  if (!email || typeof email !== 'string') return undefined
  const at = email.lastIndexOf('@')
  if (at < 1) return undefined
  const local = email.slice(0, at)
  const domain = email.slice(at)
  const keep = local.length > 4 ? 3 : 1
  return `${local.slice(0, keep)}...${domain}`
}

/**
 * S3 security review of PRO-2: the two addresses on the "signed in as X, you asked for Y" question must be TOLD APART by the person. maskEmail keeps 3 characters, so
 * randomdude@gmail.com and randomdude2@gmail.com both read "ran...@gmail.com" and the question would name the same account twice; a page can also show an address with a
 * look-alike letter (a Cyrillic "a"). So: the usual mask when the two masks already differ; when they collide, every character up to two past where the local parts first differ
 * (the whole address when that reaches its end); and when either address holds a non-ASCII character, every such character escaped ([U+0430]) instead of a letter that looks like another.
 */
export function maskEmailsApart(a: string, b: string): [string, string] {
  const escape = (e: string): string => e.replace(/[^\x20-\x7e]/g, (c) => `[U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`)
  // eslint-disable-next-line no-control-regex
  if (/[^\x20-\x7e]/.test(a) || /[^\x20-\x7e]/.test(b)) return [escape(a), escape(b)]
  const localOf = (e: string): string => e.slice(0, Math.max(0, e.lastIndexOf('@')))
  const la = localOf(a)
  const lb = localOf(b)
  const ma = maskEmail(a) ?? a
  const mb = maskEmail(b) ?? b
  if (!la || !lb || ma !== mb) return [ma, mb]
  let p = 0
  while (p < la.length && p < lb.length && la[p] === lb[p]) p++
  const one = (e: string, local: string): string => {
    const keep = Math.max(local.length > 4 ? 3 : 1, p + 2)
    return keep >= local.length ? e : `${local.slice(0, keep)}...${e.slice(local.length)}`
  }
  return [one(a, la), one(b, lb)]
}

/** Profile names are user text that ends up in the prompt and on badges: single line, no brackets, bounded. */
export function sanitizeName(name: string | undefined | null, fallback = 'Profile'): string {
  const cleaned = String(name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, ' ')
    .replace(/[\[\]<>{}`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
  return cleaned || fallback
}

interface RunAccounts {
  homeProfileId: ProfileId
  /** profileId -> label */
  labels: Map<ProfileId, string>
}

export class AccountDirectory {
  private profiles = new Map<ProfileId, ProfileInfo>()
  private runs = new Map<string, RunAccounts>()
  /** PRO-1: accounts actually SEEN signed in on pages of a profile (what the page said, not what was typed once into the profile record). */
  private detected: (profileId: ProfileId) => readonly string[] = () => []

  constructor(private readonly host: Pick<ProfileHostPort, 'listProfiles'>) {}

  /** The source of detected sign-ins (R/E: the multi-account tracker fed by every page read). */
  setDetected(fn: (profileId: ProfileId) => readonly string[]): void {
    this.detected = fn
  }

  /** The recorded e-mail of the profile plus every account seen signed in there, lowercase and de-duplicated. */
  emailsOf(profileId: ProfileId): string[] {
    const out = new Set<string>()
    const rec = this.profiles.get(profileId)?.email
    if (rec) out.add(rec.trim().toLowerCase())
    for (const e of this.detected(profileId)) if (e) out.add(e.trim().toLowerCase())
    return [...out]
  }

  /** The profile an account e-mail is already signed in at (recorded or detected), if any. */
  profileWithEmail(email: string): ProfileInfo | undefined {
    const q = email.trim().toLowerCase()
    return this.listable().find(p => this.emailsOf(p.profileId).includes(q))
  }

  /** Re-reads the browser's profiles. Restricted (private/Tor/secured) profiles are dropped on the spot. */
  async refresh(): Promise<void> {
    const list = await this.host.listProfiles()
    const next = new Map<ProfileId, ProfileInfo>()
    for (const p of list) if (!p.restricted) next.set(p.profileId, p)
    this.profiles = next
  }

  /** Profiles that may ever be granted: everything not restricted. Never exposed to the model. */
  listable(): ProfileInfo[] {
    return [...this.profiles.values()]
  }

  isRestricted(profileId: ProfileId): boolean {
    // Unknown profile = not listable = treated as restricted for grant purposes.
    return !this.profiles.has(profileId)
  }

  info(profileId: ProfileId): ProfileInfo | undefined {
    return this.profiles.get(profileId)
  }

  async startRun(runId: string, homeProfileId: ProfileId): Promise<ProfileRef> {
    await this.refresh()
    this.runs.set(runId, { homeProfileId, labels: new Map([[homeProfileId, 'A']]) })
    return this.homeRef(runId)!
  }

  endRun(runId: string): void {
    this.runs.delete(runId)
  }

  runIds(): string[] {
    return [...this.runs.keys()]
  }

  hasRun(runId: string): boolean {
    return this.runs.has(runId)
  }

  homeProfileId(runId: string): ProfileId | undefined {
    return this.runs.get(runId)?.homeProfileId
  }

  homeRef(runId: string): ProfileRef | undefined {
    const r = this.runs.get(runId)
    return r ? this.refFor(runId, r.homeProfileId) : undefined
  }

  /** Label for a listable profile, assigned on first use in this run (home = A, then B, C ...). Unlistable -> undefined. */
  refFor(runId: string, profileId: ProfileId): ProfileRef | undefined {
    const run = this.runs.get(runId)
    const info = this.profiles.get(profileId)
    if (!run || !info) return undefined
    let label = run.labels.get(profileId)
    if (!label) {
      const next = LABELS[run.labels.size]
      if (!next) return undefined
      label = next
      run.labels.set(profileId, label)
    }
    return this.buildRef(info, label, run.homeProfileId === profileId)
  }

  /** The label -> ref map of this run, restricted to profiles in `allowed` (granted ones) plus home. */
  resolveLabel(runId: string, label: string, allowedProfileIds: ReadonlySet<ProfileId>): ProfileRef | undefined {
    const run = this.runs.get(runId)
    if (!run || typeof label !== 'string') return undefined
    const wanted = label.trim().toUpperCase()
    for (const [profileId, l] of run.labels) {
      if (l !== wanted) continue
      if (profileId !== run.homeProfileId && !allowedProfileIds.has(profileId)) return undefined
      return this.refFor(runId, profileId)
    }
    return undefined
  }

  /**
   * Finds the profile a model hint points at: exact email, then exact name, then name/email contains. Home and
   * restricted profiles never match. Ambiguity (two equally good matches) returns undefined (treated as no match).
   */
  findCandidate(runId: string, hint: string): ProfileInfo | undefined {
    const run = this.runs.get(runId)
    if (!run) return undefined
    const q = String(hint ?? '').trim().toLowerCase()
    if (!q || q.length > 120) return undefined
    const pool = this.listable().filter(p => p.profileId !== run.homeProfileId)
    const tiers: Array<(p: ProfileInfo) => boolean> = [
      p => (p.email ?? '').toLowerCase() === q,
      // PRO-1: an account the profile was SEEN signed in as counts like its recorded e-mail (a profile created by hand has none)
      p => this.emailsOf(p.profileId).includes(q),
      p => p.name.toLowerCase() === q,
      p =>
        q.length >= 3 &&
        ((p.email ?? '').toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          (p.name.length >= 3 && q.includes(p.name.toLowerCase()))),
    ]
    for (const test of tiers) {
      const hits = pool.filter(test)
      if (hits.length === 1) return hits[0]
      if (hits.length > 1) return undefined
    }
    return undefined
  }

  /** A ProfileRef outside any run (standing grants made in Settings): the label is a snapshot, runs relabel for themselves. */
  snapshotRef(profileId: ProfileId, label: string, home: boolean): ProfileRef | undefined {
    const info = this.profiles.get(profileId)
    return info ? this.buildRef(info, label, home) : undefined
  }

  /**
   * The address a profile's badge shows: the recorded one, else (PRO-1) the ONE account seen signed in on its pages. Two or more detected accounts
   * mean the profile has no single account to show (the badge on each step names the acting one, see ProfileRef.actingAccount).
   */
  private badgeEmail(info: ProfileInfo): string | undefined {
    if (info.email) return info.email
    const seen = [...new Set(this.detected(info.profileId).map(e => e.trim().toLowerCase()).filter(Boolean))]
    return seen.length === 1 ? seen[0] : undefined
  }

  private buildRef(info: ProfileInfo, label: string, home: boolean): ProfileRef {
    return {
      profileId: info.profileId,
      label,
      name: sanitizeName(info.name),
      color: info.color,
      emailMasked: maskEmail(this.badgeEmail(info)),
      home,
    }
  }
}

/** "Accounts in this task: [A] Personal (home); [B] Work (granted: mail.google.com, read+interact)". Only home + granted accounts. */
export function describeAccountsForPrompt(home: ProfileRef | undefined, granted: Array<{ ref: ProfileRef; grant: Grant }>): string {
  const parts: string[] = []
  if (home) parts.push(`[${home.label}] ${home.name} (home)`)
  for (const { ref, grant } of granted) {
    const ops = opsSummary(grant)
    const sites = grant.sites.map(displaySite).join(', ')
    parts.push(`[${ref.label}] ${ref.name} (granted: ${sites}, ${ops})`)
  }
  return `Accounts in this task: ${parts.join('; ')}`
}

function opsSummary(grant: Grant): string {
  const ops = new Set(grant.ops)
  const out: string[] = []
  if (ops.has('read') || ops.has('interact') || ops.has('commit')) out.push('read')
  if (ops.has('interact') || ops.has('commit')) out.push('interact')
  if (ops.has('commit')) out.push('commit-with-approval')
  if (ops.has('login_fill')) out.push('saved login')
  if (ops.has('card_fill')) out.push('saved card')
  return out.join('+')
}
