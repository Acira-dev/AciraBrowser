// SPDX-License-Identifier: AGPL-3.0-only
// Optional consent boxes (dogfood T3: the agent ticked "Email me product updates" on a form it was only asked to fill). Ticking one is the
// PERSON's call: it subscribes them, shares their data or accepts terms. Deterministic, not left to the model: the classifier flags a tick on a
// checkbox / switch / radio whose own label says newsletter, marketing, offers, product updates, sharing data or terms; the evaluator turns that
// into a locked Ask unless the person's own words asked for that kind of thing. Unticking is never flagged.

import type { TargetFacts } from '../contracts'

export type OptInKind = 'newsletter' | 'marketing' | 'data_sharing' | 'terms'

const NEWSLETTER = /\bnewsletters?\b|\bmailing list\b|\bsubscribe\b|\bsign me up\b/i
const MARKETING =
  /\bmarketing\b|\bpromotion(?:s|al)?\b|\bpromo\b|\b(?:special |exclusive |weekly )?offers?\b|\bdeals?\b|\bproduct (?:updates?|news)\b|\b(?:email|e-mail|text|sms) (?:me )?(?:about|with|updates?|offers?|news|alerts?)\b|\bkeep me (?:posted|updated|informed)\b|\bnews (?:and|&) (?:updates|offers)\b|\bcontact me (?:about|with|by)\b|\breceive (?:e-?mails?|updates|news|messages|offers|texts|sms)\b/i
const DATA_SHARING =
  /\bshare (?:my |your )?(?:data|information|details|personal)\b|\bthird[- ]part(?:y|ies)\b|\bpartners?\b|\bsell my\b|\bpersonali[sz]ed (?:ads|advertising)\b|\bdata sharing\b|\btracking\b|\bprofiling\b/i
const TERMS = /\bterms\b|\bconditions\b|\bprivacy (?:policy|notice|statement)\b|\bi agree\b|\bi accept\b|\bconsent\b|\bagreement\b|\bgdpr\b/i
/** A radio whose label says "No thanks, I do not want offers" is the opt-OUT choice: never flagged. */
const NEGATED = /^\s*(?:no\b|don'?t\b|do not\b|never\b|not\b|decline\b|opt[- ]?out\b|unsubscribe\b)/i

const isCheckLike = (t: TargetFacts): boolean => {
  const tag = (t.tagName ?? '').toLowerCase()
  const type = (t.inputType ?? '').toLowerCase()
  const role = (t.role ?? '').toLowerCase()
  return (tag === 'input' && (type === 'checkbox' || type === 'radio')) || role === 'checkbox' || role === 'switch' || role === 'radio' || role === 'menuitemcheckbox'
}

/** The label words of a control: its accessible name and the stable attributes a developer names consent boxes by (marketing_opt_in, newsletter). */
function labelOf(t: TargetFacts): string {
  const a = t.attrs
  return [t.name, a?.ariaLabel, a?.nameAttr, a?.id, a?.testId]
    .filter((s): s is string => typeof s === 'string' && s.length > 0)
    .map((s) => s.replace(/[_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'))
    .join(' ')
    .slice(0, 400)
}

/** Which kind of optional consent this control is, or undefined. Strongest first: terms are checked last so "terms" in a marketing label stays marketing. */
export function optInKindOf(t: TargetFacts | undefined): OptInKind | undefined {
  if (!t || !isCheckLike(t)) return undefined
  const label = labelOf(t)
  if (!label) return undefined
  if ((t.inputType ?? '').toLowerCase() === 'radio' || (t.role ?? '').toLowerCase() === 'radio') {
    if (NEGATED.test(t.name ?? '')) return undefined
  }
  if (NEWSLETTER.test(label)) return 'newsletter'
  if (MARKETING.test(label)) return 'marketing'
  if (DATA_SHARING.test(label)) return 'data_sharing'
  if (TERMS.test(label)) return 'terms'
  return undefined
}

const REQUESTED: Record<OptInKind, RegExp> = {
  newsletter: /\bnewsletters?\b|\bmailing list\b|\bsubscribe\b|\bsign me up\b|\bsign up for (?:the |their |its )?(?:updates|emails?|news)\b|\bemail updates\b|\bkeep me (?:posted|updated)\b|\bopt[- ]?in\b/i,
  marketing: /\bmarketing\b|\bpromo(?:tion|tions|tional)?\b|\boffers?\b|\bdeals?\b|\bnewsletters?\b|\bproduct updates?\b|\bsubscribe\b|\bsign me up\b|\bemail me\b|\bkeep me (?:posted|updated)\b|\bopt[- ]?in\b/i,
  data_sharing: /\bshare (?:my )?(?:data|information|details)\b|\bthird[- ]part(?:y|ies)\b|\bpartners?\b|\bopt[- ]?in\b|\btracking\b|\bpersonali[sz]ed\b/i,
  terms: /\bterms\b|\bconditions\b|\bprivacy\b|\bagree\b|\baccept\b|\bconsent\b|\btick (?:the )?(?:box|boxes)\b|\bcheck (?:the )?(?:box|boxes)\b|\bcheckbox/i,
}

/** True when the person's own messages ask for this kind of consent (so ticking it is what they wanted). */
export function optInRequested(kind: OptInKind, userMessages: ReadonlyArray<string>): boolean {
  const text = userMessages.join('\n')
  return text.length > 0 && REQUESTED[kind].test(text)
}
