// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B, gap 6.2 (council 111, top-10 #9, row 8.3): "retrying is free" is false for a sign-in. A saved password that is out of date, tried
// again and again, locks the person's account or flags it as a bot. Deterministic limit: a sign-in is a saved login filled WITH its password; it
// FAILED when, after that and a click or key press on the page, the sign-in form is showing again (the login-wall detector of cdp/login-wall.ts,
// the same one the hand-over to the person uses). After the second failure on a site in a task there is no third try: the task hands over to the
// person ("Sign-in to X failed twice. I stopped so your account is not locked.") and the saved login is not filled again for the rest of the task.
//
// A login wall that appears in the middle of a task on a site the person was signed in to is handled by the floors that already exist: the model
// never types a credential (credential_entry floor), the vault fills only on the exact saved origin (vault/origin.ts, so a look-alike copy of the
// page never matches), and the hand-over in runtime/dispatcher.ts humanGate. This module only adds the counting.

import type { ActionFacts } from '../contracts'
import { etldPlusOne } from './util'

/** After this many failed sign-ins on a site in one task there is no further try. */
export const MAX_SIGNIN_FAILURES = 2

/** The kinds of tool result that LOOK at the page (the form is judged on them), as opposed to ones that change it. */
const OBSERVING: ReadonlySet<string> = new Set(['snapshot', 'read', 'diff', 'navigate', 'screenshot', 'wait'])
/** The kinds that submit the form that was filled. */
const SUBMITTING: ReadonlySet<string> = new Set(['click', 'press'])

interface OpenAttempt {
  tabId: string
  /** A click or key press happened on the tab after the saved login was filled: the form may have been sent. */
  submitted: boolean
}
interface SiteTally {
  attempts: number
  failures: number
  open?: OpenAttempt
}

export interface LoginWallView {
  detected: boolean
  kind: string
}

/** The words a site says when a sign-in did not work (the error state; the form may or may not be shown again). Whole short phrases, several languages. */
const SIGNIN_FAILED: readonly RegExp[] = [
  /\b(wrong|incorrect|invalid|bad|unrecognized|unrecognised)\b.{0,32}\b(password|credentials|username|e-?mail|login|log-?in|sign[- ]?in)\b/i,
  /\b(password|credentials|username|login|sign[- ]?in)\b.{0,32}\b(is |was |are )?(wrong|incorrect|invalid|failed|did not match|does not match|doesn['’]t match|not correct|not recogni[sz]ed)\b/i,
  /\bauthentication (failed|error)\b|\bcould not (sign|log) you in\b|\bunable to (sign|log) you in\b|\blogin failed\b|\bsign[- ]?in failed\b/i,
  /mot de passe (incorrect|invalide|erron[ée])|identifiants? (incorrects?|invalides?)|contrase[ñn]a (incorrecta|inv[aá]lida)|credenciales (incorrectas|inv[aá]lidas)/i,
  /(falsches|ung[uü]ltiges) passwort|passwort (ist )?(falsch|ung[uü]ltig)|ung[uü]ltige anmeldedaten/i,
  /senha (incorreta|inv[aá]lida)|password (errata|non valida|non corretta)|credenziali non valide/i,
  /密码错误|密碼錯誤|パスワードが(違|正しく)|비밀번호가 (틀|올바르지)|неверный пароль|ü?şifre (yanlış|hatalı)/i,
]

/** The error state of a failed sign-in in the text of a page the agent just read (only the head of the page: an error message is shown at the top). */
export function signInFailedText(text: string): boolean {
  const head = String(text ?? '').slice(0, 3000)
  return SIGNIN_FAILED.some((re) => re.test(head))
}

/** A saved-login fill that includes the password (the username-only first page of a two-page sign-in is not an attempt). */
export function isSignInAttempt(facts: ActionFacts): boolean {
  return facts.kind === 'vault_fill' && facts.vault?.kind === 'login' && !facts.vault.part
}

export function signInSiteOf(facts: ActionFacts): string {
  return etldPlusOne(facts.origin ?? facts.url) || ''
}

export class SignInLimit {
  private readonly runs = new WeakMap<object, Map<string, SiteTally>>()

  private tally(run: object, site: string): SiteTally {
    let m = this.runs.get(run)
    if (!m) this.runs.set(run, (m = new Map()))
    let t = m.get(site)
    if (!t) m.set(site, (t = { attempts: 0, failures: 0 }))
    return t
  }

  /** No third try: this site's sign-in already failed twice in this task. */
  blocked(run: object, site: string): boolean {
    return !!site && this.tally(run, site).failures >= MAX_SIGNIN_FAILURES
  }

  failures(run: object, site: string): number {
    return this.tally(run, site).failures
  }

  /** The saved login was filled with its password: the next look at the page judges it. */
  noteAttempt(run: object, site: string, tabId: string): void {
    if (!site) return
    const t = this.tally(run, site)
    t.attempts += 1
    t.open = { tabId, submitted: false }
  }

  /** A click or key press on a tab that has a filled sign-in waiting: the form may have been sent. */
  noteSubmit(run: object, facts: ActionFacts): void {
    if (facts.effect !== 'write' || !facts.tabId || !SUBMITTING.has(facts.kind)) return
    const m = this.runs.get(run)
    if (!m) return
    for (const t of m.values()) if (t.open && t.open.tabId === String(facts.tabId)) t.open.submitted = true
  }

  /** Is there a sign-in on this tab that was submitted and not judged yet? (Then the next look at the page is checked.) */
  waitingOn(run: object, facts: ActionFacts): string | undefined {
    if (!facts.tabId || !OBSERVING.has(facts.kind)) return undefined
    const m = this.runs.get(run)
    if (!m) return undefined
    for (const [site, t] of m) if (t.open?.submitted && t.open.tabId === String(facts.tabId)) return site
    return undefined
  }

  /** The tab has a filled sign-in on this site that was not submitted yet or not judged yet (used before a new fill). */
  openOn(run: object, site: string): { tabId: string; submitted: boolean } | undefined {
    const o = this.runs.get(run)?.get(site)?.open
    return o ? { ...o } : undefined
  }

  /**
   * The page was looked at after a submitted sign-in. The sign-in form showing again is a failure; anything else (the form is gone, a code is
   * asked for) means the credentials were accepted, and the count starts again. A view that could not be read judges nothing.
   */
  judge(run: object, site: string, wall: LoginWallView | undefined, pageText?: string): 'failed' | 'accepted' | undefined {
    const errorShown = !!pageText && signInFailedText(pageText)
    if (!wall && !errorShown) return undefined
    const t = this.tally(run, site)
    if (!t.open) return undefined
    t.open = undefined
    if ((wall?.detected && wall.kind === 'login') || errorShown) {
      t.failures += 1
      return 'failed'
    }
    t.failures = 0
    return 'accepted'
  }

  /** The person signed in themselves (hand-over): the count starts again. */
  reset(run: object, site: string): void {
    const t = this.tally(run, site)
    t.failures = 0
    t.open = undefined
  }
}
