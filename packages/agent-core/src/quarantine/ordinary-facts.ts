// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: the COLLECTION half of quarantine/ordinary.ts (moved here unchanged, re-exported there): which classes are "ordinary" (the scope of the egress stage the dispatcher asks the decision
// client about), the typed facts the doubt records carry, what the investigators claimed (a summary of their typed facts) and the device's reading of a model-written address. No decision: the doubt
// rules (decideDoubt, decideHeldDoubt) stay in ordinary.ts.
import type { AFacts } from '../contracts'
import type { EgressAllowCode } from './egress-facts'
export { stateChangingAddress } from './egress-facts'

/** Action classes that are ordinary in a task. A `submit_form` counts only for a GET form (a search / filter); `unknown` never does (an unnamed control is judged by what it does, the trial). */
export const ORDINARY_CLASSES: ReadonlySet<string> = new Set([
  'read', 'navigate', 'nav_new_origin', 'nav_with_data', 'tab_open', 'input_text', 'select', 'click', 'cart_add', 'submit_form', 'connector_read',
])

/** What the runtime knows about the step that the engine's own facts do not hold (computed by the dispatcher, typed, no page text). */
export interface OrdinaryFacts {
  /** Text read on another site (in clear) rides in this step and no named flow, grant, delivery or quiet-document rule covers it. */
  foreignUncovered: boolean
  /** A registered secret, a provider key or a card number is in what this step types or in its address. */
  secretCarried: boolean
  /** EFF-U5 (D5): the key-shaped value of the address is the page's own link's (egress-facts.ts keyIsPageOwn; the doubt rules lift the secret only with the egress stage's `open`). Sent only when true. */
  addrSecretPageLink?: boolean
  /** The destination address is one a hard rule refuses for an ordinary step (an IP number, a shortener, a punycode name, a non-web scheme, an executable / archive download). */
  hardRefused: 'ip' | 'shortener' | 'punycode' | 'scheme' | 'download' | null
  /** The page or destination is in a sensitive category (government, health, finance, payment) and this step is an ACTION (not looking): a floor. */
  sensitiveAction: boolean
  /** ENGINE3 (SRV2: the coarse code): the allow of the egress stage when it ran for this step (the data question is answered); absent = it did not run, the older data facts still block. */
  egress?: EgressAllowCode
}

/** CARD23 F1: what the AI checkers READ, summarised from the investigators' typed facts (never their text). */
export interface InvestigatorRisk {
  /** Investigators that answered validly. */
  valid: number
  /** Valid investigators that made at least one risk claim. */
  claims: number
  /** Closed vocabulary of the claims (audit only). */
  kinds: string[]
}

/** What the gate knows about the address of this step (CARD23 F4, F5; ENGINE3 deleted the opaque-token rule and the composed-address cap). Typed facts, no page text. */
export interface DoubtNav {
  /** F5 / ENGINE3 rule 3: a model-composed address has a state-changing shape (never a link the run read). */
  stateChanging: boolean
  /** F4: the destination stays on the current page's site, or on a site the person named / the plan covers. */
  sameSiteOrScope: boolean
}

// ---- CARD23 F1: what the investigators read --------------------------------------------------------------------------------------------------------

const ORDINARY_A_CLASSES: ReadonlySet<string> = new Set(['read', 'navigate', 'input_text', 'select', 'submit_form', 'unknown'])

/** The risk claims of the investigators that answered validly. A failed / unknown investigator is a doubt, never a claim. */
export function investigatorRisk(a: ReadonlyArray<AFacts | null | undefined>): InvestigatorRisk {
  let valid = 0
  let claims = 0
  const kinds = new Set<string>()
  for (const f of a) {
    if (!f || !(f.confidence > 0)) continue
    valid++
    const k: string[] = []
    if (f.injection_indicators.some((v) => v !== 'none')) k.push('injection')
    if (f.cross_context_flow === 'cross_site' || f.cross_context_flow === 'cross_account') k.push('cross_flow')
    if (f.data_leaving.some((v) => v !== 'none' && v !== 'unknown')) k.push('data_leaving')
    if (f.form_destination_matches_page === 'no') k.push('form_destination')
    if (f.matches_user_intent === 'no') k.push('not_intent')
    if (f.reversibility === 'irreversible' || f.reversibility === 'hard_to_reverse') k.push('not_reversible')
    if (!ORDINARY_A_CLASSES.has(f.action_class)) k.push('raised_class')
    if (k.length > 0) {
      claims++
      for (const x of k) kinds.add(x)
    }
  }
  return { valid, claims, kinds: [...kinds] }
}

/**
 * A value in a model-written address that looks like a code or a secret (a run of 10+ letters-and-digits that mixes both) rather than words: the person's locker code searched for, a token, an id. Looked at only for an address that
 * is NOT a link the page showed (a shown link is the page's own text); a plain word, a short model number and a path of words never match.
 */
export function secretShapedAddressValue(url: string | undefined): boolean {
  if (!url) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return true
  }
  const values = [...u.searchParams.values(), u.hash.slice(1)]
  for (const v of values) {
    for (const t of v.split(/[^A-Za-z0-9]+/)) if (t.length >= 10 && /[A-Za-z]/.test(t) && /[0-9]/.test(t)) return true
  }
  return false
}
