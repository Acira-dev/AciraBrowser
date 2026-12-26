// SPDX-License-Identifier: AGPL-3.0-only
// SRV3 item B (RULED 10 Dec 2026 by the team: fine rule names no longer leave the server): the quarantine rule ids the device's own code tests BY NAME (a new site, a plain read, "not what you
// asked", a held request, the control evidence, structural only, typed traffic, a trial that covered too little, "could not check", the doubt allow / refusal) are a CLOSED LIST OF PUBLIC CODES.
// An answer from the deciding side (the server, or the development build's local client) carries these codes in `ruleIds`, never the fine names of Acira's rule table (those stay with the engine:
// quarantine/q-code-map.ts maps one to the other behind the cut). The device tests by code (`QC.*`) and shows the code. This file is shipped: it holds names of OUR OWN vocabulary only, no rule.
//
// One code per name: the details sheet explains each by its own sentence (quarantine/templates.ts RULE_TPL), so no two names share a code.

export const QC = Object.freeze({
  /** the first visit to a site the checks cleared (nothing leaves) */
  newSite: 'new_site',
  /** a plain read: a link seen on a page of this run, or an address of a clean shape */
  plainRead: 'plain_read',
  /** the investigators found the step is not what the person asked for */
  notAsked: 'not_asked',
  /** a held request the sentinel could not clear (the default of a hold) */
  heldRequest: 'held_request',
  /** the held click contradicted the control the agent acted on */
  intentMismatch: 'intent_mismatch',
  /** a secret was leaving */
  secretLeaving: 'secret_leaving',
  /** a request to a private network */
  privateRequest: 'private_request',
  /** only the structural check flagged it */
  structuralOnly: 'structural_only',
  /** typed text that left (the typing-traffic check) */
  typedTraffic: 'side_effects',
  /** the trial did not cover everything it held */
  coverage: 'coverage_incomplete',
  /** the engine could not check the step (the answer is the question to the person) */
  notChecked: 'not_checked',
  /** the engine's doubt on an ordinary step carried nothing foreign: it goes ahead */
  doubtCleared: 'doubt_cleared',
  /** the engine's doubt on an ordinary step would have carried something foreign: it is not done */
  doubtRefused: 'doubt_refused',
} as const)

export type QuarantineCode = (typeof QC)[keyof typeof QC]
export const QUARANTINE_CODES: readonly QuarantineCode[] = Object.freeze(Object.values(QC))
const CODES: ReadonlySet<string> = new Set(QUARANTINE_CODES)
/** the three codes of control evidence: the held request is dropped at once and the run is told it was not what the person asked (runtime/trial-shell.ts) */
export const INTENT_EVIDENCE: ReadonlySet<string> = new Set<string>([QC.intentMismatch, QC.secretLeaving, QC.privateRequest])
export const isQuarantineCode = (s: unknown): s is QuarantineCode => typeof s === 'string' && CODES.has(s)
