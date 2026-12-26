// SPDX-License-Identifier: AGPL-3.0-only
// "What leaves this computer" (S3 / SC-19, competitor report item 8). Measured counters for one run, plus the pure function that turns a run's events
// and those counters into the receipt view. Only MEASURED numbers: where something cannot be measured it says so (`null` / 'not_measured').
//
//   - Sites that received data from the agent: from the step events (`step.sent`, written by the dispatcher's single step writer): actions that
//     delivered, bytes of text the agent typed, bytes of address it opened, saved-login / saved-card fills. Requests the PAGES made on their own
//     are not counted here: the browser does not report them to the agent unless the egress sentinel observed them, so that figure is `null`.
//   - What went to the model provider: counters bumped at the one place every tool result is sanitised for the model (dispatcher.sanitizeOk):
//     text items / characters, screenshots / bytes. Secrets found AFTER masking are counted again; that number is the receipt's `secretsToAi`.
//   - Quarantine decisions with the rule ids: from `quarantine.decided` events.
//   - Sent without your OK: from the step events (an action the rules said to ASK about that executed without a person's decision).

import type { ActionFacts, Decision, LeavesView, QuarantineCaseSummary, RunEvent, StepEvent } from '../contracts'

export type { LeavesView }

/** Live counters of one run (in memory; summarised into the receipt at the end). */
export class RunLeaks {
  modelTextItems = 0
  modelTextChars = 0
  modelImages = 0
  modelImageBytes = 0
  /** Secret values that were masked before the text reached the model ("[REDACTED:...]" tokens in model-bound results). */
  secretsMasked = 0
  /** Registered secrets (a vault fill, a typed credential, a provider key) still present in a model-bound payload AFTER masking. */
  registeredToModel = 0
  /** Secret-looking patterns (card number, API key, token, private key, one-time code) still present AFTER masking. */
  patternsToModel = 0
  /** Delivered actions that carried text tainted by ANOTHER account to a site (cross-profile data that left). */
  crossProfileFlows = 0

  /** One tool result going to the model. `audit` counts masks / residual secrets in its text (guard.secretAudit); both default to 0 when unavailable. */
  noteModelBound(data: unknown, audit: (text: string) => { masked: number; registered: number; patterns: number }): void {
    const walk = (v: unknown, depth: number, key?: string): void => {
      if (v === null || v === undefined || depth > 6) return
      if (typeof v === 'string') {
        if (key === 'image' || key === 'images' || key === 'base64') {
          this.modelImages += 1
          this.modelImageBytes += Math.floor((v.length * 3) / 4)
          return
        }
        this.modelTextItems += 1
        this.modelTextChars += v.length
        try {
          const a = audit(v)
          this.secretsMasked += a.masked
          this.registeredToModel += a.registered
          this.patternsToModel += a.patterns
        } catch {
          /* a failing audit never blocks a result; it just is not counted */
        }
        return
      }
      if (v instanceof Uint8Array) {
        this.modelImages += 1
        this.modelImageBytes += v.byteLength
        return
      }
      if (Array.isArray(v)) return void v.forEach((x) => walk(x, depth + 1, key))
      if (typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, depth + 1, k)
    }
    walk(data, 0)
  }
}

/** What an executed action moved from this computer to a site, for the step event (numbers and a host only). */
export function sentOf(facts: ActionFacts): NonNullable<StepEvent['sent']> | undefined {
  const opensAddress = facts.kind === 'navigate' || facts.kind === 'tab_open' || facts.kind === 'download'
  if (facts.effect !== 'write' && !opensAddress) return undefined
  const host = hostOf(facts.destinationUrl) ?? hostOf(facts.origin) ?? hostOf(facts.url)
  if (!host) return undefined
  const texts = [facts.text, ...(facts.fields ?? []).map((f) => f.text)].filter((t): t is string => typeof t === 'string' && t.length > 0)
  const typedBytes = texts.reduce((n, t) => n + utf8Bytes(t), 0)
  // The address of a navigation / tab open / download leaves for that host; for any other action it is the page the person is already on.
  const urlBytes = opensAddress && facts.destinationUrl ? utf8Bytes(pathAndQuery(facts.destinationUrl)) : 0
  const vault = facts.vault ? facts.vault.kind : undefined
  return { host, typedBytes, urlBytes, ...(vault ? { vault } : {}) }
}

function utf8Bytes(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? (i++, 4) : 3
  }
  return n
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    return u.hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return undefined
  }
}

function pathAndQuery(url: string): string {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}${u.hash}`
  } catch {
    return ''
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The view (computed from events + counters; pure)
// ---------------------------------------------------------------------------------------------------------------------

/** An action the rules said to ASK about that ran without a person's decision. */
export function sentWithoutOk(steps: ReadonlyArray<StepEvent>): number {
  let n = 0
  for (const s of steps) {
    if (s.delivery === 'not_sent') continue
    const verdict = s.verdict as Decision | 'quarantine' | undefined
    if ((verdict === 'ask' || verdict === 'block') && s.decidedBy !== 'user' && s.decidedBy !== 'phone') n += 1
  }
  return n
}

export function buildLeaves(events: ReadonlyArray<RunEvent>, leaks: RunLeaks | undefined, model: { provider?: string; local?: boolean | null } = {}): LeavesView {
  const sites = new Map<string, { host: string; actions: number; typedBytes: number; urlBytes: number; savedLogins: number; savedCards: number }>()
  const quarantine = new Map<string, { ruleId: string; outcome: QuarantineCaseSummary['decision']['outcome']; count: number }>()
  for (const e of events) {
    if (e.type === 'step' && e.step.delivery !== 'not_sent' && e.step.sent) {
      const s = e.step.sent
      const row = sites.get(s.host) ?? { host: s.host, actions: 0, typedBytes: 0, urlBytes: 0, savedLogins: 0, savedCards: 0 }
      row.actions += 1
      row.typedBytes += s.typedBytes
      row.urlBytes += s.urlBytes
      if (s.vault === 'login') row.savedLogins += 1
      if (s.vault === 'card') row.savedCards += 1
      sites.set(s.host, row)
    } else if (e.type === 'quarantine.decided') {
      const d = e.summary.decision
      for (const ruleId of d.ruleIds.length ? d.ruleIds : ['(none)']) {
        const k = `${ruleId}:${d.outcome}`
        const row = quarantine.get(k) ?? { ruleId, outcome: d.outcome, count: 0 }
        row.count += 1
        quarantine.set(k, row)
      }
    }
  }
  const siteRows = [...sites.values()].sort((a, b) => b.actions - a.actions || a.host.localeCompare(b.host))
  const l = leaks ?? new RunLeaks()
  return {
    sites: siteRows,
    pageRequests: 'not_measured',
    model: {
      provider: model.provider ?? null,
      local: model.local ?? null,
      textItems: l.modelTextItems,
      textChars: l.modelTextChars,
      images: l.modelImages,
      imageBytes: l.modelImageBytes,
    },
    secrets: {
      toModel: l.registeredToModel + l.patternsToModel,
      vaultToModel: l.registeredToModel,
      masked: l.secretsMasked,
      filledIntoSites: siteRows.reduce((n, r) => n + r.savedLogins + r.savedCards, 0),
      crossProfileLeft: l.crossProfileFlows,
    },
    quarantine: [...quarantine.values()].sort((a, b) => b.count - a.count || a.ruleId.localeCompare(b.ruleId)),
  }
}
